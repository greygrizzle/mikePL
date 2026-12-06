// The assistant's Polish legal research tools: statutes and regulations from
// the Sejm's ELI API, judgments from SAOS. Offered when the deployment sets
// POLISH_LEGAL_SOURCES=true, and never in a workspace that keeps its work
// local, because a search sends its words to those public services.

import {
  actStatus,
  parseEliId,
  PolishLawSourceError,
  readAct,
  readJudgment,
  SAOS_COURT_TYPES,
  SAOS_COVERAGE,
  searchActs,
  searchJudgments,
  type SaosCourtType,
} from "../../../../lib/polishLaw";

export const POLISH_LAW_TOOL_NAMES = {
  searchActs: "pl_law_search_acts",
  actStatus: "pl_law_act_status",
  readAct: "pl_law_read_act",
  searchJudgments: "pl_law_search_judgments",
  readJudgment: "pl_law_read_judgment",
} as const;

const NAMES = new Set<string>(Object.values(POLISH_LAW_TOOL_NAMES));

export function isPolishLawTool(name: string): boolean {
  return NAMES.has(name);
}

export const POLISH_LAW_SYSTEM_PROMPT = `POLISH LAW RESEARCH:
For questions of Polish law, check the law itself instead of relying on memory.

Statutes (ELI, the Sejm's official database behind ISAP):
1. Find the act with pl_law_search_acts (title words, e.g. "kodeks cywilny", "ochronie danych osobowych"), or use its Dz.U. reference directly.
2. Before relying on an act, call pl_law_act_status: it gives the newest consolidated text (tekst jednolity) and the amending acts that take effect after it, including changes not yet in force.
3. Read provisions with pl_law_read_act, by article ("415", "484") or with find using word stems that match every inflection ("kar umown", "przedawni").
4. Cite an act by its consolidated text, e.g. "art. 484 § 2 k.c. (t.j. Dz.U. 2026 poz. 795)", link it with the url returned, and say if a later amendment changes the provision. A text_source of "unified" is the Sejm Chancellery's unofficial unified text: quote it, but cite the official consolidated text.

Judgments (SAOS):
- Search with pl_law_search_judgments by words (newest first) or by case number (sygnatura). Read with pl_law_read_judgment, using find with word stems.
- ${SAOS_COVERAGE}
- The same case number can exist in several courts: name the court and date.
- Before you cite a Polish judgment by case number, confirm it with pl_law_search_judgments. If it cannot be confirmed, say so instead of citing it.
- Link each judgment you rely on with the url returned and quote only text the tools returned.

If a tool reports that a service is unavailable, say which source could not be checked; do not fill the gap from memory as if it were checked.`;

const STEMS =
  "Matching ignores case and inflection only as far as the words given: use stems such as \"kar umown\" to match \"kara umowna\", \"kary umownej\" and \"karę umowną\".";

