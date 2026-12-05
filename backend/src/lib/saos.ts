// Client for the public API of SAOS (System Analizy Orzeczeń Sądowych,
// https://www.saos.org.pl), a database of Polish court judgments: common
// courts, the Supreme Court, the Constitutional Tribunal and the National
// Appeal Chamber (KIO).
//
// The API needs no key. Every request goes to the one fixed origin below
// through guardedFetch, which re-checks each connection's address and each
// redirect hop. A judgment's text comes as HTML (common courts) or plain text
// (the other courts) and is reduced here to plain text the assistant can
// read, search and quote verbatim.

import { convert } from "html-to-text";
import { AppError } from "./appError";
import { guardedFetch } from "./mcp/client";
import { parseEliReference } from "./sejmEli";

export const SAOS_ORIGIN = "https://www.saos.org.pl";
export const SAOS_API_BASE = `${SAOS_ORIGIN}/api`;

export const SAOS_COURT_TYPES = [
  "COMMON",
  "SUPREME",
  "CONSTITUTIONAL_TRIBUNAL",
  "NATIONAL_APPEAL_CHAMBER",
  "ADMINISTRATIVE",
] as const;
export type SaosCourtType = (typeof SAOS_COURT_TYPES)[number];

export const SAOS_COMMON_COURT_TYPES = ["APPEAL", "REGIONAL", "DISTRICT"] as const;
export type SaosCommonCourtType = (typeof SAOS_COMMON_COURT_TYPES)[number];

export const SAOS_JUDGMENT_TYPES = [
  "SENTENCE",
  "DECISION",
  "RESOLUTION",
  "REGULATION",
  "REASONS",
] as const;
export type SaosJudgmentType = (typeof SAOS_JUDGMENT_TYPES)[number];

export const SAOS_SORTS = ["relevance", "date_desc", "date_asc", "most_cited"] as const;
export type SaosSort = (typeof SAOS_SORTS)[number];

const COURT_NAMES: Record<SaosCourtType, string> = {
  COMMON: "Sąd powszechny",
  SUPREME: "Sąd Najwyższy",
  CONSTITUTIONAL_TRIBUNAL: "Trybunał Konstytucyjny",
  NATIONAL_APPEAL_CHAMBER: "Krajowa Izba Odwoławcza",
  ADMINISTRATIVE: "Sąd administracyjny",
};

const JUDGMENT_TYPE_NAMES: Record<SaosJudgmentType, string> = {
  SENTENCE: "wyrok",
  DECISION: "postanowienie",
  RESOLUTION: "uchwała",
  REGULATION: "zarządzenie",
  REASONS: "uzasadnienie",
};

const REQUEST_TIMEOUT_MS = 30_000;
const MAX_JSON_BYTES = 15 * 1024 * 1024;
export const MAX_JUDGMENT_TEXT_CHARS = 1_000_000;
export const MAX_SAOS_SEARCH_LIMIT = 20;
const MAX_REFERENCES = 40;
const JUDGMENT_CACHE_TTL_MS = 30 * 60 * 1000;
const JUDGMENT_CACHE_ENTRIES = 24;
const MAX_JUDGMENT_ID = 1e12;

export class SaosError extends AppError {
  readonly status: number | undefined;
  constructor(
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super("saos.request_failed", message, { cause: options.cause });
    this.status = options.status;
  }
}

/** A SAOS judgment id: a positive integer, given as a number or digits. */
export function parseSaosJudgmentId(value: unknown): number | null {
  const text =
    typeof value === "number"
      ? String(value)
      : typeof value === "string"
        ? value.trim()
        : "";
  if (!/^[1-9]\d{0,11}$/.test(text)) return null;
  const id = Number(text);
  return id < MAX_JUDGMENT_ID ? id : null;
}

/** The judgment's page on the SAOS website. */
export function saosJudgmentUrl(id: number): string {
  return `${SAOS_ORIGIN}/judgments/${id}`;
}

// ---------------------------------------------------------------------------
// Transport
// ---------------------------------------------------------------------------

async function readCapped(response: Response, maxBytes: number): Promise<ArrayBuffer> {
  const tooLarge = () =>
    new SaosError("The SAOS answer is too large to read here.");
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    throw tooLarge();
  }
  const reader = response.body?.getReader();
  if (!reader) return new ArrayBuffer(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge();
    }
    chunks.push(value);
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body.buffer;
}

