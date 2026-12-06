// Polish statutes and regulations from the Sejm's ELI API (api.sejm.gov.pl),
// the official source behind ISAP: Dziennik Ustaw (DU) and Monitor Polski (MP).

import { extractPdfText } from "../pdfText";
import { getBytes, getJson, type PolishLawRequest } from "./http";
import { findArticle, findPassages, htmlToText } from "./text";

const ELI_API = "https://api.sejm.gov.pl/eli";

/** "DU/1964/93" */
export type EliId = string;

const ELI_ID = /^(DU|MP)\/(\d{4})\/(\d{1,5})$/;

/** Accepts "DU/1964/93", "Dz.U. 1964 poz. 93", "Dz. U. z 2026 r. poz. 795", "M.P. 2024 poz. 10". */
export function parseEliId(value: string): EliId | null {
  const trimmed = value.trim().toUpperCase();
  const direct = ELI_ID.exec(trimmed.replace(/^\/+|\/+$/g, ""));
  if (direct) return `${direct[1]}/${direct[2]}/${Number(direct[3])}`;
  const journal = /^(DZ\.?\s*U\.?|M\.?\s*P\.?)\s*(?:Z\s*)?(\d{4})\s*(?:R\.?)?\s*(?:NR\s*\d+\s*,?\s*)?POZ\.?\s*(\d{1,5})$/.exec(trimmed);
  if (!journal) return null;
  const publisher = journal[1].startsWith("D") ? "DU" : "MP";
  return `${publisher}/${journal[2]}/${Number(journal[3])}`;
}

/** The ISAP page a lawyer would open for the act. */
export function isapUrl(address: string): string {
  return `https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=${encodeURIComponent(address)}`;
}

type RawAct = {
  ELI?: string;
  address?: string;
  displayAddress?: string;
  title?: string;
  type?: string;
  status?: string;
  inForce?: string;
  promulgation?: string;
  entryIntoForce?: string;
  legalStatusDate?: string;
  changeDate?: string;
  textHTML?: boolean;
  textPDF?: boolean;
  texts?: Array<{ fileName?: string; type?: string }>;
  references?: Record<string, Array<{ id?: string; date?: string }>>;
};

export type ActSummary = {
  eli: EliId;
  citation: string;
  title: string;
  type: string | null;
  status: string | null;
  in_force: boolean;
  promulgated: string | null;
  url: string | null;
  /** For a consolidated-text announcement: the act it consolidates. */
  consolidates?: EliId;
  /** For a consolidated text: the date its legal state is given as of. */
  legal_status_date?: string;
};

function summarize(act: RawAct): ActSummary | null {
  if (!act.ELI || !act.title) return null;
  const consolidates = act.references?.["Tekst jednolity dla aktu"]?.[0]?.id;
  return {
    eli: act.ELI,
    citation: act.displayAddress ?? act.ELI,
    title: act.title,
    type: act.type ?? null,
    status: act.status ?? null,
    in_force: act.inForce === "IN_FORCE",
    promulgated: act.promulgation ?? null,
    url: act.address ? isapUrl(act.address) : null,
    ...(consolidates ? { consolidates } : {}),
    ...(consolidates && act.legalStatusDate ? { legal_status_date: act.legalStatusDate } : {}),
  };
}

export async function searchActs(
  params: {
    title: string;
    publisher?: "DU" | "MP";
    year?: number;
    type?: string;
    inForceOnly?: boolean;
    limit?: number;
  },
  request: PolishLawRequest = {},
): Promise<{ total: number; acts: ActSummary[] }> {
  const url = new URL(`${ELI_API}/acts/search`);
  url.searchParams.set("title", params.title);
  url.searchParams.set("publisher", params.publisher ?? "DU");
  if (params.year) url.searchParams.set("year", String(params.year));
  if (params.type) url.searchParams.set("type", params.type);
  if (params.inForceOnly) url.searchParams.set("inForce", "1");
  url.searchParams.set("limit", String(Math.min(Math.max(params.limit ?? 10, 1), 25)));
  url.searchParams.set("sortBy", "promulgation");
  url.searchParams.set("sortDir", "desc");
  const body = (await getJson("eli", url.toString(), request)) as {
    count?: number;
    items?: RawAct[];
  };
  const acts = (body.items ?? []).map(summarize).filter((act): act is ActSummary => act !== null);
  return { total: body.count ?? acts.length, acts };
}

async function actMetadata(eli: EliId, request: PolishLawRequest): Promise<RawAct> {
  return (await getJson("eli", `${ELI_API}/acts/${eli}`, request)) as RawAct;
}

function byJournalPosition(a: EliId, b: EliId): number {
  const [, ay, ap] = a.split("/").map(Number);
  const [, by, bp] = b.split("/").map(Number);
  return ay - by || ap - bp;
}

