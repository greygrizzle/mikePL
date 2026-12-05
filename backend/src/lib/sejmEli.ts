// Client for the Sejm's public ELI API (https://api.sejm.gov.pl/eli), which
// publishes the Journal of Laws (Dziennik Ustaw, "DU") and the Official
// Gazette (Monitor Polski, "MP") of the Republic of Poland.
//
// The API needs no key. Every request goes to the one fixed origin below
// through guardedFetch, which re-checks each connection's address and each
// redirect hop. Act text comes as HTML (older acts, mostly original wording)
// or PDF (every act; consolidated texts are PDF only) and is reduced here to
// plain text the assistant can read, search and quote verbatim.

import { convert } from "html-to-text";
import { AppError } from "./appError";
import { guardedFetch } from "./mcp/client";
import { extractPdfTextForModel } from "./pdfText";

export const SEJM_ELI_API_BASE = "https://api.sejm.gov.pl/eli";
const ISAP_DETAILS_BASE = "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp";

export const ELI_PUBLISHERS = ["DU", "MP"] as const;
export type EliPublisher = (typeof ELI_PUBLISHERS)[number];

/** An act's address in a journal: publisher, year and position. */
export type EliReference = {
  publisher: EliPublisher;
  year: number;
  position: number;
};

const REQUEST_TIMEOUT_MS = 20_000;
const TEXT_TIMEOUT_MS = 60_000;
const MAX_JSON_BYTES = 5 * 1024 * 1024;
const MAX_HTML_BYTES = 30 * 1024 * 1024;
const MAX_PDF_BYTES = 60 * 1024 * 1024;
/** Longer texts (budget acts, tariff annexes) are not taken in as a source. */
export const MAX_ACT_TEXT_CHARS = 2_000_000;
const MAX_SEARCH_LIMIT = 50;
const MAX_REFERENCES_PER_KIND = 25;
const TEXT_CACHE_TTL_MS = 30 * 60 * 1000;
const TEXT_CACHE_ENTRIES = 12;

/**
 * A failure the assistant may be told about as it is: the message names
 * what went wrong in terms the model can act on and carries no upstream
 * content.
 */
export class SejmEliError extends AppError {
  readonly status: number | undefined;
  constructor(
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super("sejm_eli.request_failed", message, { cause: options.cause });
    this.status = options.status;
  }
}

// ---------------------------------------------------------------------------
// Act identifiers
// ---------------------------------------------------------------------------

/** "DU/2024/1061", the ELI path segment the API and citations use. */
export function eliPath(ref: EliReference): string {
  return `${ref.publisher}/${ref.year}/${ref.position}`;
}

function validReference(
  publisher: string,
  year: number,
  position: number,
): EliReference | null {
  const upper = publisher.toUpperCase();
  if (!(ELI_PUBLISHERS as readonly string[]).includes(upper)) return null;
  if (!Number.isInteger(year) || year < 1918 || year > 2200) return null;
  if (!Number.isInteger(position) || position < 1 || position > 999_999)
    return null;
  return { publisher: upper as EliPublisher, year, position };
}

/**
 * Reads an act reference in the forms lawyers and the API write it:
 * "DU/2024/1061", "Dz.U. 2024 poz. 1061", "Dz. U. z 2024 r. poz. 1061",
 * "M.P. 2023 poz. 15". The volume ("nr 16") of a pre-2012 citation is not
 * part of the ELI and is skipped. Null when it is none of these.
 */
export function parseEliReference(value: unknown): EliReference | null {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  if (!text || text.length > 80) return null;
  const path = /^(?:eli\/)?(DU|MP)\/(\d{4})\/(\d{1,6})$/i.exec(text);
  if (path) return validReference(path[1], Number(path[2]), Number(path[3]));
  const cited =
    /^(Dz\. ?U\.|M\. ?P\.)\s*(?:z\s*)?(\d{4})(?:\s*r\.)?(?:\s*Nr\s*\d+)?\s*,?\s*poz\.\s*(\d{1,6})$/i.exec(
      text,
    );
  if (!cited) return null;
  const publisher = /^Dz/i.test(cited[1]) ? "DU" : "MP";
  return validReference(publisher, Number(cited[2]), Number(cited[3]));
}

// ---------------------------------------------------------------------------
// HTTP
// ---------------------------------------------------------------------------

