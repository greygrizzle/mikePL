import { getJson, PolishLawSourceError, type PolishLawRequest } from "./http";

// The National Court Register (KRS) through the Ministry of Justice's open
// API (api-krs.ms.gov.pl). It serves the current extract (odpis aktualny) and
// the full extract (odpis pełny) with every entry since registration. The
// API masks the names and PESEL numbers of natural persons, so what it
// returns about an entity's people is their function, never who they are.

const API = "https://api-krs.ms.gov.pl/api/krs";
/** The public search where a reader gets the official extract, people's names included. */
export const KRS_SEARCH_URL = "https://wyszukiwarka-krs.ms.gov.pl/";

/** P: entrepreneurs (companies, partnerships, cooperatives); S: associations, foundations and other organizations. */
export type KrsRegister = "P" | "S";

export type KrsEntry = {
  number: number;
  date: string | null;
  description: string | null;
  case_number: string | null;
  court: string | null;
};

export type KrsOrgan = {
  organ: string | null;
  representation_method?: string | null;
  members: { function: string | null; suspended?: true }[];
};

export type KrsSummary = {
  krs: string;
  register: KrsRegister;
  name: string | null;
  legal_form: string | null;
  nip: string | null;
  regon: string | null;
  registered_on: string | null;
  seat: string | null;
  address: string | null;
  website: string | null;
  e_delivery_address: string | null;
  share_capital: string | null;
  management: KrsOrgan[];
  procurators: { kind: string | null }[];
  supervisory_bodies: { organ: string | null; member_count: number }[];
  main_activity: string | null;
  latest_financial_statement: { filed: string | null; period: string | null } | null;
  /** Section 4: arrears, enforcement against the entity, dismissed bankruptcy petitions. */
  debts_and_enforcement: string[];
  /** Section 6: dissolution, liquidation, bankruptcy, restructuring, mergers and the like. */
  dissolution_and_insolvency: string[];
  persons_note: string;
  api_url: string;
  official_extract: string;
};

export type KrsExtract =
  | ({ found: true; state: "current"; state_as_of: string | null; last_entry: KrsEntry | null } & KrsSummary)
  | ({
      found: true;
      state: "as_of";
      as_of: string;
      after_entry: KrsEntry;
      recent_entries: KrsEntry[];
      next_entry: KrsEntry | null;
    } & KrsSummary)
  | { found: true; state: "not_yet_registered"; krs: string; register: KrsRegister; as_of: string; registered_on: string | null }
  | { found: false; krs: string; register: KrsRegister | null };

const PERSONS_NOTE =
  "The open KRS API masks the names and PESEL numbers of natural persons. Members are listed by function only; the official extract from the KRS search shows who they are.";

