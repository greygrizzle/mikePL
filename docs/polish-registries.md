# Polish public registers

With `POLISH_REGISTRIES=true` in `backend/.env`, the assistant can check facts
about a Polish company or other entity in the register that keeps them:

- the **National Court Register (KRS)**, through the Ministry of Justice's
  open API (`api-krs.ms.gov.pl`);
- the **VAT white list** (wykaz podatników VAT, art. 96b of the VAT Act),
  through the Ministry of Finance's API (`wl-api.mf.gov.pl`).

Both are public services in Poland and need no key. The setting is off by
default and independent of `POLISH_LEGAL_SOURCES`, because a lookup sends the
number it looks up to the register.

## Tools

| Tool | What it does |
| --- | --- |
| `pl_registry_krs` | An entity's KRS extract: name, legal form, NIP, REGON, seat and address, share capital, the representation rule, the management board by function, procurators, supervisory bodies, main activity, the latest financial statement filed, and sections 4 and 6 (debts and enforcement; liquidation, bankruptcy, restructuring, mergers). With `as_of` (YYYY-MM-DD), the state after the last entry made on or before that day, with the entries around it. |
| `pl_registry_vat_whitelist` | A taxpayer by NIP, REGON or account number on a given day: VAT status, registration, refusal, removal or restoration and its basis, representatives, procurators, partners and the accounts on the list. Given a NIP and an account, whether that account is on the list for that taxpayer, virtual accounts included. |

Every white-list answer carries the Ministry's `request_id`; the system prompt
tells the model to quote it with the date checked, since the Ministry's search
accepts it as proof of the check.

### The state of a company on a past day

The full KRS extract records every value with the entry that introduced it and
the entry that struck it out. `as_of` keeps the values in force after the last
entry made on or before that day, so the assistant can answer "how could this
company be represented when the contract was signed?" from the register's own
history. The system prompt reminds the model that many entries record a change
rather than make it: a board member's appointment usually takes effect under
the company's resolution, and the entry can come later. The answer names the
entries it relies on and the next one.

## Limits

- **People are masked.** The open KRS API masks natural persons' names and
  PESEL numbers, so the KRS tool reports board members and procurators by
  function only. The model is told not to guess who they are and to point to
  the official extract at
  [wyszukiwarka-krs.ms.gov.pl](https://wyszukiwarka-krs.ms.gov.pl/), which
  shows names.
- **The VAT white list sits behind an anti-bot gateway.** Tested from a cloud
  data centre, it answered the backend's first requests and then refused that
  network for a while after a short burst. When it answers with a web page
  instead of data, the tool tells the model that the list could not be checked
  and gives the user the Ministry's search page, and the backend does not ask
  the list again for five minutes, since asking only prolongs the refusal.
  Check how it behaves from the deployment's own network before relying on it.
- The white list allows a limited number of searches per day. When it refuses
  a request (a bad number, a date out of range, the limit), the tool passes on
  its own message.
- KRS covers entities registered since 2001. An entity removed long ago, or
  registered only in an older register, is not in it.
- The registers are not yet covered by `cite_sources`; answers cite them with
  the links and request ids the tools return.
- CRBR (beneficial owners), KRZ (insolvency) and REGON (GUS BIR, which needs a
  key) are not covered yet.

## Data protection

- The tools are never offered in a workspace that keeps its work on local
  models, and a call the model names from memory there is not run.
- With pseudonymization on, a register lookup gets the real number back from
  its token (`[NIP_1]` → the NIP): a token is useless to a register, and the
  number goes only to the public register that already holds it. What the
  request reveals is that someone looked the number up. The register's answer
  is pseudonymized like every tool result before the model sees it.
- The white-list tool leaves out the PESEL numbers the list gives for
  individuals; names stay, because they say who may represent a taxpayer.
- Tabular reviews do not use them.
