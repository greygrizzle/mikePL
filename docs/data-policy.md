# Data policy

A deployment that must keep client material inside a jurisdiction (GDPR data
residency, a lawyer's duty of professional secrecy) can declare where model
requests may go. The rule is enforced by the model layer itself, so it holds
for every surface: assistant and project chats, tabular reviews, playbooks,
the Word add-in, titles, subagents and memory curation.

There are two levels:

- **The deployment's policy**, set by the operator in `backend/.env`. It
  bounds everything: no person or organization can choose a provider, region,
  endpoint or search outside it.
- **An organization's data policy**, set by its owners and admins in
  **Settings → Features → Data protection** while in its workspace.
  "Pseudonymize identifiers" replaces identifiers with tokens before they
  reach a cloud model; "Keep work on local models" restricts that workspace's
  work to local models.

Without any of the variables below and with every organization on the
default, Mike behaves exactly as before.

## Deployment variables

| Variable | Meaning |
| --- | --- |
| `MODEL_PROVIDERS_ALLOWED` | Comma-separated providers whose models may run: `claude`, `gemini`, `openai`, `mistral`, `openai-compatible`, `openrouter`, `vercel`, `opencode-go`, `bedrock`, `azure`, `azure-foundry`, `vertex`, `xai`, `custom`, `ollama`. Unset: every provider. |
| `MODEL_REGIONS_ALLOWED` | Comma-separated cloud regions requests may run in; a trailing `*` is a prefix wildcard (`eu-*`, `europe-*`). Unset: any region. |
| `MODEL_ENDPOINT_HOSTS_ALLOWED` | Comma-separated hostnames for endpoint-addressed providers (Azure OpenAI, Azure AI Foundry, a custom endpoint, a configured cloud model). A host does not admit its subdomains. |
| `WEB_SEARCH_DISABLED` | `true`: no web search and no page reading, whatever anyone has chosen. Search services disappear from Settings. |
| `PSEUDONYMIZE_IDENTIFIERS` | `true`: every request to a cloud model, in every workspace, has its identifiers pseudonymized (see below). |

### How a model is judged

1. **Provider.** With `MODEL_PROVIDERS_ALLOWED` set, a provider must be listed.
   With only `MODEL_REGIONS_ALLOWED` set, only providers Mike can place in a
   region run: Bedrock, Vertex, the endpoint providers and Ollama. A provider
   Mike cannot place (Anthropic's, OpenAI's, Google's and Mistral's own APIs,
   the routers, xAI) runs under a region policy only when the operator names
   it in `MODEL_PROVIDERS_ALLOWED`. Naming it is the operator's statement that
   its processing location is acceptable, for example under a data processing
   agreement that fixes it; the startup log warns about each one.
2. **Region.**
   - Amazon Bedrock: the region of the key in use must match. A cross-region
     inference profile routes across its whole geography, so `eu.` model ids
     need `eu-*` (not just `eu-central-1`), and `global.` ids need `*`. A plain
     model id or a `foundation-model/` ARN runs in the key's region. An
     application inference profile does not show where it routes and is
     refused.
   - Vertex AI: the location must match. `global` matches only an explicit
     `global` or `*`.
3. **Endpoint.** Under a region policy, or whenever
   `MODEL_ENDPOINT_HOSTS_ALLOWED` is set, Azure, Azure AI Foundry, custom and
   configured cloud models need their host listed. Region alone cannot be
   checked for them.
4. **Ollama.** Local Ollama models always pass the region check. Ollama's
   cloud models (a tag ending in `cloud`, such as `gpt-oss:120b-cloud`) and an
   `OLLAMA_BASE_URL` on `ollama.com` run on Ollama's servers and are refused
   under a region policy and in local-only workspaces.

A model the policy refuses is left out of model lists and fails with a
message naming the policy if it is still requested. Provider key cards for
refused providers are not shown, and deployment keys for them are ignored.

### Startup warnings

The backend logs `[data-policy]` warnings at boot for an unknown provider
name, a provider whose region cannot be checked, endpoint providers allowed
without a host list, error reports still going to the Mike project's Sentry,
and web search not disabled.

## Pseudonymized identifiers

With `PSEUDONYMIZE_IDENTIFIERS=true`, or in a workspace whose owners turned on
**Pseudonymize identifiers**, the model layer replaces identifiers with tokens
in everything a cloud model is sent, and puts the real values back in
everything Mike receives from it:

| Token | Identifier | How it is recognised |
| --- | --- | --- |
| `[PESEL_n]` | PESEL | 11 digits, check digit and a valid date of birth |
| `[NIP_n]` | NIP | 10 digits, with or without dashes or `PL`, check digit |
| `[REGON_n]` | REGON | 14 digits with check digit; 9 digits with check digit after the word "REGON" |
| `[KRS_n]` | KRS number | 10 digits after the word "KRS" |
| `[RACHUNEK_n]` | Polish bank account (NRB or IBAN) | 26 digits, with or without `PL` and spaces, IBAN check |
| `[DOWOD_n]` | identity card | 3 letters and 6 digits, check digit |
| `[PASZPORT_n]` | passport | 2 letters and 7 digits after the word "paszport" or "passport" |
| `[KW_n]` | land and mortgage register | `WA1M/00012345/1`, check digit |
| `[EMAIL_n]` | e-mail address | |
| `[TELEFON_n]` | phone number | `+48`/`0048`, or 9 digits after "tel.", "telefon", "kom." |

What this covers:

- The system prompt, every message (and replayed reasoning), and every tool
  result: documents read, search hits, table cells.
- Streamed answers and reasoning, the final answer, titles and other one-shot
  completions are restored before anyone sees or stores them. A token split
  across streamed chunks is held back until it is complete.
- Tool calls run with the real values, so finding a document by a PESEL or
  editing a clause that contains a NIP still works. The exceptions are web
  search, page reading, CourtListener and the Polish legal sources: those
  send their input to a public service, so they receive the tokens. The
  Polish register lookups (KRS, VAT white list) get the real number, which
  they send only to the register that holds it; see
  [Polish public registers](polish-registries.md).
- The same identifier always gets the same token within a request, and tokens
  are numbered in order of appearance, so a provider's prompt cache keeps
  working. The mapping is held in memory for one request and never stored.
- Local models (local Ollama, configured models declared `location: "local"`)
  get the real values: nothing sent to them leaves the deployment.
- Each chat turn's `chat.message` audit row records
  `detail.identifiers_pseudonymized: true`.

What it does not do: names, addresses, dates and the facts of a matter are
still sent. The result is pseudonymized personal data in the sense of
Article 4(5) GDPR, not anonymous data: it reduces what a provider receives
(data minimisation, Article 25) and does not replace a lawful basis, a data
processing agreement or the deployment's region policy. For matters whose
material must not leave the firm at all, use a local-only workspace.

A workspace's three data policies are ordered: standard, pseudonymize,
local-only. Any owner or admin can move it to a stricter one; only an owner
can move it to a looser one. Existing deployments must apply
`backend/migrations/20261206_02_org_data_policy_pseudonymize.sql` as well.

## Local-only workspaces

When an organization turns on **Keep work on local models**:

- every model request of work in its workspace must use Ollama on the
  deployment's own network, or a model declared with `location: "local"` in
  `MIKE_MODEL_CONFIG_JSON` (see [configured models](configured-models.md));
- no web search, page reading, CourtListener research, Polish legal source,
  Polish register lookup, MCP connector or Google Workspace tool is offered there, and a case-law
  call the model names anyway is not run;
- title, subagent and memory-curation models fall back to the chat model when
  the organization's choice is a cloud model.

Any owner or admin can turn it on. Only an owner can turn it off, because that
lets the organization's work reach cloud models again. Each change is recorded
in the audit log as `org.preferences.updated` with the new value.

The setting is read for every piece of work. If it cannot be read, the work
fails rather than running on a cloud model.

Existing deployments must apply
`backend/migrations/20261206_01_org_data_policy.sql`; fresh installations
already include it in `backend/schema.sql`. Until the migration has run every
organization reads as standard.

## Audit trail

Each chat turn's `chat.message` audit row records where the model processed
it in `detail.model_destination`, for example `bedrock:eu-central-1`,
`azure:kancelaria.openai.azure.com`, `ollama:local` or `mistral`.

## What the policy does not cover

The policy governs model requests and web search. It does not choose where
Mike's database, file storage or error reports live: put Supabase and object
storage in the jurisdiction you need and set `SENTRY_DISABLED=true` or your
own `SENTRY_DSN`. Connectors outside local-only workspaces send what the
assistant asks them to their own services; leave them uninstalled or set them
to read-only where that matters.
