-- Migration date: 2026-12-06
-- Native Microsoft 365 connectors: SharePoint and OneDrive through Microsoft
-- Graph with a per-user delegated OAuth grant from the organization's Entra
-- ID tenant. One grant per person, workspace and service; provider names the
-- service ('sharepoint' today; Outlook mail can join it later). Both tables
-- are service-role only: RLS is on with no user policies and the browser
-- roles get nothing, so only the backend reads the encrypted tokens.

create table if not exists public.user_microsoft_tokens (
  id uuid not null default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- An organization, or null for Personal.
  org_id uuid,
  provider text not null,
  -- Rotates on every new connection, so approvals and settings computed from
  -- an old grant cannot act on a new one.
  grant_id uuid not null default gen_random_uuid(),
  -- The Microsoft account and tenant this connection signed in as; display
  -- and verification only.
  account_email text,
  account_id text,
  tenant_id text,
  encrypted_access_token text not null,
  access_token_iv text not null,
  access_token_tag text not null,
  encrypted_refresh_token text not null,
  refresh_token_iv text not null,
  refresh_token_tag text not null,
  scope text not null,
  expires_at timestamptz not null,
  enabled boolean not null default true,
  require_write_approval boolean not null default true,
  read_only boolean not null default false,
  disabled_tools text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint user_microsoft_tokens_pkey primary key (id),
  constraint user_microsoft_tokens_workspace_key
    unique nulls not distinct (user_id, org_id, provider),
  constraint user_microsoft_tokens_workspace_member_fkey
    foreign key (org_id, user_id)
    references public.org_members(org_id, user_id) on delete cascade
);

alter table public.user_microsoft_tokens
  drop constraint if exists user_microsoft_tokens_provider_check;
alter table public.user_microsoft_tokens
  add constraint user_microsoft_tokens_provider_check
  check (provider in ('sharepoint'));

create index if not exists idx_user_microsoft_tokens_org
  on public.user_microsoft_tokens(org_id) where org_id is not null;

create table if not exists public.microsoft_oauth_states (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  -- The workspace the sign-in was started in; the callback completes its grant.
  org_id uuid,
  provider text not null,
  state_hash text not null unique,
  encrypted_state_config text not null,
  state_config_iv text not null,
  state_config_tag text not null,
  expires_at timestamptz not null,
  constraint microsoft_oauth_states_workspace_member_fkey
    foreign key (org_id, user_id)
    references public.org_members(org_id, user_id) on delete cascade
);

alter table public.microsoft_oauth_states
  drop constraint if exists microsoft_oauth_states_provider_check;
alter table public.microsoft_oauth_states
  add constraint microsoft_oauth_states_provider_check
  check (provider in ('sharepoint'));

create index if not exists microsoft_oauth_states_owner
  on public.microsoft_oauth_states(user_id, provider);

alter table public.user_microsoft_tokens enable row level security;
alter table public.microsoft_oauth_states enable row level security;
revoke all on public.user_microsoft_tokens, public.microsoft_oauth_states
  from public, anon, authenticated;
grant select, insert, update, delete
  on public.user_microsoft_tokens, public.microsoft_oauth_states
  to service_role;

-- Serialize connection replacement and disconnect on the owning auth row. The
-- state is consumed in the same transaction as the token write, so a
-- cancelled, expired or replayed callback cannot recreate a connection.
create or replace function public.complete_microsoft_oauth(
  p_state_hash text, p_provider text, p_tokens jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare v_state public.microsoft_oauth_states;
begin
  select * into v_state from public.microsoft_oauth_states
    where state_hash = p_state_hash and provider = p_provider;
  if not found then return false; end if;
  perform 1 from auth.users where id = v_state.user_id for update;
  if not found then return false; end if;
  delete from public.microsoft_oauth_states
    where state_hash = p_state_hash and provider = p_provider
      and expires_at > now()
    returning * into v_state;
  if not found then return false; end if;
  insert into public.user_microsoft_tokens (
    user_id, org_id, provider, account_email, account_id, tenant_id,
    encrypted_access_token, access_token_iv, access_token_tag,
    encrypted_refresh_token, refresh_token_iv, refresh_token_tag,
    scope, expires_at
  ) values (
    v_state.user_id, v_state.org_id, p_provider,
    p_tokens->>'account_email', p_tokens->>'account_id', p_tokens->>'tenant_id',
    p_tokens->>'encrypted_access_token', p_tokens->>'access_token_iv',
    p_tokens->>'access_token_tag', p_tokens->>'encrypted_refresh_token',
    p_tokens->>'refresh_token_iv', p_tokens->>'refresh_token_tag',
    p_tokens->>'scope', (p_tokens->>'expires_at')::timestamptz
  ) on conflict (user_id, org_id, provider) do update set
    grant_id = gen_random_uuid(),
    account_email = excluded.account_email,
    account_id = excluded.account_id,
    tenant_id = excluded.tenant_id,
    encrypted_access_token = excluded.encrypted_access_token,
    access_token_iv = excluded.access_token_iv,
    access_token_tag = excluded.access_token_tag,
    encrypted_refresh_token = excluded.encrypted_refresh_token,
    refresh_token_iv = excluded.refresh_token_iv,
    refresh_token_tag = excluded.refresh_token_tag,
    scope = excluded.scope,
    expires_at = excluded.expires_at,
    updated_at = now();
  return true;
end;
$$;
revoke all on function public.complete_microsoft_oauth(text, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.complete_microsoft_oauth(text, text, jsonb)
  to service_role;

create or replace function public.disconnect_microsoft(
  p_user_id uuid, p_provider text, p_org_id uuid default null
)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users where id = p_user_id for update;
  if not found then return; end if;
  delete from public.microsoft_oauth_states
    where user_id = p_user_id and provider = p_provider
      and org_id is not distinct from p_org_id;
  delete from public.user_microsoft_tokens
    where user_id = p_user_id and provider = p_provider
      and org_id is not distinct from p_org_id;
end;
$$;
revoke all on function public.disconnect_microsoft(uuid, text, uuid)
  from public, anon, authenticated;
grant execute on function public.disconnect_microsoft(uuid, text, uuid)
  to service_role;