async function readCapped(response: Response, maxBytes: number): Promise<ArrayBuffer> {
  const tooLarge = () =>
    new SejmEliError("The act's text is too large to read here; use the official PDF instead.");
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

async function request(
  path: string,
  options: { accept: string; timeoutMs: number; maxBytes: number; signal?: AbortSignal },
): Promise<{ status: number; body: ArrayBuffer }> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  let response: Response;
  try {
    response = await guardedFetch(
      `${SEJM_ELI_API_BASE}${path}`,
      {
        headers: { accept: options.accept },
        signal: options.signal ? AbortSignal.any([options.signal, timeout]) : timeout,
      },
      { label: "Sejm ELI API URL" },
    );
  } catch (cause) {
    if (options.signal?.aborted) throw cause;
    throw new SejmEliError("The Sejm ELI API could not be reached. Try again later.", { cause });
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined);
    return { status: 404, body: new ArrayBuffer(0) };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new SejmEliError(
      response.status === 429
        ? "The Sejm ELI API is rate limiting requests. Wait before trying again."
        : `The Sejm ELI API answered with status ${response.status}. Try again later.`,
      { status: response.status },
    );
  }
  return { status: response.status, body: await readCapped(response, options.maxBytes) };
}

async function getJson(path: string, signal?: AbortSignal): Promise<unknown | null> {
  const { status, body } = await request(path, {
    accept: "application/json",
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxBytes: MAX_JSON_BYTES,
    signal,
  });
  if (status === 404) return null;
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch (cause) {
    throw new SejmEliError("The Sejm ELI API returned an unreadable answer.", { cause });
  }
}

// ---------------------------------------------------------------------------
// Act metadata
// ---------------------------------------------------------------------------

type UnknownRecord = Record<string, unknown>;

function record(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as UnknownRecord)
    : null;
}

function str(value: unknown, max = 2_000): string | null {
  return typeof value === "string" && value.trim() && value.length <= max
    ? value.trim()
    : null;
}

function strings(value: unknown, max: number): string[] {
  return Array.isArray(value)
    ? value.map((item) => str(item, 300)).filter((item): item is string => !!item).slice(0, max)
    : [];
}

/** What a search result or an act's details say about it. */
export type EliActSummary = {
  eli: string;
  /** "Dz.U. 2024 poz. 1061" */
  citation: string;
  title: string;
  type: string | null;
  /** The ISAP status, e.g. "obowiązujący", "uchylony", "akt posiada tekst jednolity". */
  status: string | null;
  /** IN_FORCE, NOT_IN_FORCE, or null when the API does not say. */
  in_force: string | null;
  announcement_date: string | null;
  promulgation_date: string | null;
  entry_into_force: string | null;
  valid_from: string | null;
  repeal_date: string | null;
  /** For a consolidated text: the date its wording is the law as of. */
  legal_status_date: string | null;
  has_html_text: boolean;
  has_pdf_text: boolean;
  isap_url: string | null;
};

export type EliRelatedAct = { eli: string; date?: string; article?: string };

export type EliActDetails = EliActSummary & {
  keywords: string[];
  released_by: string[];
  /** Related acts by the API's relation name ("Akty zmieniające", "Inf. o tekście jednolitym", ...). */
  references: Record<string, { total: number; acts: EliRelatedAct[] }>;
};

function summaryFrom(value: unknown): EliActSummary | null {
  const act = record(value);
  if (!act) return null;
  const publisher = str(act.publisher);
  const year = typeof act.year === "number" ? act.year : NaN;
  const position = typeof act.pos === "number" ? act.pos : NaN;
  const ref = publisher ? validReference(publisher, year, position) : null;
  const title = str(act.title, 4_000);
  if (!ref || !title) return null;
  const address = str(act.address, 40);
  return {
    eli: eliPath(ref),
    citation: str(act.displayAddress, 100) ?? `${ref.publisher === "DU" ? "Dz.U." : "M.P."} ${ref.year} poz. ${ref.position}`,
    title,
    type: str(act.type, 200),
    status: str(act.status, 200),
    in_force: str(act.inForce, 40),
    announcement_date: str(act.announcementDate, 40),
    promulgation_date: str(act.promulgation, 40),
    entry_into_force: str(act.entryIntoForce, 40),
    valid_from: str(act.validFrom, 40),
    repeal_date: str(act.repealDate, 40) ?? str(act.expirationDate, 40),
    legal_status_date: str(act.legalStatusDate, 40),
    has_html_text: act.textHTML === true,
    has_pdf_text: act.textPDF === true,
    isap_url:
      address && /^[A-Z0-9]+$/.test(address)
        ? `${ISAP_DETAILS_BASE}?id=${address}`
        : null,
  };
}

