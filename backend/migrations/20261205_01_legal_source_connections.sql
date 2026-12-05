-- Migration date: 2026-12-05
--
-- Public legal sources as connectors, per workspace: Dziennik Ustaw (the
-- Polish Journal of Laws, through the Sejm's ELI API) and SAOS (Polish court
-- judgments).
--
-- These sources need no key, so a connection is only its switch. A row means
-- the person added that source to that workspace (Personal when org_id is
-- null); `enabled` is its on/off switch. No row: the source is offered under
-- Discover and the assistant is not given its tools. Like the other
-- connections, a workspace's rows are tied to the person's membership and go
-- with it.
--
-- Safe to re-run: create if not exists, drop-before-create for constraints.

create table if not exists public.user_legal_source_connections (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  org_id uuid,
  source text not null,
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.user_legal_source_connections
  drop constraint if exists user_legal_source_connections_source_check;
alter table public.user_legal_source_connections
  add constraint user_legal_source_connections_source_check
  check (source in ('dziennik_ustaw', 'saos'));

-- Null is Personal and must collide with itself.
alter table public.user_legal_source_connections
  drop constraint if exists user_legal_source_connections_workspace_key;
alter table public.user_legal_source_connections
  add constraint user_legal_source_connections_workspace_key
  unique nulls not distinct (user_id, org_id, source);

alter table public.user_legal_source_connections
  drop constraint if exists user_legal_source_connections_workspace_member_fkey;
alter table public.user_legal_source_connections
  add constraint user_legal_source_connections_workspace_member_fkey
  foreign key (org_id, user_id)
  references public.org_members(org_id, user_id) on delete cascade;

create index if not exists idx_user_legal_source_connections_org
  on public.user_legal_source_connections(org_id) where org_id is not null;

alter table public.user_legal_source_connections enable row level security;
revoke all on public.user_legal_source_connections from public, anon, authenticated;
grant select, insert, update, delete
  on public.user_legal_source_connections
  to service_role;
