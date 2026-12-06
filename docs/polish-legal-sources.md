# Polish legal sources

With `POLISH_LEGAL_SOURCES=true` in `backend/.env`, the assistant can check
Polish law itself instead of answering from memory:

- **Statutes and regulations** from the Sejm's ELI API
  (`api.sejm.gov.pl/eli`), the official database behind ISAP: Dziennik Ustaw
  and Monitor Polski.
- **Judgments** from [SAOS](https://www.saos.org.pl), the open repository of
  anonymized Polish court judgments.

Both are public services in Poland and need no key. The setting is off by
default, because a search sends its words to them.

## Tools

| Tool | What it does |
| --- | --- |
| `pl_law_search_acts` | Finds acts by words in their titles, newest first, in force by default. A consolidated-text announcement names the act it consolidates. |
| `pl_law_act_status` | An act's status, its newest consolidated text (tekst jednolity) with the date of its legal state, and the amending acts that take effect after that date, including future ones. |
| `pl_law_read_act` | One article (`"484"`, `"58a"`), passages matching word stems, or the start of the text. A base act is read from the Sejm Chancellery's current unified text when there is one (`text_source: "unified"`), otherwise from the published text. |
| `pl_law_search_judgments` | Finds judgments by words or by case number (sygnatura), newest first, with court, date, a snippet and a link. |
| `pl_law_read_judgment` | A judgment's court, judges, legal bases and passages matching word stems, or the start of its text. |

Acts can be named by ELI id (`DU/1964/93`) or journal reference
(`Dz.U. 2026 poz. 795`, `Dz. U. z 2026 r. poz. 795`). Searches match word
stems, so `kar umown` finds every inflection of "kara umowna".

The system prompt tells the model to:

- check an act's status before relying on it;
- cite the official consolidated text and say when a later amendment changes
  a provision;
- confirm a judgment's case number before citing it, and name its court and
  date (the same case number exists in several courts);
- link every act and judgment it relies on, and quote only text the tools
  returned;
- say which source could not be checked when a service is unavailable.

## Coverage and limits

- SAOS holds common court judgments up to date. Its Supreme Court judgments
  end in mid-2016, Constitutional Tribunal judgments in 2015 and National
  Appeal Chamber (KIO) rulings in 2018. It has no administrative court
  judgments. The tools tell the model so, and that a judgment SAOS does not
  return may still exist.
- The unified text (tekst ujednolicony) is the Sejm Chancellery's unofficial
  working text. The model quotes it but cites the official consolidated text.
- Passages are found by matching words, not by meaning.
- Answers cite acts and judgments with links. Quotes are not yet checked by
  `cite_sources` the way document quotes and CourtListener opinions are.
- ELI's servers intermittently answer 503; each request is retried twice
  before the tool reports the source unavailable.

## Data protection

- The tools are never offered in a workspace that keeps its work on local
  models, and a call the model names from memory there is not run.
- With pseudonymization on, they receive the tokens (`[PESEL_1]`), never the
  real identifiers.
- Tabular reviews do not use them.