/** A KRS number from "0000019193", "19193" or "KRS 0000019193". */
export function parseKrsNumber(value: string): string | null {
  const digits = value.replace(/^\s*krs[\s:.]*/i, "").replace(/[\s-]/g, "");
  if (!/^\d{1,10}$/.test(digits) || /^0+$/.test(digits)) return null;
  return digits.padStart(10, "0");
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

function str(value: unknown): string | null {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number") return String(value);
  return null;
}

/** "11.06.2001" -> "2001-06-11"; anything else is kept as given. */
export function krsDate(value: unknown): string | null {
  const text = str(value);
  const match = text?.match(/^(\d{2})\.(\d{2})\.(\d{4})$/);
  return match ? `${match[3]}-${match[2]}-${match[1]}` : text;
}

const VERSION_KEYS = new Set(["nrWpisuWprow", "nrWpisuWykr"]);

function isVersioned(value: unknown): value is Json {
  return isObject(value) && "nrWpisuWprow" in value;
}

function isEmpty(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (Array.isArray(value)) return value.length === 0;
  if (isObject(value)) return Object.keys(value).length === 0;
  return false;
}

/**
 * The state of a full extract's data after entry `entry`. In the full extract
 * every value is a list of versions, each naming the entry that introduced it
 * and, once replaced or removed, the entry that struck it out
 * ({"nazwa": [{"nazwa": "…", "nrWpisuWprow": "1", "nrWpisuWykr": "51"}, …]}).
 * This keeps the versions in force after `entry` and unwraps them to the
 * shape of the current extract ({"nazwa": "…"}), so one summary reads both.
 */
export function stateAfterEntry(data: unknown, entry: number): unknown {
  const inForce = (version: Json) => {
    const from = Number(version.nrWpisuWprow);
    const to = version.nrWpisuWykr === undefined ? Infinity : Number(version.nrWpisuWykr);
    return from <= entry && to > entry;
  };

  const visit = (node: unknown, key?: string): unknown => {
    if (Array.isArray(node)) {
      if (node.some(isVersioned)) {
        const kept = node.filter((item) => !isVersioned(item) || inForce(item)).map((item) => {
          if (!isObject(item)) return visit(item);
          const fields = Object.fromEntries(Object.entries(item).filter(([name]) => !VERSION_KEYS.has(name)));
          const names = Object.keys(fields);
          // {"nazwa": [{"nazwa": "X", …}]} holds the value itself under the same key.
          return names.length === 1 && names[0] === key ? visit(fields[key]) : visit(fields);
        });
        if (kept.length === 0) return undefined;
        return kept.length === 1 ? kept[0] : kept;
      }
      const items = node.map((item) => visit(item)).filter((item) => !isEmpty(item));
      return items;
    }
    if (isObject(node)) {
      const out: Json = {};
      for (const [name, value] of Object.entries(node)) {
        const next = visit(value, name);
        if (!isEmpty(next)) out[name] = next;
      }
      // Lists of activities and filed documents wrap each item as {"pozycja": …}.
      const names = Object.keys(out);
      return names.length === 1 && names[0] === "pozycja" ? out.pozycja : out;
    }
    return node;
  };
  return visit(data);
}

function at(node: unknown, ...path: string[]): unknown {
  let current = node;
  for (const name of path) {
    if (!isObject(current)) return undefined;
    current = current[name];
  }
  return current;
}

function joinParts(...parts: unknown[]): string | null {
  const text = parts.map(str).filter(Boolean).join(" ");
  return text || null;
}

function address(value: unknown): string | null {
  if (!isObject(value)) return null;
  const street = joinParts(value.ulica, value.nrDomu);
  const flat = str(value.nrLokalu);
  const place = joinParts(value.kodPocztowy, value.miejscowosc);
  const country = str(value.kraj);
  const parts = [
    street && flat ? `${street}/${flat}` : street,
    place,
    country && country !== "POLSKA" ? country : null,
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

function seat(value: unknown): string | null {
  if (!isObject(value)) return null;
  const parts = [str(value.miejscowosc), str(value.wojewodztwo)];
  const country = str(value.kraj);
  if (country && country !== "POLSKA") parts.push(country);
  const text = parts.filter(Boolean).join(", ");
  return text || null;
}

function members(value: unknown): KrsOrgan["members"] {
  return list(value)
    .filter(isObject)
    .map((member) => ({
      function: str(member.funkcjaWOrganie),
      ...(member.czyZawieszona === true ? { suspended: true as const } : {}),
    }));
}

function pkd(value: unknown): string | null {
  const item = list(value).find(isObject);
  if (!item) return null;
  const code = [str(item.kodDzial), str(item.kodKlasa)].filter(Boolean).join(".");
  return joinParts(code ? `${code}.${str(item.kodPodklasa) ?? ""}`.replace(/\.$/, "") : null, item.opis);
}

/** Short descriptions of what a section records, e.g. a liquidation or a bankruptcy. */
function sectionNotes(section: unknown): string[] {
  if (!isObject(section)) return [];
  const notes: string[] = [];
  for (const [name, value] of Object.entries(section)) {
    const items = list(value);
    if (items.length === 0) continue;
    const texts = items.flatMap((item) =>
      isObject(item)
        ? Object.values(item).map(str).filter((text): text is string => !!text && text.length > 3)
        : [str(item)].filter((text): text is string => !!text),
    );
    const detail = texts.join("; ");
    notes.push(detail ? `${name}: ${detail.length > 400 ? `${detail.slice(0, 400)}…` : detail}` : name);
  }
  return notes;
}

function summarize(data: unknown, krs: string, register: KrsRegister, apiUrl: string): KrsSummary {
  const section1 = at(data, "dzial1");
  const section2 = at(data, "dzial2");
  const section3 = at(data, "dzial3");
  const entity = at(section1, "danePodmiotu");
  const ids = at(entity, "identyfikatory");
  const capital = at(section1, "kapital", "wysokoscKapitaluZakladowego");
  const report = list(at(section3, "wzmiankiOZlozonychDokumentach", "wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego"))
    .filter(isObject)
    .at(-1);
  return {
    krs,
    register,
    name: str(at(entity, "nazwa")),
    legal_form: str(at(entity, "formaPrawna")),
    nip: str(at(ids, "nip")),
    regon: str(at(ids, "regon")),
    registered_on: null,
    seat: seat(at(section1, "siedzibaIAdres", "siedziba")),
    address: address(at(section1, "siedzibaIAdres", "adres")),
    website: str(at(section1, "siedzibaIAdres", "adresStronyInternetowej")),
    e_delivery_address: str(at(section1, "siedzibaIAdres", "adresDoDoreczenElektronicznychWpisanyDoBAE")),
    share_capital: isObject(capital) ? joinParts(capital.wartosc, capital.waluta) : null,
    management: list(at(section2, "reprezentacja"))
      .filter(isObject)
      .map((organ) => ({
        organ: str(organ.nazwaOrganu),
        representation_method: str(organ.sposobReprezentacji),
        members: members(organ.sklad),
      })),
    procurators: list(at(section2, "prokurenci"))
      .filter(isObject)
      .map((procurator) => ({ kind: str(procurator.rodzajProkury) })),
    supervisory_bodies: list(at(section2, "organNadzoru"))
      .filter(isObject)
      .map((organ) => ({ organ: str(organ.nazwa), member_count: members(organ.sklad).length })),
    main_activity: pkd(at(section3, "przedmiotDzialalnosci", "przedmiotPrzewazajacejDzialalnosci")),
    latest_financial_statement: report
      ? { filed: krsDate(report.dataZlozenia), period: str(report.zaOkresOdDo) }
      : null,
    debts_and_enforcement: sectionNotes(at(data, "dzial4")),
    dissolution_and_insolvency: sectionNotes(at(data, "dzial6")),
    persons_note: PERSONS_NOTE,
    api_url: apiUrl,
    official_extract: KRS_SEARCH_URL,
  };
}

function entryFrom(value: unknown): KrsEntry | null {
  if (!isObject(value)) return null;
  const number = Number(value.numerWpisu);
  if (!Number.isInteger(number)) return null;
  return {
    number,
    date: krsDate(value.dataWpisu),
    description: str(value.opis),
    case_number: str(value.sygnaturaAktSprawyDotyczacejWpisu),
    court: str(value.oznaczenieSaduDokonujacegoWpisu),
  };
}

function extractUrl(kind: "OdpisAktualny" | "OdpisPelny", krs: string, register: KrsRegister): string {
  return `${API}/${kind}/${krs}?rejestr=${register}&format=json`;
}

const FULL_CACHE_TTL_MS = 10 * 60 * 1000;
const FULL_CACHE_SIZE = 8;
const fullCache = new Map<string, { at: number; body: unknown }>();

export function clearKrsCache(): void {
  fullCache.clear();
}

/** One extract, or null when the register has no such number. */
async function fetchExtract(
  kind: "OdpisAktualny" | "OdpisPelny",
  krs: string,
  register: KrsRegister,
  request: PolishLawRequest,
): Promise<unknown | null> {
  const url = extractUrl(kind, krs, register);
  const cached = kind === "OdpisPelny" ? fullCache.get(url) : undefined;
  if (cached && Date.now() - cached.at < FULL_CACHE_TTL_MS) return cached.body;
  try {
    const body = await getJson("krs", url, request);
    if (kind === "OdpisPelny") {
      fullCache.delete(url);
      fullCache.set(url, { at: Date.now(), body });
      while (fullCache.size > FULL_CACHE_SIZE) fullCache.delete(fullCache.keys().next().value!);
    }
    return body;
  } catch (error) {
    if (error instanceof PolishLawSourceError && error.status === 404) return null;
    throw error;
  }
}

/** Tries the register asked for, or P and then S. */
async function findExtract(
  kind: "OdpisAktualny" | "OdpisPelny",
  krs: string,
  register: KrsRegister | undefined,
  request: PolishLawRequest,
): Promise<{ register: KrsRegister; body: unknown } | null> {
  for (const candidate of register ? [register] : (["P", "S"] as const)) {
    const body = await fetchExtract(kind, krs, candidate, request);
    if (body !== null) return { register: candidate, body };
  }
  return null;
}

/**
 * An entity's KRS extract: its current state, or with `asOf` (YYYY-MM-DD) its
 * state after the last entry made on or before that day.
 */
export async function readKrsExtract(
  krs: string,
  options: { register?: KrsRegister; asOf?: string } = {},
  request: PolishLawRequest = {},
): Promise<KrsExtract> {
  if (!options.asOf) {
    const found = await findExtract("OdpisAktualny", krs, options.register, request);
    if (!found) return { found: false, krs, register: options.register ?? null };
    const extract = at(found.body, "odpis");
    const header = at(extract, "naglowekA");
    const summary = summarize(at(extract, "dane"), krs, found.register, extractUrl("OdpisAktualny", krs, found.register));
    const lastNumber = Number(at(header, "numerOstatniegoWpisu"));
    return {
      found: true,
      state: "current",
      state_as_of: krsDate(at(header, "stanZDnia")),
      last_entry: Number.isInteger(lastNumber)
        ? {
            number: lastNumber,
            date: krsDate(at(header, "dataOstatniegoWpisu")),
            description: null,
            case_number: str(at(header, "sygnaturaAktSprawyDotyczacejOstatniegoWpisu")),
            court: str(at(header, "oznaczenieSaduDokonujacegoOstatniegoWpisu")),
          }
        : null,
      ...summary,
      registered_on: krsDate(at(header, "dataRejestracjiWKRS")),
    };
  }

  const asOf = options.asOf;
  const found = await findExtract("OdpisPelny", krs, options.register, request);
  if (!found) return { found: false, krs, register: options.register ?? null };
  const extract = at(found.body, "odpis");
  const entries = list(at(extract, "naglowekP", "wpis"))
    .map(entryFrom)
    .filter((entry): entry is KrsEntry => entry !== null)
    .sort((a, b) => a.number - b.number);
  const registeredOn = entries[0]?.date ?? null;
  const upTo = entries.filter((entry) => entry.date !== null && entry.date <= asOf);
  const after = upTo.at(-1);
  if (!after) {
    return { found: true, state: "not_yet_registered", krs, register: found.register, as_of: asOf, registered_on: registeredOn };
  }
  const summary = summarize(
    stateAfterEntry(at(extract, "dane"), after.number),
    krs,
    found.register,
    extractUrl("OdpisPelny", krs, found.register),
  );
  return {
    found: true,
    state: "as_of",
    as_of: asOf,
    after_entry: after,
    recent_entries: upTo.slice(-5),
    next_entry: entries.find((entry) => entry.number > after.number) ?? null,
    ...summary,
    registered_on: registeredOn,
  };
}