/** GETs JSON from the API. Null for a 404. */
async function getJson(path: string, signal?: AbortSignal): Promise<unknown | null> {
  const timeout = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
  let response: Response;
  try {
    response = await guardedFetch(
      `${SAOS_API_BASE}${path}`,
      {
        headers: { accept: "application/json" },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      },
      { label: "SAOS API URL" },
    );
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new SaosError("The SAOS API could not be reached. Try again later.", { cause });
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SaosError(
      response.status === 429
        ? "The SAOS API is rate limiting requests. Wait before trying again."
        : response.status === 400
          ? "The SAOS API rejected the search parameters."
          : `The SAOS API answered with status ${response.status}. Try again later.`,
      { status: response.status },
    );
  }
  const body = await readCapped(response, MAX_JSON_BYTES);
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch (cause) {
    throw new SaosError("The SAOS API answered with something other than JSON.", { cause });
  }
}

// ---------------------------------------------------------------------------
// Shapes
// ---------------------------------------------------------------------------

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function str(value: unknown, max = 2_000): string | null {
  return typeof value === "string" && value.trim() && value.length <= max
    ? value.trim()
    : null;
}

function strings(value: unknown, max: number): string[] {
  return list(value)
    .map((item) => str(item, 500))
    .filter((item): item is string => !!item)
    .slice(0, max);
}

function courtType(value: unknown): SaosCourtType | null {
  return (SAOS_COURT_TYPES as readonly unknown[]).includes(value)
    ? (value as SaosCourtType)
    : null;
}

function judgmentType(value: unknown): SaosJudgmentType | null {
  return (SAOS_JUDGMENT_TYPES as readonly unknown[]).includes(value)
    ? (value as SaosJudgmentType)
    : null;
}

export type SaosJudge = { name: string; roles: string[] };

/** What a search result or a judgment's details say about it. */
export type SaosJudgmentSummary = {
  id: number;
  case_numbers: string[];
  court_type: SaosCourtType | null;
  /** The court's name: "Sąd Apelacyjny w Łodzi", "Sąd Najwyższy", … */
  court: string;
  /** Division or chamber: "I Wydział Cywilny", "Izba Cywilna", … */
  division: string | null;
  judgment_type: SaosJudgmentType | null;
  /** The judgment's form in Polish: "wyrok", "postanowienie SN", … */
  form: string | null;
  judgment_date: string | null;
  judges: SaosJudge[];
  keywords: string[];
  url: string;
};

export type SaosReferencedRegulation = {
  text: string;
  journal_year?: number;
  journal_no?: number;
  journal_entry?: number;
};

export type SaosJudgment = SaosJudgmentSummary & {
  legal_bases: string[];
  referenced_regulations: SaosReferencedRegulation[];
  referenced_court_cases: { case_number: string; judgment_ids: number[] }[];
  lower_court_judgments: string[];
  decision: string | null;
  summary: string | null;
  means_of_appeal: string | null;
  judgment_result: string | null;
  dissenting_opinions: { authors: string[]; text: string }[];
  source: {
    code: string | null;
    /** The judgment at its original publisher, where SAOS names one. */
    url: string | null;
    publication_date: string | null;
  };
  /** The judgment's full text, as plain text. */
  text: string;
  text_format: "html" | "text";
};

function courtAndDivision(
  type: SaosCourtType | null,
  item: UnknownRecord,
): { court: string; division: string | null } {
  const division = record(item.division);
  const court = str(record(division?.court)?.name, 300);
  const chambers = [
    ...list(item.chambers),
    ...list(division?.chambers),
    ...(division?.chamber ? [division.chamber] : []),
  ]
    .map((chamber) => str(record(chamber)?.name, 300))
    .filter((name): name is string => !!name);
  const uniqueChambers = [...new Set(chambers)];
  const divisionName = str(division?.name, 300);
  const parts = type === "SUPREME" ? [...uniqueChambers, divisionName] : [divisionName];
  return {
    court: court ?? (type ? COURT_NAMES[type] : "Sąd"),
    division: parts.filter(Boolean).join(", ") || null,
  };
}