function relatedActs(value: unknown): EliActDetails["references"] {
  const references: EliActDetails["references"] = {};
  for (const [kind, list] of Object.entries(record(value) ?? {})) {
    if (!Array.isArray(list) || kind.length > 100) continue;
    const acts = list
      .map((item): EliRelatedAct | null => {
        const entry = record(item);
        const ref = parseEliReference(entry?.id);
        if (!ref) return null;
        const date = str(entry?.date, 40);
        const article = str(entry?.art, 300);
        return {
          eli: eliPath(ref),
          ...(date ? { date } : {}),
          ...(article ? { article } : {}),
        };
      })
      .filter((item): item is EliRelatedAct => !!item);
    if (!acts.length) continue;
    // Newest first, so the cap keeps the relations that matter now.
    acts.sort((a, b) => compareEli(b.eli, a.eli));
    references[kind] = { total: acts.length, acts: acts.slice(0, MAX_REFERENCES_PER_KIND) };
  }
  return references;
}

/** Orders ELI paths by publisher, year, then position. */
export function compareEli(a: string, b: string): number {
  const left = parseEliReference(a);
  const right = parseEliReference(b);
  if (!left || !right) return a.localeCompare(b);
  return (
    left.publisher.localeCompare(right.publisher) ||
    left.year - right.year ||
    left.position - right.position
  );
}

/** The act's details, or null when the journal has no such position. */
export async function getEliAct(
  ref: EliReference,
  signal?: AbortSignal,
): Promise<EliActDetails | null> {
  const data = await getJson(`/acts/${eliPath(ref)}`, signal);
  if (data === null) return null;
  const summary = summaryFrom(data);
  if (!summary) {
    throw new SejmEliError("The Sejm ELI API returned an act without a usable title or address.");
  }
  const act = record(data)!;
  return {
    ...summary,
    keywords: strings(act.keywords, 30),
    released_by: strings(act.releasedBy, 10),
    references: relatedActs(act.references),
  };
}

export type EliSearchParams = {
  title?: string;
  keywords?: string[];
  publisher?: EliPublisher;
  year?: number;
  type?: string;
  inForce?: boolean;
  /** Announcement date range, yyyy-MM-dd. */
  dateFrom?: string;
  dateTo?: string;
  limit?: number;
  offset?: number;
};

