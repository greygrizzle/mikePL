import { getJsonAnswer, PolishLawSourceError, type PolishLawRequest } from "./http";

// The Ministry of Finance's list of VAT taxpayers ("biała lista", the register
// kept under art. 96b of the VAT Act) through its public API at
// wl-api.mf.gov.pl. Each answer carries a requestId, which the Ministry's own
// search accepts as proof that the check was made on that day.

const API = "https://wl-api.mf.gov.pl/api";
/** The Ministry's search page, where a reader can repeat a check. */
export const VAT_WHITELIST_SEARCH_URL = "https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka";

export type VatPerson = { name: string | null; nip: string | null };

export type VatSubject = {
  name: string | null;
  nip: string | null;
  regon: string | null;
  krs: string | null;
  /** "Czynny", "Zwolniony" or "Niezarejestrowany". */
  vat_status: string | null;
  address: string | null;
  registered_on: string | null;
  refused_on: string | null;
  refusal_basis: string | null;
  removed_on: string | null;
  removal_basis: string | null;
  restored_on: string | null;
  restoration_basis: string | null;
  representatives: VatPerson[];
  procurators: VatPerson[];
  partners: VatPerson[];
  bank_accounts: string[];
  has_virtual_accounts: boolean;
};

export type VatWhitelistResult =
  | { kind: "search"; date: string; request_id: string | null; checked_at: string | null; subjects: VatSubject[]; search_url: string }
  | {
      kind: "account_check";
      date: string;
      nip: string;
      bank_account: string;
      account_assigned: boolean;
      request_id: string | null;
      checked_at: string | null;
      search_url: string;
    }
  | { kind: "refused"; date: string; code: string | null; message: string };

/** A NIP with a valid check digit, from "526-025-09-95", "PL5260250995" and the like. */
export function parseNip(value: string): string | null {
  const digits = value.replace(/^\s*(PL)?/i, "").replace(/[\s-]/g, "");
  if (!/^\d{10}$/.test(digits)) return null;
  const weights = [6, 5, 7, 2, 3, 4, 5, 6, 7];
  const sum = weights.reduce((total, weight, index) => total + weight * Number(digits[index]), 0);
  const check = sum % 11;
  return check !== 10 && check === Number(digits[9]) ? digits : null;
}

/** A 9- or 14-digit REGON. */
export function parseRegon(value: string): string | null {
  const digits = value.replace(/[\s-]/g, "");
  return /^(\d{9}|\d{14})$/.test(digits) ? digits : null;
}

/** A Polish account number (NRB, 26 digits), with or without spaces and a PL prefix. */
export function parseAccountNumber(value: string): string | null {
  const digits = value.replace(/^\s*PL/i, "").replace(/[\s-]/g, "");
  return /^\d{26}$/.test(digits) ? digits : null;
}

/** Today in Poland, as YYYY-MM-DD: the list answers for Polish calendar days. */
export function todayInPoland(now: Date = new Date()): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Warsaw" }).format(now);
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function people(value: unknown): VatPerson[] {
  if (!Array.isArray(value)) return [];
  // A person's PESEL is left out: the name and, for a business, its NIP say who it is.
  return value.filter(isObject).map((person) => ({
    name: str(person.companyName) ?? ([str(person.firstName), str(person.lastName)].filter(Boolean).join(" ") || null),
    nip: str(person.nip),
  }));
}

function subjectFrom(value: Json): VatSubject {
  return {
    name: str(value.name),
    nip: str(value.nip),
    regon: str(value.regon),
    krs: str(value.krs),
    vat_status: str(value.statusVat),
    address: str(value.workingAddress) ?? str(value.residenceAddress),
    registered_on: str(value.registrationLegalDate),
    refused_on: str(value.registrationDenialDate),
    refusal_basis: str(value.registrationDenialBasis),
    removed_on: str(value.removalDate),
    removal_basis: str(value.removalBasis),
    restored_on: str(value.restorationDate),
    restoration_basis: str(value.restorationBasis),
    representatives: people(value.representatives),
    procurators: people(value.authorizedClerks),
    partners: people(value.partners),
    bank_accounts: Array.isArray(value.accountNumbers)
      ? value.accountNumbers.filter((account): account is string => typeof account === "string")
      : [],
    has_virtual_accounts: value.hasVirtualAccounts === true,
  };
}

