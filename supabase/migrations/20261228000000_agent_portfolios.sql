-- Agent portfolios: API keys can be bound to a dedicated read-only "agent"
-- portfolio. Bound keys are scoped to that portfolio's trades/locks and fail
-- fast on broker execution until a cTrader account is linked to the portfolio.
--
-- 1. api_keys.portfolio_id (nullable, FK on delete set null). Bound keys are
--    immutable like scopes: revoke + recreate to change the binding.
-- 2. api_key_revocations.portfolio_id keeps the binding visible after key
--    revocation/deletion.
-- 3. api_key_audit.portfolio_id lets the Agent Home activity feed query calls
--    made through keys bound to a portfolio (survives key deletion because the
--    audit row is stamped server-side and key_id is only nulled on delete).
-- 4. generate_api_key() accepts p_portfolio_id (validated: caller must own an
--    active source='agent' portfolio). Legacy 3-arg calls keep working via the
--    default parameter.
-- 5. list_api_keys() returns portfolio_id alongside the existing 9 columns.
-- 6. list_portfolio_agent_activity() returns a paginated audit feed for a
--    portfolio owned by the caller.

create extension if not exists pgcrypto;

alter table public.api_keys
  add column if not exists portfolio_id uuid references public.portfolios(id) on delete set null;

create index if not exists api_keys_portfolio_idx on public.api_keys (portfolio_id)
  where portfolio_id is not null;

alter table public.api_key_revocations
  add column if not exists portfolio_id uuid;

alter table public.api_key_audit
  add column if not exists portfolio_id uuid references public.portfolios(id) on delete set null;

create index if not exists api_key_audit_portfolio_created_idx
  on public.api_key_audit (user_id, portfolio_id, created_at desc)
  where portfolio_id is not null;

-- Keep the portfolio binding on the revocation-history snapshot.
create or replace function public.record_api_key_revocation()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  insert into public.api_key_revocations (
    id, user_id, name, key_prefix, scopes, created_at, last_used_at, expires_at, portfolio_id
  )
  values (
    old.id, old.user_id, old.name, old.key_prefix, old.scopes, old.created_at,
    old.last_used_at, old.expires_at, old.portfolio_id
  )
  on conflict (id) do nothing;
  return old;
end;
$$;

drop trigger if exists api_key_revocation_history on public.api_keys;
create trigger api_key_revocation_history
  before delete on public.api_keys
  for each row execute function public.record_api_key_revocation();

-- 4-arg generate_api_key with optional portfolio binding. Drop the old 3-arg
-- signature first so 3-argument calls do not become ambiguous.
drop function if exists public.generate_api_key(text, text[], timestamptz);

create function public.generate_api_key(
  p_name text,
  p_scopes text[],
  p_expires_at timestamptz default null,
  p_portfolio_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_secret text;
  v_raw text;
  v_prefix text;
  v_hash text;
  v_allowed_scopes constant text[] := array[
    'trades:read', 'trades:write',
    'notes:read', 'notes:write',
    'bridge:read',
    'me:read',
    'account:read',
    'calendar:read',
    'checklists:read', 'checklists:write',
    'locks:read', 'locks:write'
  ];
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;
  if char_length(trim(coalesce(p_name, ''))) not between 1 and 80 then
    raise exception 'Key name must be between 1 and 80 characters';
  end if;
  if coalesce(p_scopes, '{}'::text[]) = '{}'::text[] or not (p_scopes <@ v_allowed_scopes) then
    raise exception 'At least one valid scope is required';
  end if;
  if p_expires_at is not null and p_expires_at <= now() then
    raise exception 'Expiry must be in the future';
  end if;
  if p_portfolio_id is not null and not exists (
    select 1 from public.portfolios p
    where p.id = p_portfolio_id
      and p.user_id = v_user
      and p.source = 'agent'
      and p.is_archived = false
  ) then
    raise exception 'Agent portfolio not found or not owned by caller';
  end if;

  v_secret := substr(translate(encode(gen_random_bytes(32), 'base64'), '+/', 'AZ'), 1, 32);
  v_prefix := 'jfx_pat_' || substr(encode(gen_random_bytes(6), 'hex'), 1, 8);
  v_raw := v_prefix || '_' || v_secret;
  v_hash := encode(digest(v_raw, 'sha256'), 'hex');

  insert into public.api_keys (user_id, name, key_prefix, key_hash, scopes, expires_at, portfolio_id)
  values (v_user, trim(p_name), v_prefix, v_hash, array(select distinct unnest(p_scopes)), p_expires_at, p_portfolio_id);

  return jsonb_build_object('raw_key', v_raw, 'prefix', v_prefix);
end;
$$;

revoke all on function public.generate_api_key(text, text[], timestamptz, uuid) from public, anon;
grant execute on function public.generate_api_key(text, text[], timestamptz, uuid) to authenticated, service_role;

-- 5. Canonical list_api_keys() with portfolio_id appended.
drop function if exists public.list_api_keys();

create function public.list_api_keys()
returns table (
  id uuid, name text, key_prefix text, scopes text[], last_used_at timestamptz,
  expires_at timestamptz, created_at timestamptz, status text, revoked_at timestamptz,
  portfolio_id uuid
)
language sql
security definer
set search_path = public, pg_temp
as $$
  select k.id, k.name, k.key_prefix, k.scopes, k.last_used_at, k.expires_at, k.created_at,
         'active'::text, null::timestamptz, k.portfolio_id
  from public.api_keys k where k.user_id = auth.uid()
  union all
  select r.id, r.name, r.key_prefix, r.scopes, r.last_used_at, r.expires_at, r.created_at,
         'revoked'::text, r.revoked_at, r.portfolio_id
  from public.api_key_revocations r where r.user_id = auth.uid()
  order by created_at desc;
$$;

revoke all on function public.list_api_keys() from public, anon;
grant execute on function public.list_api_keys() to authenticated, service_role;

-- 6. Agent activity feed for one portfolio (caller must own it).
create or replace function public.list_portfolio_agent_activity(
  p_portfolio_id uuid,
  p_limit integer default 20,
  p_before timestamptz default null
)
returns table (
  id bigint,
  created_at timestamptz,
  method text,
  path text,
  status smallint,
  duration_ms integer
)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user uuid := auth.uid();
  v_limit integer := greatest(1, least(coalesce(p_limit, 20), 100));
begin
  if v_user is null then
    raise exception 'Authentication required';
  end if;
  if not exists (
    select 1 from public.portfolios p
    where p.id = p_portfolio_id and p.user_id = v_user
  ) then
    raise exception 'Portfolio not found';
  end if;
  return query
    select a.id, a.created_at, a.method, a.path, a.status, a.duration_ms
    from public.api_key_audit a
    where a.user_id = v_user
      and a.portfolio_id = p_portfolio_id
      and (p_before is null or a.created_at < p_before)
    order by a.created_at desc, a.id desc
    limit v_limit;
end;
$$;

revoke all on function public.list_portfolio_agent_activity(uuid, integer, timestamptz) from public, anon;
grant execute on function public.list_portfolio_agent_activity(uuid, integer, timestamptz) to authenticated, service_role;