export type ActStatus = ActSummary & {
  /** The newest official consolidated text (tekst jednolity), when there is one. */
  consolidated_text: { eli: EliId; citation: string; legal_status_date: string | null } | null;
  /**
   * Amending acts that take effect after the consolidated text's legal state,
   * newest last: what the consolidated text does not yet include, and changes
   * not yet in force.
   */
  later_amendments: Array<{ eli: EliId; takes_effect: string | null }>;
};

/** What an act is, where its current official text is, and what has changed since. */
export async function actStatus(eli: EliId, request: PolishLawRequest = {}): Promise<ActStatus> {
  const act = await actMetadata(eli, request);
  const summary = summarize(act) ?? {
    eli,
    citation: eli,
    title: eli,
    type: null,
    status: null,
    in_force: false,
    promulgated: null,
    url: null,
  };
  const consolidatedIds = (act.references?.["Inf. o tekście jednolitym"] ?? [])
    .map((reference) => reference.id)
    .filter((id): id is EliId => !!id && ELI_ID.test(id))
    .sort(byJournalPosition);
  const newest = consolidatedIds.at(-1);
  let consolidated: ActStatus["consolidated_text"] = null;
  if (newest) {
    const meta = await actMetadata(newest, request);
    consolidated = {
      eli: newest,
      citation: meta.displayAddress ?? newest,
      legal_status_date: meta.legalStatusDate ?? null,
    };
  }
  const since = consolidated?.legal_status_date ?? "";
  const later_amendments = (act.references?.["Akty zmieniające"] ?? [])
    .filter((reference): reference is { id: string; date?: string } => !!reference.id)
    .filter((reference) => !since || (reference.date ?? "9999") > since)
    .sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""))
    .map((reference) => ({ eli: reference.id, takes_effect: reference.date ?? null }));
  return { ...summary, consolidated_text: consolidated, later_amendments };
}

export type ActTextSource =
  /** The Sejm Chancellery's unified text: current, but not an official publication. */
  | "unified"
  /** The act as published (for a consolidated-text announcement, that consolidated text). */
  | "published";

type CachedText = { text: string; source: ActTextSource; fetchedAt: number };

// Codes are large and a turn often reads several of their articles, so the
// extracted text of the last few acts is kept for an hour.
const TEXT_CACHE = new Map<EliId, CachedText>();
const TEXT_CACHE_ENTRIES = 8;
const TEXT_CACHE_MS = 60 * 60 * 1000;

export function clearActTextCache(): void {
  TEXT_CACHE.clear();
}

async function loadActText(
  eli: EliId,
  request: PolishLawRequest,
): Promise<CachedText> {
  const cached = TEXT_CACHE.get(eli);
  if (cached && Date.now() - cached.fetchedAt < TEXT_CACHE_MS) return cached;
  const act = await actMetadata(eli, request);
  const unified = act.texts?.find((text) => text.type === "U" && text.fileName?.endsWith(".pdf"));
  let entry: CachedText;
  if (unified?.fileName) {
    const bytes = await getBytes("eli", `${ELI_API}/acts/${eli}/text/U/${unified.fileName}`, request);
    entry = { text: await extractPdfText(bytes), source: "unified", fetchedAt: Date.now() };
  } else if (act.textPDF) {
    const bytes = await getBytes("eli", `${ELI_API}/acts/${eli}/text.pdf`, request);
    entry = { text: await extractPdfText(bytes), source: "published", fetchedAt: Date.now() };
  } else if (act.textHTML) {
    const bytes = await getBytes("eli", `${ELI_API}/acts/${eli}/text.html`, request);
    entry = {
      text: htmlToText(new TextDecoder().decode(bytes)),
      source: "published",
      fetchedAt: Date.now(),
    };
  } else {
    entry = { text: "", source: "published", fetchedAt: Date.now() };
  }
  TEXT_CACHE.delete(eli);
  TEXT_CACHE.set(eli, entry);
  while (TEXT_CACHE.size > TEXT_CACHE_ENTRIES) {
    const oldest = TEXT_CACHE.keys().next().value;
    if (oldest === undefined) break;
    TEXT_CACHE.delete(oldest);
  }
  return entry;
}

export type ActReading = {
  eli: EliId;
  text_source: ActTextSource;
  articles?: string[];
  passages?: Array<{ article: string | null; passage: string }>;
  /** Neither an article nor a search was asked for: the start of the text. */
  excerpt?: string;
};

export async function readAct(
  eli: EliId,
  query: { article?: string; find?: string },
  request: PolishLawRequest = {},
): Promise<ActReading> {
  const { text, source } = await loadActText(eli, request);
  const reading: ActReading = { eli, text_source: source };
  if (query.article) reading.articles = findArticle(text, query.article);
  if (query.find) reading.passages = findPassages(text, query.find);
  if (!query.article && !query.find) reading.excerpt = text.slice(0, 6_000);
  return reading;
}