/**
 * A judgment date, or null when it is malformed or later than next year:
 * SAOS has typing errors such as "3013-12-04", which would otherwise top
 * every newest-first list and be cited as the judgment's date.
 */
function plausibleDate(value: string | null): string | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const year = Number(value.slice(0, 4));
  return year >= 1918 && year <= new Date().getUTCFullYear() + 1 ? value : null;
}

function summaryFrom(value: unknown): SaosJudgmentSummary | null {
  const item = record(value);
  const id = parseSaosJudgmentId(item?.id);
  if (!item || id === null) return null;
  const type = courtType(item.courtType);
  const kind = judgmentType(item.judgmentType);
  const form = str(record(item.judgmentForm)?.name, 200) ?? str(item.judgmentForm, 200);
  const date = str(item.judgmentDate, 20);
  return {
    id,
    case_numbers: list(item.courtCases)
      .map((entry) => str(record(entry)?.caseNumber, 200))
      .filter((caseNumber): caseNumber is string => !!caseNumber),
    court_type: type,
    ...courtAndDivision(type, item),
    judgment_type: kind,
    form: form ?? (kind ? JUDGMENT_TYPE_NAMES[kind] : null),
    judgment_date: plausibleDate(date),
    judges: list(item.judges)
      .map((judge) => {
        const entry = record(judge);
        const name = str(entry?.name, 300);
        return name ? { name, roles: strings(entry?.specialRoles, 5) } : null;
      })
      .filter((judge): judge is SaosJudge => !!judge)
      .slice(0, 15),
    keywords: strings(item.keywords, 30),
    url: saosJudgmentUrl(id),
  };
}

// ---------------------------------------------------------------------------
// Text
// ---------------------------------------------------------------------------

const HTML_TAG_RE = /<\/?(?:p|div|br|h[1-6]|strong|b|i|em|span|table|tr|td|ul|ol|li|sup|sub)\b[^>]*>/i;

/**
 * A judgment's text as plain text: HTML (common courts) becomes text with
 * paragraph breaks; plain text (other courts) keeps its lines, without runs
 * of blank lines or trailing spaces.
 */
export function saosTextToPlain(content: string): { text: string; format: "html" | "text" } {
  if (HTML_TAG_RE.test(content)) {
    const text = convert(content, {
      wordwrap: false,
      preserveNewlines: false,
      selectors: [
        { selector: "a", options: { ignoreHref: true } },
        { selector: "img", format: "skip" },
        { selector: "h1", options: { uppercase: false } },
        { selector: "h2", options: { uppercase: false } },
        { selector: "h3", options: { uppercase: false } },
        { selector: "h4", options: { uppercase: false } },
        { selector: "h5", options: { uppercase: false } },
        { selector: "h6", options: { uppercase: false } },
        { selector: "table", format: "dataTable" },
      ],
    });
    return { text: tidy(text), format: "html" };
  }
  return { text: tidy(content), format: "text" };
}

function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/ /g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** A search hit's excerpt as plain text: highlighting and markup dropped. */
export function saosExcerpt(value: unknown, max = 600): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  const text = convert(value, { wordwrap: false })
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return null;
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

export type SaosSearchParams = {
  /** Words anywhere in the judgment (SAOS "all"). */
  query?: string;
  caseNumber?: string;
  courtType?: SaosCourtType;
  commonCourtType?: SaosCommonCourtType;
  courtName?: string;
  /** Supreme Court chamber, e.g. "Izba Cywilna". */
  chamberName?: string;
  judgeName?: string;
  keywords?: string[];
  legalBase?: string;
  referencedRegulation?: string;
  /** Dziennik Ustaw entry "year/position", or a citation that parses to one. */
  lawJournalEntry?: string;
  judgmentTypes?: SaosJudgmentType[];
  dateFrom?: string;
  dateTo?: string;
  sort?: SaosSort;
  limit?: number;
  page?: number;
};

export type SaosSearchHit = SaosJudgmentSummary & { excerpt: string | null };

