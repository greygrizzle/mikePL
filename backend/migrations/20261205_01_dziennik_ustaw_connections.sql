-- Migration date: 2026-12-05
--
-- Dziennik Ustaw (the Polish Journal of Laws) as a connector, per workspace.
--
-- The connector reads the Sejm's public ELI API, which needs no key, so a
-- connection is only its switch. A row means the person added the connector
-- to that workspace (Personal when org_id is null); `enabled` is its on/off
-- switch. No row: the connector is offered under Discover and the assistant
-- is not given its tools. Like the other connections, a workspace's row is
-- tied to the person's membership and goes with it.
--
-- Safe to re-run: create if not exists, drop-before-create for constraints.

create table if not exists public.user_dziennik_ustaw_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Null is Personal and must collide with itself.
alter table public.user_dziennik_ustaw_connections
  drop constraint if exists user_dziennik_ustaw_connections_workspace_key;
alter table public.user_dziennik_ustaw_connections
  add constraint user_dziennik_ustaw_connections_workspace_key
  unique nulls not distinct (user_id, org_id);

alter table public.user_dziennik_ustaw_connections
  drop constraint if exists user_dziennik_ustaw_connections_workspace_member_fkey;
alter table public.user_dziennik_ustaw_connections
  add constraint user_dziennik_ustaw_connections_workspace_member_fkey
  foreign key (org_id, user_id)
  references public.org_members(org_id, user_id) on delete cascade;

create index if not exists idx_user_dziennik_ustaw_connections_org
  on public.user_dziennik_ustaw_connections(org_id) where org_id is not null;

alter table public.user_dziennik_ustaw_connections enable row level security;
revoke all on public.user_dziennik_ustaw_connections from public, anon, authenticated;
grant select, insert, update, delete
  on public.user_dziennik_ustaw_connections
  to service_role;