export type EliSearchResult = {
  total: number;
  offset: number;
  acts: EliActSummary[];
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Acts matching the criteria, newest change first. */
export async function searchEliActs(
  params: EliSearchParams,
  signal?: AbortSignal,
): Promise<EliSearchResult> {
  const query = new URLSearchParams();
  query.set("publisher", params.publisher ?? "DU");
  const title = params.title?.trim();
  if (title) query.set("title", title.slice(0, 300));
  const keywords = (params.keywords ?? [])
    .map((keyword) => keyword.trim().replace(/,/g, " "))
    .filter(Boolean)
    .slice(0, 10);
  if (keywords.length) query.set("keyword", keywords.join(","));
  if (params.year !== undefined) query.set("year", String(params.year));
  const type = params.type?.trim();
  if (type) query.set("type", type.slice(0, 100));
  if (params.inForce) query.set("inForce", "1");
  if (params.dateFrom && DATE_RE.test(params.dateFrom)) query.set("dateFrom", params.dateFrom);
  if (params.dateTo && DATE_RE.test(params.dateTo)) query.set("dateTo", params.dateTo);
  const limit = Math.min(Math.max(Math.floor(params.limit ?? 20), 1), MAX_SEARCH_LIMIT);
  const offset = Math.max(Math.floor(params.offset ?? 0), 0);
  query.set("limit", String(limit));
  if (offset) query.set("offset", String(offset));
  query.set("sortBy", "change");
  query.set("sortDir", "desc");

  const data = record(await getJson(`/acts/search?${query.toString()}`, signal));
  if (!data || !Array.isArray(data.items)) {
    throw new SejmEliError("The Sejm ELI API returned an unreadable search answer.");
  }
  const acts = data.items
    .map(summaryFrom)
    .filter((act): act is EliActSummary => !!act);
  return {
    total: typeof data.totalCount === "number" ? data.totalCount : acts.length,
    offset,
    acts,
  };
}

// ---------------------------------------------------------------------------
// Act text
// ---------------------------------------------------------------------------

export type EliActText = {
  text: string;
  format: "html" | "pdf";
};

const SUPERSCRIPT: Record<string, string> = {
  "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴",
  "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
};

/**
 * Plain text of an act's ISAP HTML. Each unit's label ("Art. 5.", "§ 2.",
 * "1)") is put on the line of the text it numbers, as in the printed
 * journal, so a quoted provision reads the way it is cited. Superscript unit
 * numbers ("Art. 449¹") keep their superscript, so they are not read as a
 * different number.
 */
export async function eliHtmlToText(html: string): Promise<string> {
  // linkedom is an ES module; this backend is CommonJS.
  const { parseHTML } = await import("linkedom");
  const { document } = parseHTML(html);
  for (const element of document.querySelectorAll("#toc, .hidden, script, style, img")) {
    element.remove();
  }
  for (const sup of document.querySelectorAll("sup")) {
    const value = (sup.textContent ?? "").trim();
    sup.replaceWith(
      document.createTextNode(
        /^\d+$/.test(value)
          ? [...value].map((digit) => SUPERSCRIPT[digit]).join("")
          : value ? `^${value}` : "",
      ),
    );
  }
  // Numbered units (articles, paragraphs, points, letters) carry their label
  // in an h3; units with a title (books, chapters) keep it as a heading.
  // Innermost first, so "Art. 1." ends up before "§ 1." on the same line.
  const units = [...document.querySelectorAll(".unit:not(.with-title)")].reverse();
  for (const unit of units) {
    const heading = [...unit.children].find((child) => child.tagName === "H3");
    if (!heading) continue;
    const label = (heading.textContent ?? "").replace(/\s+/g, " ").trim();
    const body = unit.querySelector('[data-template="xText"]');
    if (!label || !body) continue;
    heading.remove();
    body.insertBefore(document.createTextNode(`${label} `), body.firstChild);
  }
  // The heading's parts are adjacent spans with no space between them.
  for (const span of document.querySelectorAll("h1 span")) {
    span.appendChild(document.createTextNode(" "));
  }
  const text = convert(document.toString(), {
    wordwrap: false,
    selectors: [
      { selector: "a", options: { ignoreHref: true } },
      { selector: "h1", options: { uppercase: false } },
      { selector: "h2", options: { uppercase: false } },
      { selector: "h3", options: { uppercase: false } },
      { selector: "h4", options: { uppercase: false } },
      { selector: "table", format: "dataTable" },
    ],
  });
  return text
    .replace(/ /g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const textCache = new Map<string, { expires: number; value: EliActText }>();

function cachedText(key: string): EliActText | null {
  const entry = textCache.get(key);
  if (!entry) return null;
  if (entry.expires < Date.now()) {
    textCache.delete(key);
    return null;
  }
  // Most recently used last.
  textCache.delete(key);
  textCache.set(key, entry);
  return entry.value;
}

function cacheText(key: string, value: EliActText): void {
  textCache.set(key, { expires: Date.now() + TEXT_CACHE_TTL_MS, value });
  while (textCache.size > TEXT_CACHE_ENTRIES) {
    textCache.delete(textCache.keys().next().value!);
  }
}

/** Test hook: forget every cached act text. */
export function clearEliTextCache(): void {
  textCache.clear();
}

/**
 * The act's full text. HTML is preferred where ISAP has it, because its
 * structure survives; otherwise the PDF's text layer is read. Null when the
 * act has no published text at all.
 */
export async function getEliActText(
  ref: EliReference,
  available: { html: boolean; pdf: boolean },
  signal?: AbortSignal,
): Promise<EliActText | null> {
  const key = eliPath(ref);
  const cached = cachedText(key);
  if (cached) return cached;
  let result: EliActText | null = null;
  if (available.html) {
    const { status, body } = await request(`/acts/${key}/text.html`, {
      accept: "text/html",
      timeoutMs: TEXT_TIMEOUT_MS,
      maxBytes: MAX_HTML_BYTES,
      signal,
    });
    const html = status === 404 ? "" : new TextDecoder().decode(body);
    const text = html.trim() ? await eliHtmlToText(html) : "";
    if (text) result = { text, format: "html" };
  }
  if (!result && available.pdf) {
    const { status, body } = await request(`/acts/${key}/text.pdf`, {
      accept: "application/pdf",
      timeoutMs: TEXT_TIMEOUT_MS,
      maxBytes: MAX_PDF_BYTES,
      signal,
    });
    if (status !== 404 && body.byteLength) {
      const text = (await extractPdfTextForModel(body)).trim();
      if (text) result = { text, format: "pdf" };
    }
  }
  if (!result) return null;
  if (result.text.length > MAX_ACT_TEXT_CHARS) {
    throw new SejmEliError(
      "The act's text is too long to read here; use the official PDF instead.",
    );
  }
  cacheText(key, result);
  return result;
}

/** The official PDF of an act, for a download link. */
export function eliPdfUrl(ref: EliReference): string {
  return `${SEJM_ELI_API_BASE}/acts/${eliPath(ref)}/text.pdf`;
}
