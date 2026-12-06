-- Migration date: 2026-12-06
-- An organization's data policy for the work in its workspace. 'standard'
-- runs on the models the deployment allows (backend/.env, see
-- docs/data-policy.md). 'local_only' keeps every model request on local
-- models (Ollama on the deployment's own network, models declared
-- location: "local") and turns off web search and connectors there, for
-- matters whose material must not leave the firm's infrastructure. Owners
-- choose it; only owners can relax it.
alter table public.organizations
  add column if not exists data_policy text not null default 'standard';

alter table public.organizations
  drop constraint if exists organizations_data_policy_check;
alter table public.organizations
  add constraint organizations_data_policy_check
  check (data_policy in ('standard', 'local_only'));
