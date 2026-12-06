-- Migration date: 2026-12-06
-- A third organization data policy between 'standard' and 'local_only':
-- 'pseudonymize' runs on the models the deployment allows, but replaces
-- PESEL, NIP, REGON, KRS, account, identity card, passport and land register
-- numbers, e-mail addresses and phone numbers with tokens before any text
-- reaches a cloud model, and puts the real values back in the answer
-- (backend/src/lib/llm/pseudonymize, docs/data-policy.md).
alter table public.organizations
  drop constraint if exists organizations_data_policy_check;
alter table public.organizations
  add constraint organizations_data_policy_check
  check (data_policy in ('standard', 'pseudonymize', 'local_only'));