export type SaosSearchResult = {
  total: number;
  page: number;
  page_size: number;
  results: SaosSearchHit[];
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** "1964/93" for "1964/93", "DU/1964/93" or "Dz. U. z 1964 r. Nr 16, poz. 93". */
export function lawJournalEntryCode(value: string): string | null {
  const trimmed = value.trim();
  const plain = /^(\d{4})\s*\/\s*(\d{1,5})$/.exec(trimmed);
  if (plain) return `${Number(plain[1])}/${Number(plain[2])}`;
  const ref = parseEliReference(trimmed);
  return ref && ref.publisher === "DU" ? `${ref.year}/${ref.position}` : null;
}

export async function searchSaosJudgments(
  params: SaosSearchParams,
  signal?: AbortSignal,
): Promise<SaosSearchResult> {
  const query = new URLSearchParams();
  const pageSize = Math.min(Math.max(Math.trunc(params.limit ?? 10), 1), MAX_SAOS_SEARCH_LIMIT);
  const page = Math.max(Math.trunc(params.page ?? 0), 0);
  query.set("pageSize", String(pageSize));
  query.set("pageNumber", String(page));
  const text = (key: string, value: string | undefined, max = 500) => {
    const trimmed = value?.trim();
    if (trimmed) query.set(key, trimmed.slice(0, max));
  };
  text("all", params.query, 1_000);
  text("caseNumber", params.caseNumber, 200);
  text("judgeName", params.judgeName, 200);
  text("legalBase", params.legalBase);
  text("referencedRegulation", params.referencedRegulation);
  text("ccCourtName", params.courtName, 300);
  text("scChamberName", params.chamberName, 300);
  if (params.courtType) query.set("courtType", params.courtType);
  if (params.commonCourtType) query.set("ccCourtType", params.commonCourtType);
  if (params.lawJournalEntry) {
    const code = lawJournalEntryCode(params.lawJournalEntry);
    if (!code) {
      throw new SaosError(
        'law_journal_entry must be a Dziennik Ustaw entry such as "1964/93" or "Dz. U. z 1964 r. Nr 16, poz. 93".',
        { status: 400 },
      );
    }
    query.set("lawJournalEntryCode", code);
  }
  for (const keyword of params.keywords ?? []) {
    const trimmed = keyword.trim();
    if (trimmed) query.append("keywords", trimmed.slice(0, 200));
  }
  for (const type of params.judgmentTypes ?? []) query.append("judgmentTypes", type);
  for (const [key, value] of [
    ["judgmentDateFrom", params.dateFrom],
    ["judgmentDateTo", params.dateTo],
  ] as const) {
    if (!value) continue;
    if (!DATE_RE.test(value)) {
      throw new SaosError("Dates must be written as YYYY-MM-DD.", { status: 400 });
    }
    query.set(key, value);
  }
  const sort = params.sort ?? "relevance";
  if (sort !== "relevance") {
    query.set(
      "sortingField",
      sort === "most_cited" ? "REFERENCING_JUDGMENTS_COUNT" : "JUDGMENT_DATE",
    );
    query.set("sortingDirection", sort === "date_asc" ? "ASC" : "DESC");
  }
  const body = record(await getJson(`/search/judgments?${query.toString()}`, signal));
  if (!body) throw new SaosError("The SAOS API answered without search results.");
  const results = list(body.items)
    .map((item): SaosSearchHit | null => {
      const summary = summaryFrom(item);
      return summary
        ? { ...summary, excerpt: saosExcerpt(record(item)?.textContent) }
        : null;
    })
    .filter((hit): hit is SaosSearchHit => !!hit);
  const total = Number(record(body.info)?.totalResults);
  return {
    total: Number.isFinite(total) && total >= 0 ? total : results.length,
    page,
    page_size: pageSize,
    results,
  };
}

// ---------------------------------------------------------------------------
// One judgment
// ---------------------------------------------------------------------------

const judgmentCache = new Map<number, { expires: number; value: SaosJudgment }>();

function cachedJudgment(id: number): SaosJudgment | null {
  const entry = judgmentCache.get(id);
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    judgmentCache.delete(id);
    return null;
  }
  // Most recently used last.
  judgmentCache.delete(id);
  judgmentCache.set(id, entry);
  return entry.value;
}

function cacheJudgment(value: SaosJudgment): void {
  judgmentCache.set(value.id, { expires: Date.now() + JUDGMENT_CACHE_TTL_MS, value });
  while (judgmentCache.size > JUDGMENT_CACHE_ENTRIES) {
    judgmentCache.delete(judgmentCache.keys().next().value!);
  }
}

