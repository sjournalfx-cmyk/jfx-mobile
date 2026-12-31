-- MCP OAuth 2.0 tables for Gemini Connected Apps and other OAuth MCP clients.
-- Only accessed by the `jfx-api` Edge Function using the service_role key;
-- RLS is enabled with no anon/authenticated policies so clients cannot read
-- codes, tokens, or hashed secrets directly via the Data API.

create table if not exists public.mcp_oauth_clients (
  client_id text primary key,
  client_secret_hash text,
  client_name text,
  redirect_uris jsonb not null default '[]'::jsonb,
  grant_types jsonb not null default '["authorization_code","refresh_token"]'::jsonb,
  response_types jsonb not null default '["code"]'::jsonb,
  token_endpoint_auth_method text not null default 'none',
  created_at timestamptz not null default now()
);

create table if not exists public.mcp_oauth_codes (
  code_hash text primary key,
  client_id text not null,
  api_key_id uuid not null references public.api_keys(id) on delete cascade,
  redirect_uri text not null,
  scope text not null default 'mcp',
  code_challenge text,
  code_challenge_method text,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists mcp_oauth_codes_api_key_idx
  on public.mcp_oauth_codes (api_key_id);

create table if not exists public.mcp_oauth_tokens (
  id uuid primary key default gen_random_uuid(),
  access_token_hash text not null unique,
  refresh_token_hash text unique,
  client_id text not null,
  api_key_id uuid not null references public.api_keys(id) on delete cascade,
  scope text not null default 'mcp',
  access_expires_at timestamptz not null,
  refresh_expires_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);

create index if not exists mcp_oauth_tokens_api_key_idx
  on public.mcp_oauth_tokens (api_key_id);

alter table public.mcp_oauth_clients enable row level security;
alter table public.mcp_oauth_codes enable row level security;
alter table public.mcp_oauth_tokens enable row level security;

revoke all on public.mcp_oauth_clients from anon, authenticated;
revoke all on public.mcp_oauth_codes from anon, authenticated;
revoke all on public.mcp_oauth_tokens from anon, authenticated;