/** The list answers a request it refuses (a bad number, a date out of range, the daily limit) with 400 and {code, message}. */
const REFUSAL_STATUSES = [400, 404, 429] as const;

// The list's anti-bot gateway refuses a network for a while once it has
// refused it; asking again only prolongs that. After a refusal, lookups
// report the list unavailable without asking until the pause has passed.
const BLOCKED_PAUSE_MS = 5 * 60 * 1000;
let blockedUntil = 0;

export function clearVatWhitelistPause(): void {
  blockedUntil = 0;
}

async function ask(url: string, date: string, request: PolishLawRequest): Promise<Json | VatWhitelistResult> {
  if (Date.now() < blockedUntil) throw new PolishLawSourceError("vat_whitelist", null, { blocked: true });
  let answer;
  try {
    answer = await getJsonAnswer("vat_whitelist", url, REFUSAL_STATUSES, request);
  } catch (error) {
    if (error instanceof PolishLawSourceError && error.blocked) blockedUntil = Date.now() + BLOCKED_PAUSE_MS;
    throw error;
  }
  if (answer.status !== 200) {
    const body = isObject(answer.body) ? answer.body : {};
    const message = str(body.message);
    if (!message) throw new PolishLawSourceError("vat_whitelist", answer.status);
    return { kind: "refused", date, code: str(body.code), message };
  }
  const result = isObject(answer.body) ? answer.body.result : undefined;
  if (!isObject(result)) throw new PolishLawSourceError("vat_whitelist", answer.status);
  return result;
}

function isResult(value: Json | VatWhitelistResult): value is VatWhitelistResult {
  return typeof value.kind === "string" && (value.kind === "refused" || value.kind === "search" || value.kind === "account_check");
}

export type VatWhitelistQuery =
  | { nip: string; bankAccount?: string; date?: string }
  | { regon: string; date?: string }
  | { bankAccount: string; date?: string };

/**
 * Looks a taxpayer up by NIP, REGON or account number, or, given a NIP and an
 * account, checks whether that account is on the list for that taxpayer.
 * Numbers must already be parsed (parseNip, parseRegon, parseAccountNumber).
 */
export async function checkVatWhitelist(
  query: VatWhitelistQuery,
  request: PolishLawRequest = {},
): Promise<VatWhitelistResult> {
  const date = query.date ?? todayInPoland();
  const at = `?date=${encodeURIComponent(date)}`;

  if ("nip" in query && query.bankAccount) {
    const result = await ask(`${API}/check/nip/${query.nip}/bank-account/${query.bankAccount}${at}`, date, request);
    if (isResult(result)) return result;
    const assigned = str(result.accountAssigned);
    if (assigned !== "TAK" && assigned !== "NIE") throw new PolishLawSourceError("vat_whitelist", 200);
    return {
      kind: "account_check",
      date,
      nip: query.nip,
      bank_account: query.bankAccount,
      account_assigned: assigned === "TAK",
      request_id: str(result.requestId),
      checked_at: str(result.requestDateTime),
      search_url: VAT_WHITELIST_SEARCH_URL,
    };
  }

  const url =
    "nip" in query
      ? `${API}/search/nip/${query.nip}${at}`
      : "regon" in query
        ? `${API}/search/regon/${query.regon}${at}`
        : `${API}/search/bank-account/${query.bankAccount}${at}`;
  const result = await ask(url, date, request);
  if (isResult(result)) return result;
  const found = Array.isArray(result.subjects)
    ? result.subjects
    : result.subject === undefined || result.subject === null
      ? []
      : [result.subject];
  return {
    kind: "search",
    date,
    request_id: str(result.requestId),
    checked_at: str(result.requestDateTime),
    subjects: found.filter(isObject).map(subjectFrom),
    search_url: VAT_WHITELIST_SEARCH_URL,
  };
}