/** Test hook: forget every cached judgment. */
export function clearSaosJudgmentCache(): void {
  judgmentCache.clear();
}

function httpUrl(value: unknown): string | null {
  const text = str(value, 2_000);
  if (!text) return null;
  try {
    const url = new URL(text);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

function optionalText(value: unknown, max = 20_000): string | null {
  const text = str(value, max);
  return text ? saosTextToPlain(text).text || null : null;
}

/** One judgment with its full text. Null when SAOS has no such judgment. */
export async function getSaosJudgment(
  id: number,
  signal?: AbortSignal,
): Promise<SaosJudgment | null> {
  const cached = cachedJudgment(id);
  if (cached) return cached;
  const body = record(await getJson(`/judgments/${id}`, signal));
  if (!body) return null;
  const data = record(body.data);
  const summary = summaryFrom(data);
  if (!data || !summary) throw new SaosError("The SAOS API answered without the judgment.");
  const content = typeof data.textContent === "string" ? data.textContent : "";
  const { text, format } = saosTextToPlain(content);
  if (text.length > MAX_JUDGMENT_TEXT_CHARS) {
    throw new SaosError("The judgment's text is too long to read here; open it on saos.org.pl instead.");
  }
  const source = record(data.source);
  const judgment: SaosJudgment = {
    ...summary,
    legal_bases: strings(data.legalBases, MAX_REFERENCES),
    referenced_regulations: list(data.referencedRegulations)
      .map((entry): SaosReferencedRegulation | null => {
        const item = record(entry);
        const text = str(item?.text, 2_000) ?? str(item?.journalTitle, 1_000);
        if (!item || !text) return null;
        return {
          text,
          journal_year: integer(item.journalYear),
          journal_no: integer(item.journalNo),
          journal_entry: integer(item.journalEntry),
        };
      })
      .filter((entry): entry is SaosReferencedRegulation => !!entry)
      .slice(0, MAX_REFERENCES),
    referenced_court_cases: list(data.referencedCourtCases)
      .map((entry) => {
        const item = record(entry);
        const caseNumber = str(item?.caseNumber, 200);
        if (!caseNumber) return null;
        return {
          case_number: caseNumber,
          judgment_ids: list(item?.judgmentIds)
            .map(parseSaosJudgmentId)
            .filter((value): value is number => value !== null)
            .slice(0, 10),
        };
      })
      .filter((entry): entry is { case_number: string; judgment_ids: number[] } => !!entry)
      .slice(0, MAX_REFERENCES),
    lower_court_judgments: strings(data.lowerCourtJudgments, 10),
    decision: optionalText(data.decision),
    summary: optionalText(data.summary),
    means_of_appeal: str(record(data.meansOfAppeal)?.name, 300) ?? str(data.meansOfAppeal, 300),
    judgment_result: str(record(data.judgmentResult)?.name, 300) ?? str(data.judgmentResult, 300),
    dissenting_opinions: list(data.dissentingOpinions)
      .map((entry) => {
        const item = record(entry);
        const opinion = optionalText(item?.textContent, 200_000);
        return opinion ? { authors: strings(item?.authors, 10), text: opinion } : null;
      })
      .filter((entry): entry is { authors: string[]; text: string } => !!entry)
      .slice(0, 10),
    source: {
      code: str(source?.code, 100),
      // For the Supreme Court SAOS names only the front page of the Court's
      // database, which does not lead to this judgment.
      url: source?.code === "SUPREME_COURT" ? null : httpUrl(source?.judgmentUrl),
      publication_date: str(source?.publicationDate, 20),
    },
    text,
    text_format: format,
  };
  cacheJudgment(judgment);
  return judgment;
}

/** Court, form, case number and date, e.g. "Sąd Najwyższy, postanowienie SN z 2010-03-25, I CSK 462/09". */
export function saosCitation(judgment: SaosJudgmentSummary): string {
  const parts = [
    judgment.court,
    [judgment.form, judgment.judgment_date ? `z ${judgment.judgment_date}` : null]
      .filter(Boolean)
      .join(" "),
    judgment.case_numbers.join(", "),
  ].filter(Boolean);
  return parts.join(", ");
}
