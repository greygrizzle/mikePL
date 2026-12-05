# Dziennik Ustaw integration

Mike can research Polish legislation in the official Journal of Laws
(*Dziennik Ustaw*, DU) and Official Gazette (*Monitor Polski*, MP). The
assistant searches acts, checks an act's status, consolidated texts and
amendments, and quotes its official text with verified citations.

Acts are read from the Sejm's public
[ELI API](https://api.sejm.gov.pl/eli/openapi/ui), the service behind ISAP.
It needs no account or API key.

## Enable it

Dziennik Ustaw is a connector, and like every connector it is per workspace
(see [Connectors](connectors.md#workspace-availability)). A user adds it from
**Settings > Connectors > Discover > Dziennik Ustaw**. There is nothing to
enter: **Add** switches it on for the selected workspace. It then appears
under **Installed**, where its switch turns it off or on again, and
**Manage > Remove** returns it to **Discover**.

The switch is stored in `user_legal_source_connections` with source
`dziennik_ustaw`, one row per person per workspace (`org_id` null for
Personal), tied to the person's membership like the other connections. The
same table holds the [SAOS](saos.md) switch. Existing deployments must apply
`backend/migrations/20261205_01_legal_source_connections.sql`; fresh
installations already include the table in `backend/schema.sql`. On a
database without the table, the connector's tools are simply not offered.

The backend must be able to reach `https://api.sejm.gov.pl` over HTTPS.

## What the assistant can do

While the connector is on, the assistant is offered three tools in every
conversation of that workspace that offers connectors (assistant, project,
tabular and Word add-in chats):

| Tool | What it does |
| --- | --- |
| `dziennik_ustaw_search_acts` | Search DU or MP by Polish title words, ISAP keywords, year, type, announcement dates, and in-force status. Returns metadata only. |
| `dziennik_ustaw_get_act` | One act's status, dates, keywords and related acts (amending acts, consolidated texts, implementing acts, repeals, Constitutional Tribunal rulings). For an act with consolidated texts it names the latest one, the date it states the law as of, and the amendments taking effect after that date. |
| `dziennik_ustaw_read_act` | The act's full official text, as a source the assistant can search, read and cite. |

An act is addressed by its ELI path (`DU/2024/1061`, `MP/2023/15`) or its
usual citation (`Dz.U. 2024 poz. 1061`, `Dz. U. z 1964 r. Nr 16, poz. 93`).

The calls appear in the chat like other connector calls ("Dziennik Ustaw:
Read act"). A system-prompt section, added only while the tools are offered,
tells the assistant to quote the current wording from the latest
consolidated text (*tekst jednolity*), to check amendments that take effect
after its legal status date, and to give the act's citation with every quote.

## Text and citations

ISAP publishes older acts as HTML, mostly in their original wording, and
every act as PDF; consolidated texts are PDF only. Mike prefers the HTML and
otherwise reads the PDF's text layer. In HTML, each unit's label is kept on
the line of the text it numbers (`Art. 1. § 1. Kodeks niniejszy…`) and
superscript unit numbers keep their superscript (`Art. 449¹`). A scanned PDF
without a text layer cannot be read, and the assistant is told so. Texts
longer than 2,000,000 characters are not taken in.

The assistant receives the first 30,000 characters of an act and the doc_id
of the whole text, which it reads further with `read_document` and searches
with `find_in_document`. Dziennik Ustaw is a
[source provider](backend-architecture.md#provider-backed-source-documents)
for `eli:*` document ids
(`backend/src/modules/source-documents/sourceDocuments.dziennikUstaw.ts`):
citations of an act are verified verbatim against its text, as for other
legal sources.

Mike does not store act text. A citation keeps the act's `eli:` id, title,
link and quotes; opening the source later reads the act again from the ELI
API, which needs no connection, so anyone who can see the chat can open it.
The panel links to the act's ISAP page and its official PDF. The backend
keeps recently read texts in memory for 30 minutes.

## Troubleshooting

If a call reports that the Sejm ELI API could not be reached, confirm the
backend can open `https://api.sejm.gov.pl/eli/acts/DU/1964/93`. A status of
429 means the API is rate limiting; the assistant is told to wait.

If the assistant cites an original act where the current wording is wanted,
ask it to read the latest consolidated text named by `dziennik_ustaw_get_act`.
