# SAOS integration

Mike can research Polish court judgments in
[SAOS](https://www.saos.org.pl) (*System Analizy Orzeczeń Sądowych*), a
public database of judgments of the common courts (*sądy powszechne*), the
Supreme Court (*Sąd Najwyższy*), the Constitutional Tribunal (*Trybunał
Konstytucyjny*) and the National Appeal Chamber (*Krajowa Izba Odwoławcza*,
KIO). The assistant searches judgments and quotes their text with verified
citations.

Judgments are read from the public
[SAOS API](https://www.saos.org.pl/help/index.php/dokumentacja-api). It needs
no account or API key.

## Coverage

SAOS takes the common courts' judgments from the Ministry of Justice's
publication portal and keeps them current. Its copies of Supreme Court,
Constitutional Tribunal and KIO rulings stop several years ago, and it holds
no administrative court (NSA/WSA) judgments. The assistant is told this, so it
reports a gap in SAOS rather than the absence of a ruling.

SAOS data has occasional typing errors. A judgment date that cannot be right
(later than next year) is left out rather than cited.

## Enable it

SAOS is a connector, and like every connector it is per workspace (see
[Connectors](connectors.md#workspace-availability)). A user adds it from
**Settings > Connectors > Discover > SAOS**. There is nothing to enter:
**Add** switches it on for the selected workspace. It then appears under
**Installed**, where its switch turns it off or on again, and **Manage >
Remove** returns it to **Discover**.

The switch is stored in `user_legal_source_connections` with source `saos`,
one row per person per workspace (`org_id` null for Personal), next to the
[Dziennik Ustaw](dziennik-ustaw.md) switch. Existing deployments must apply
`backend/migrations/20261205_01_legal_source_connections.sql`; fresh
installations already include the table in `backend/schema.sql`. On a
database without the table, the connector's tools are simply not offered.

The backend must be able to reach `https://www.saos.org.pl` over HTTPS.

## What the assistant can do

While the connector is on, the assistant is offered two tools in every
conversation of that workspace that offers connectors (assistant, project,
tabular and Word add-in chats):

| Tool | What it does |
| --- | --- |
| `saos_search_judgments` | Search by Polish words in the text, case number (*sygnatura*), court type, common court level or name, Supreme Court chamber, judge, SAOS keywords, legal basis (`art. 448 k.c.`), cited act (by title words or Dziennik Ustaw entry such as `1964/93`), judgment type and date range; sort by relevance, date or how often other judgments cite it. Returns each judgment's SAOS id, court, case number, date, judges, keywords and a short excerpt. |
| `saos_read_judgment` | One judgment's full text and details, by SAOS id: court and division, judges, legal bases, cited acts and judgments, and the text with its reasons (*uzasadnienie*) and dissenting opinions (*zdania odrębne*) where published. The text becomes a source the assistant can search, read and cite. |

The calls appear in the chat like other connector calls ("SAOS: Read
judgment"). A system-prompt section, added only while the tools are offered,
tells the assistant to quote judgments verbatim from the text read in the
turn, to identify each by court, form, date and case number, and to present
judgments other than Supreme Court resolutions with the force of a legal
principle and Constitutional Tribunal rulings as persuasive rather than
binding.

## Text and citations

Common courts' judgments come as HTML and are reduced to plain text with
paragraph breaks; the other courts' judgments come as plain text. Texts longer
than 1,000,000 characters are not taken in.

The assistant receives the first 30,000 characters of a judgment and the
doc_id of the whole text, which it reads further with `read_document` and
searches with `find_in_document`. SAOS is a
[source provider](backend-architecture.md#provider-backed-source-documents)
for `saos:*` document ids
(`backend/src/modules/source-documents/sourceDocuments.saos.ts`): citations of
a judgment are verified verbatim against its text, as for other legal
sources.

Mike does not store judgment text. A citation keeps the judgment's `saos:` id,
title, links and quotes; opening the source later reads the judgment again
from the SAOS API, which needs no connection, so anyone who can see the chat
can open it. The panel links to the judgment's page on SAOS and, where SAOS
names one, to its original publisher (the Ministry of Justice's portal for
common courts, the Tribunal's site for its rulings). The backend keeps
recently read judgments in memory for 30 minutes.

## Troubleshooting

If a call reports that the SAOS API could not be reached, confirm the backend
can open `https://www.saos.org.pl/api/judgments/31345`. A status of 429 means
the API is rate limiting; the assistant is told to wait.

For administrative court judgments, or Supreme Court and Constitutional
Tribunal rulings newer than SAOS holds, use the courts' own databases
(orzeczenia.nsa.gov.pl, sn.pl, trybunal.gov.pl).