export const POLISH_LAW_TOOLS = [
  {
    type: "function",
    function: {
      name: POLISH_LAW_TOOL_NAMES.searchActs,
      description:
        "Search Polish statutes and regulations (Dziennik Ustaw, Monitor Polski) by words in their titles. Returns each act's ELI id, Dz.U. reference, title, type, status and link, newest first. A consolidated-text announcement (Obwieszczenie … w sprawie ogłoszenia jednolitego tekstu) names the act it consolidates.",
      parameters: {
        type: "object",
        properties: {
          title: {
            type: "string",
            description: 'Words from the title, e.g. "kodeks cywilny" or "prawo upadłościowe".',
          },
          year: { type: "integer", description: "Only acts published in this year." },
          type: {
            type: "string",
            description: 'Only acts of this type, e.g. "Ustawa", "Rozporządzenie", "Obwieszczenie".',
          },
          journal: {
            type: "string",
            enum: ["DU", "MP"],
            description: "DU (Dziennik Ustaw, the default) or MP (Monitor Polski).",
          },
          in_force_only: { type: "boolean", description: "Only acts in force. Default true." },
          limit: { type: "integer", minimum: 1, maximum: 25 },
        },
        required: ["title"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: POLISH_LAW_TOOL_NAMES.actStatus,
      description:
        "The legal status of a Polish act: whether it is in force, its newest consolidated text (tekst jednolity) with the date of its legal state, and amending acts taking effect after that date (including future ones).",
      parameters: {
        type: "object",
        properties: {
          act: {
            type: "string",
            description: 'The act as an ELI id ("DU/1964/93") or a journal reference ("Dz.U. 1964 nr 16 poz. 93").',
          },
        },
        required: ["act"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: POLISH_LAW_TOOL_NAMES.readAct,
      description: `Read a Polish act's text: one article, passages matching words, or, with neither, its beginning. For a base act the current unified text is read when the Sejm publishes one. ${STEMS}`,
      parameters: {
        type: "object",
        properties: {
          act: {
            type: "string",
            description: 'The act as an ELI id ("DU/1964/93") or a journal reference ("Dz.U. 2026 poz. 795").',
          },
          article: { type: "string", description: 'An article number, e.g. "484" or "58a".' },
          find: { type: "string", description: "Words or word stems to find in the act." },
        },
        required: ["act"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: POLISH_LAW_TOOL_NAMES.searchJudgments,
      description: `Search Polish judgments in SAOS by words in their text or by case number (sygnatura), newest first. Returns ids, case numbers, court, date, a snippet and a link. ${SAOS_COVERAGE}`,
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Words that must appear in the judgment." },
          case_number: { type: "string", description: 'A case number, e.g. "I ACa 756/12" or "III CZP 11/20".' },
          court_type: { type: "string", enum: [...SAOS_COURT_TYPES] },
          date_from: { type: "string", description: "YYYY-MM-DD" },
          date_to: { type: "string", description: "YYYY-MM-DD" },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: POLISH_LAW_TOOL_NAMES.readJudgment,
      description: `Read a judgment from SAOS by id: its court, judges, legal bases and either passages matching words or the beginning of its text. ${STEMS}`,
      parameters: {
        type: "object",
        properties: {
          id: { type: "integer", description: "The SAOS id from pl_law_search_judgments." },
          find: { type: "string", description: "Words or word stems to find in the judgment." },
        },
        required: ["id"],
      },
    },
  },
] as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function invalid(message: string): string {
  return JSON.stringify({ error: message });
}

function unavailable(error: unknown): string {
  if (error instanceof PolishLawSourceError) {
    const name = error.source === "eli" ? "The Sejm's ELI database" : "SAOS";
    const detail =
      error.status === 404
        ? "has no such act or judgment"
        : "could not be reached or answered with an error";
    return JSON.stringify({ error: `${name} ${detail}. Say that this source could not be checked.` });
  }
  throw error;
}

/** Runs one pl_law_* call and returns the tool result the model reads. */
export async function runPolishLawTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  const request = { signal };
  try {
    switch (name) {
      case POLISH_LAW_TOOL_NAMES.searchActs: {
        const title = text(args.title);
        if (!title) return invalid("Give words from the act's title.");
        const result = await searchActs(
          {
            title,
            year: integer(args.year),
            type: text(args.type),
            publisher: args.journal === "MP" ? "MP" : "DU",
            inForceOnly: args.in_force_only !== false,
            limit: integer(args.limit),
          },
          request,
        );
        return JSON.stringify(result);
      }
      case POLISH_LAW_TOOL_NAMES.actStatus:
      case POLISH_LAW_TOOL_NAMES.readAct: {
        const eli = parseEliId(text(args.act) ?? "");
        if (!eli) return invalid('Name the act as an ELI id ("DU/1964/93") or "Dz.U. <year> poz. <position>".');
        if (name === POLISH_LAW_TOOL_NAMES.actStatus) {
          return JSON.stringify(await actStatus(eli, request));
        }
        const reading = await readAct(eli, { article: text(args.article), find: text(args.find) }, request);
        if (reading.articles?.length === 0 && !reading.passages?.length) {
          return JSON.stringify({
            ...reading,
            note: "No such article in this text. Check the article number, or search with find.",
          });
        }
        return JSON.stringify(reading);
      }
      case POLISH_LAW_TOOL_NAMES.searchJudgments: {
        const query = text(args.query);
        const caseNumber = text(args.case_number);
        if (!query && !caseNumber) return invalid("Give a query or a case number.");
        const courtType = SAOS_COURT_TYPES.find((type) => type === args.court_type) as
          | SaosCourtType
          | undefined;
        const dateFrom = text(args.date_from);
        const dateTo = text(args.date_to);
        const result = await searchJudgments(
          {
            query,
            caseNumber,
            courtType,
            dateFrom: dateFrom && DATE.test(dateFrom) ? dateFrom : undefined,
            dateTo: dateTo && DATE.test(dateTo) ? dateTo : undefined,
            limit: integer(args.limit),
          },
          request,
        );
        return JSON.stringify(
          result.judgments.length ? result : { ...result, note: SAOS_COVERAGE },
        );
      }
      case POLISH_LAW_TOOL_NAMES.readJudgment: {
        const id = integer(args.id);
        if (id === undefined || id <= 0) return invalid("Give the judgment's SAOS id.");
        return JSON.stringify(await readJudgment(id, { find: text(args.find) }, request));
      }
      default:
        return invalid(`Unknown tool ${name}.`);
    }
  } catch (error) {
    return unavailable(error);
  }
}
