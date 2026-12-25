-- Write guards for discipline data written directly via PostgREST with the
-- owner's JWT (the app path). Server-side enforcement (Rust trade gate,
-- jfx-api edge function) trusts the stored JSON, so the 24h cooling-off /
-- loosen-later semantics must hold at the database boundary, otherwise any
-- client can backdate `unlockRequestedAt` / `pendingChange.requestedAt` or
-- loosen a rule instantly and bypass the cooling period entirely.
--
-- service_role writes (edge function, server jobs) bypass: they already
-- enforce the semantics in code. Direct-SQL (null role) is likewise bypassed
-- for migrations/seeds.
--
-- Invariants enforced for authenticated writes to ACTIVE rules:
--   * disabling requires a fresh unlockRequestedAt (<=10min clock-skew
--     allowance), preserved verbatim while cooling;
--   * a new pendingChange must carry a fresh requestedAt (same allowance);
--   * instant loosening is rejected unless it was queued and has elapsed:
--     maxTrades raise, lotGuard bound loosening/removal, pair additions;
--   * removing/disabling an enabled rule outright (null rule, enabled=false
--     without unlockRequestedAt, or row DELETE) is rejected.
-- Tightening, enabling from off, cancelling a countdown/pending change, and
-- no-op rewrites always pass. discipline_settings rows are shape-validated
-- to the samelimits the edge validator applies to agent writes.

create or replace function public._locks_ts(v text)
returns timestamptz
language plpgsql
immutable
as $$
begin
  if v is null or v = '' then return null; end if;
  return v::timestamptz;
exception when others then
  return null;
end;
$$;

create or replace function public._locks_num(v text)
returns numeric
language plpgsql
immutable
as $$
begin
  if v is null or v = '' then return null; end if;
  return v::numeric;
exception when others then
  return null;
end;
$$;

