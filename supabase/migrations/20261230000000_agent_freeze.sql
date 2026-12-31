-- Add freeze state to portfolios so users can pause Agent API & MCP access.
alter table public.portfolios
  add column if not exists is_frozen boolean not null default false,
  add column if not exists frozen_at timestamptz;
