// Polish judgments from SAOS (saos.org.pl), the open repository of court
// judgments, which courts publish anonymized. Its coverage is uneven, and
// SAOS_COVERAGE says so to the model: common courts are current; the Supreme
// Court ends in 2016, the Constitutional Tribunal in 2015, the National Appeal
// Chamber in 2018; administrative courts are not there at all.

import { getJson, type PolishLawRequest } from "./http";
import { findPassages, htmlToText } from "./text";

const SAOS_API = "https://www.saos.org.pl/api";

export const SAOS_COURT_TYPES = [
  "COMMON",
  "SUPREME",
  "ADMINISTRATIVE",
  "CONSTITUTIONAL_TRIBUNAL",
  "NATIONAL_APPEAL_CHAMBER",
] as const;
export type SaosCourtType = (typeof SAOS_COURT_TYPES)[number];

export const SAOS_COVERAGE =
  "SAOS holds common court judgments up to date, Supreme Court judgments only until mid-2016, Constitutional Tribunal judgments until 2015, National Appeal Chamber (KIO) rulings until 2018, and no administrative court judgments. A judgment SAOS does not return may still exist.";

export function judgmentUrl(id: number): string {
  return `https://www.saos.org.pl/judgments/${id}`;
}

type RawJudgment = {
  id?: number;
  courtType?: string;
  courtCases?: Array<{ caseNumber?: string }>;
  judgmentType?: string;
  judgmentDate?: string;
  textContent?: string;
  keywords?: string[];
  division?: { name?: string; court?: { name?: string } };
  judges?: Array<{ name?: string }>;
  legalBases?: string[];
  referencedRegulations?: Array<{ text?: string }>;
  summary?: string | null;
  decision?: string | null;
};

export type JudgmentSummary = {
  id: number;
  case_numbers: string[];
  court_type: string | null;
  court: string | null;
  judgment_type: string | null;
  date: string | null;
  keywords: string[];
  url: string;
  /** Search hits only: the matching fragments SAOS returns. */
  snippet?: string;
};

function summarize(raw: RawJudgment, withSnippet: boolean): JudgmentSummary | null {
  if (typeof raw.id !== "number") return null;
  const court = [raw.division?.court?.name, raw.division?.name].filter(Boolean).join(", ");
  return {
    id: raw.id,
    case_numbers: (raw.courtCases ?? []).map((c) => c.caseNumber).filter((n): n is string => !!n),
    court_type: raw.courtType ?? null,
    court: court || null,
    judgment_type: raw.judgmentType ?? null,
    date: raw.judgmentDate ?? null,
    keywords: raw.keywords ?? [],
    url: judgmentUrl(raw.id),
    ...(withSnippet && raw.textContent
      ? { snippet: htmlToText(raw.textContent).slice(0, 700) }
      : {}),
  };
}

export async function searchJudgments(
  params: {
    query?: string;
    caseNumber?: string;
    courtType?: SaosCourtType;
    dateFrom?: string;
    dateTo?: string;
    limit?: number;
  },
  request: PolishLawRequest = {},
): Promise<{ total: number | null; judgments: JudgmentSummary[] }> {
  const url = new URL(`${SAOS_API}/search/judgments`);
  if (params.query) url.searchParams.set("all", params.query);
  if (params.caseNumber) url.searchParams.set("caseNumber", params.caseNumber);
  if (params.courtType) url.searchParams.set("courtType", params.courtType);
  if (params.dateFrom) url.searchParams.set("judgmentDateFrom", params.dateFrom);
  if (params.dateTo) url.searchParams.set("judgmentDateTo", params.dateTo);
  url.searchParams.set("pageSize", String(Math.min(Math.max(params.limit ?? 10, 1), 20)));
  // SAOS cannot rank by relevance; newest first is the useful order.
  url.searchParams.set("sortingField", "JUDGMENT_DATE");
  url.searchParams.set("sortingDirection", "DESC");
  const body = (await getJson("saos", url.toString(), request)) as {
    items?: RawJudgment[];
    info?: { totalResults?: number };
  };
  const judgments = (body.items ?? [])
    .map((item) => summarize(item, true))
    .filter((item): item is JudgmentSummary => item !== null);
  return { total: body.info?.totalResults ?? null, judgments };
}

export type JudgmentReading = JudgmentSummary & {
  judges: string[];
  legal_bases: string[];
  referenced_regulations: string[];
  summary: string | null;
  passages?: Array<{ passage: string }>;
  /** No search was asked for: the start of the judgment. */
  excerpt?: string;
  text_length: number;
};

export async function readJudgment(
  id: number,
  query: { find?: string },
  request: PolishLawRequest = {},
): Promise<JudgmentReading> {
  const body = (await getJson("saos", `${SAOS_API}/judgments/${id}`, request)) as {
    data?: RawJudgment;
  };
  const raw = body.data ?? {};
  const base = summarize({ ...raw, id }, false)!;
  const text = htmlToText(raw.textContent ?? "");
  return {
    ...base,
    judges: (raw.judges ?? []).map((judge) => judge.name).filter((name): name is string => !!name),
    legal_bases: raw.legalBases ?? [],
    referenced_regulations: (raw.referencedRegulations ?? [])
      .map((regulation) => regulation.text)
      .filter((value): value is string => !!value)
      .slice(0, 20),
    summary: raw.summary ? htmlToText(raw.summary) : null,
    text_length: text.length,
    ...(query.find
      ? { passages: findPassages(text, query.find).map(({ passage }) => ({ passage })) }
      : { excerpt: text.slice(0, 8_000) }),
  };
}