create or replace function public._locks_bool(v jsonb)
returns boolean
language sql
immutable
as $$
  select coalesce((v #>> '{}') in ('true', 't', 'yes', '1'), false);
$$;

-- ---------------------------------------------------------------------------
-- portfolio_locks cooling guard
-- ---------------------------------------------------------------------------

create or replace function public.guard_portfolio_locks_write()
returns trigger
language plpgsql
as $$
declare
  now_ts timestamptz := now();
  rule_key text;
  old_r jsonb;
  new_r jsonb;
  old_enabled boolean;
  new_enabled boolean;
  old_unlock timestamptz;
  new_unlock timestamptz;
  old_pending_at timestamptz;
  new_pending_at timestamptz;
  old_pending_val jsonb;
  pending_elapsed boolean;
  ov numeric;
  nv numeric;
  old_ids text[];
  new_ids text[];
  pend_ids text[];
  add_count int;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    return NEW;
  end if;

  if NEW.locks is null or jsonb_typeof(NEW.locks) <> 'object' then
    raise exception 'locks must be a JSON object' using errcode = '23514';
  end if;

  -- First write for this portfolio: nothing exists to loosen.
  if TG_OP = 'INSERT' then
    return NEW;
  end if;

  -- No-op rewrite (e.g. updated_at bump) always passes.
  if NEW.locks = OLD.locks then
    return NEW;
  end if;

  foreach rule_key in array array['pairWhitelist', 'maxTrades', 'lotGuard'] loop
    old_r := OLD.locks -> rule_key;
    new_r := NEW.locks -> rule_key;

    if old_r is null or jsonb_typeof(old_r) <> 'object' then
      continue;
    end if;

    old_enabled := public._locks_bool(old_r -> 'enabled');
    old_unlock := public._locks_ts(old_r ->> 'unlockRequestedAt');

    -- Rule was not actively enforcing (off, or cooling already elapsed):
    -- enabling/tightening/rewriting is unrestricted.
    if not old_enabled then
      continue;
    end if;
    if old_unlock is not null and old_unlock + interval '24 hours' <= now_ts then
      continue;
    end if;

    -- Active rule: removing the rule outright bypasses cooling.
    if new_r is null or jsonb_typeof(new_r) <> 'object' then
      raise exception 'cannot remove an enabled lock rule directly; disable it to start the 24h cooling-off'
        using errcode = '23514';
    end if;

    new_enabled := public._locks_bool(new_r -> 'enabled');
    new_unlock := public._locks_ts(new_r ->> 'unlockRequestedAt');
    old_pending_at := public._locks_ts(old_r -> 'pendingChange' ->> 'requestedAt');
    new_pending_at := public._locks_ts(new_r -> 'pendingChange' ->> 'requestedAt');
    old_pending_val := old_r -> 'pendingChange' -> 'value';
    pending_elapsed := old_pending_at is not null
      and old_pending_at + interval '24 hours' <= now_ts;

    -- Disabling an active rule requires a cooling start.
    if not new_enabled then
      if new_unlock is null then
        raise exception 'disabling a lock requires unlockRequestedAt (24h cooling-off)'
          using errcode = '23514';
      end if;
      if old_unlock is null then
        if new_unlock < now_ts - interval '10 minutes' then
          raise exception 'unlockRequestedAt is backdated; cooling-off must start now'
            using errcode = '23514';
        end if;
      elsif new_unlock <> old_unlock then
        raise exception 'unlockRequestedAt cannot be changed while cooling; cancel the unlock request first'
          using errcode = '23514';
      end if;
      continue;
    end if;

    -- A NEW pending change (different requestedAt) must start now.
    if new_pending_at is not null
       and (old_pending_at is null or new_pending_at <> old_pending_at)
       and new_pending_at < now_ts - interval '10 minutes' then
      raise exception 'pendingChange requestedAt is backdated; loosening must wait 24h'
        using errcode = '23514';
    end if;

    -- Instant-loosening checks (enabled -> enabled).
    if rule_key = 'maxTrades' then
      ov := public._locks_num(old_r ->> 'maxPerDay');
      nv := public._locks_num(new_r ->> 'maxPerDay');
      if ov is not null and nv is not null and nv > ov then
        if not coalesce(pending_elapsed and public._locks_num(old_pending_val ->> 'maxPerDay') = nv, false) then
          raise exception 'raising maxTrades requires a queued pendingChange (24h)'
            using errcode = '23514';
        end if;
      end if;

    elsif rule_key = 'lotGuard' then
      -- min bound: loosened if lowered or removed.
      ov := public._locks_num(old_r ->> 'minLots');
      nv := public._locks_num(new_r ->> 'minLots');
      if (ov is not null and nv is null) or (ov is not null and nv is not null and nv < ov) then
        if not coalesce((pending_elapsed
                and (old_pending_val ? 'minLots')
                and ((nv is null and jsonb_typeof(old_pending_val -> 'minLots') = 'null')
                     or public._locks_num(old_pending_val ->> 'minLots') = nv)), false) then
          raise exception 'loosening minLots requires a queued pendingChange (24h)'
            using errcode = '23514';
        end if;
      end if;
      -- max bound: loosened if raised or removed.
      ov := public._locks_num(old_r ->> 'maxLots');
      nv := public._locks_num(new_r ->> 'maxLots');
      if (ov is not null and nv is null) or (ov is not null and nv is not null and nv > ov) then
        if not coalesce((pending_elapsed
                and (old_pending_val ? 'maxLots')
                and ((nv is null and jsonb_typeof(old_pending_val -> 'maxLots') = 'null')
                     or public._locks_num(old_pending_val ->> 'maxLots') = nv)), false) then
          raise exception 'loosening maxLots requires a queued pendingChange (24h)'
            using errcode = '23514';
        end if;
      end if;

    elsif rule_key = 'pairWhitelist' then
      old_ids := case when jsonb_typeof(old_r -> 'symbolIds') = 'array'
                      then (select coalesce(array_agg(v), '{}') from jsonb_array_elements_text(old_r -> 'symbolIds') v)
                      else '{}' end;
      new_ids := case when jsonb_typeof(new_r -> 'symbolIds') = 'array'
                      then (select coalesce(array_agg(v), '{}') from jsonb_array_elements_text(new_r -> 'symbolIds') v)
                      else '{}' end;
      select count(*) into add_count
        from unnest(new_ids) v
        where v <> all (old_ids);
      if add_count > 0 then
        pend_ids := case when pending_elapsed and jsonb_typeof(old_pending_val -> 'symbolIds') = 'array'
                         then (select coalesce(array_agg(v), '{}') from jsonb_array_elements_text(old_pending_val -> 'symbolIds') v)
                         else '{}' end;
        if not (pend_ids @> (select coalesce(array_agg(v), '{}') from unnest(new_ids) v where v <> all (old_ids))) then
          raise exception 'adding allowed pairs requires a queued pendingChange (24h)'
            using errcode = '23514';
        end if;
      end if;
    end if;
  end loop;

  return NEW;
end;
$$;

drop trigger if exists portfolio_locks_cooling_guard on public.portfolio_locks;
create trigger portfolio_locks_cooling_guard
  before insert or update on public.portfolio_locks
  for each row execute function public.guard_portfolio_locks_write();

create or replace function public.guard_portfolio_locks_delete()
returns trigger
language plpgsql
as $$
declare
  rule_key text;
  r jsonb;
  u timestamptz;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    return OLD;
  end if;
  foreach rule_key in array array['pairWhitelist', 'maxTrades', 'lotGuard'] loop
    r := OLD.locks -> rule_key;
    if r is null or jsonb_typeof(r) <> 'object' then
      continue;
    end if;
    if not public._locks_bool(r -> 'enabled') then
      continue;
    end if;
    u := public._locks_ts(r ->> 'unlockRequestedAt');
    if u is null or u + interval '24 hours' > now() then
      raise exception 'cannot delete locks while a rule is enforcing; disable it and wait out the 24h cooling-off'
        using errcode = '23514';
    end if;
  end loop;
  return OLD;
end;
$$;

drop trigger if exists portfolio_locks_delete_guard on public.portfolio_locks;
create trigger portfolio_locks_delete_guard
  before delete on public.portfolio_locks
  for each row execute function public.guard_portfolio_locks_delete();

-- ---------------------------------------------------------------------------
-- discipline_settings shape validation (same limits as the edge validator)
-- ---------------------------------------------------------------------------

create or replace function public.validate_discipline_settings_write()
returns trigger
language plpgsql
as $$
declare
  v_t jsonb;
  v_item jsonb;
  v_active text;
begin
  if coalesce(auth.role(), '') <> 'authenticated' then
    return NEW;
  end if;

  if NEW.checklist_templates is null or jsonb_typeof(NEW.checklist_templates) <> 'array' then
    raise exception 'checklist_templates must be an array' using errcode = '23514';
  end if;
  if jsonb_array_length(NEW.checklist_templates) > 50 then
    raise exception 'too many checklist templates (max 50)' using errcode = '23514';
  end if;

  for v_t in select value from jsonb_array_elements(NEW.checklist_templates) loop
    if jsonb_typeof(v_t) <> 'object' then
      raise exception 'checklist template must be an object' using errcode = '23514';
    end if;
    if coalesce(v_t ->> 'id', '') !~ '^[A-Za-z0-9_-]{1,64}$' then
      raise exception 'invalid checklist template id' using errcode = '23514';
    end if;
    if coalesce(v_t ->> 'name', '') !~ '\S' or char_length(v_t ->> 'name') > 100 then
      raise exception 'invalid checklist template name' using errcode = '23514';
    end if;
    if jsonb_typeof(v_t -> 'items') is distinct from 'array' then
      raise exception 'checklist template items must be an array' using errcode = '23514';
    end if;
    if jsonb_array_length(v_t -> 'items') > 200 then
      raise exception 'too many checklist items (max 200)' using errcode = '23514';
    end if;
    for v_item in select value from jsonb_array_elements(v_t -> 'items') loop
      if jsonb_typeof(v_item) <> 'object' then
        raise exception 'checklist item must be an object' using errcode = '23514';
      end if;
      if coalesce(v_item ->> 'id', '') !~ '^[A-Za-z0-9_-]{1,64}$' then
        raise exception 'invalid checklist item id' using errcode = '23514';
      end if;
      if coalesce(v_item ->> 'text', '') !~ '\S' or char_length(v_item ->> 'text') > 500 then
        raise exception 'invalid checklist item text' using errcode = '23514';
      end if;
      if coalesce(v_item ->> 'phase', '') not in ('pre-entry', 'in-trade', 'post-trade') then
        raise exception 'invalid checklist item phase' using errcode = '23514';
      end if;
    end loop;
  end loop;

  v_active := NEW.active_checklist_template_id;
  if v_active is not null and not exists (
    select 1 from jsonb_array_elements(NEW.checklist_templates) e where e ->> 'id' = v_active
  ) then
    raise exception 'active_checklist_template_id does not match any template' using errcode = '23514';
  end if;

  return NEW;
end;
$$;

drop trigger if exists discipline_settings_validate_write on public.discipline_settings;
create trigger discipline_settings_validate_write
  before insert or update on public.discipline_settings
  for each row execute function public.validate_discipline_settings_write();
