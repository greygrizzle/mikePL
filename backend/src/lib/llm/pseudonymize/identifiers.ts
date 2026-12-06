// Polish personal and business identifiers that can be found in a text
// reliably enough to replace them before it is sent to a cloud model.
//
// Each detector names one kind of identifier. Where the identifier carries a
// check digit (PESEL, NIP, REGON, a bank account, an identity card, a land
// register number) a candidate counts only if the check digit is right, so
// an ordinary number of the same length is rarely taken for one. Where it
// carries none (a KRS number, a passport, a 9-digit REGON written without a
// check, a phone number) the candidate also needs a label in front of it,
// such as "KRS" or "tel.".
//
// Names, addresses and the facts of a matter are not identifiers in this
// sense and are not detected: see docs/data-policy.md.

export type IdentifierKind =
  | "EMAIL"
  | "RACHUNEK"
  | "KW"
  | "PESEL"
  | "REGON"
  | "KRS"
  | "NIP"
  | "DOWOD"
  | "PASZPORT"
  | "TELEFON";

export type IdentifierMatch = {
  kind: IdentifierKind;
  start: number;
  end: number;
  /** The text as written. */
  text: string;
  /** The same identifier however it is written: digits only, upper case. */
  key: string;
};

const B = "(?<![\\p{L}\\p{N}_@.])";
const E = "(?![\\p{L}\\p{N}_@]|\\.\\p{N})";

function digitsOf(text: string): number[] {
  return [...text.replace(/\D/g, "")].map(Number);
}

function weightedSum(digits: readonly number[], weights: readonly number[]): number {
  return weights.reduce((sum, weight, index) => sum + weight * (digits[index] ?? 0), 0);
}

export function isValidPesel(text: string): boolean {
  const d = digitsOf(text);
  if (d.length !== 11) return false;
  const check = (10 - (weightedSum(d, [1, 3, 7, 9, 1, 3, 7, 9, 1, 3]) % 10)) % 10;
  if (check !== d[10]) return false;
  // The first six digits are the date of birth; the month carries the century.
  const rawMonth = d[2] * 10 + d[3];
  const month = rawMonth % 20;
  const century = [1900, 2000, 2100, 2200, 1800][Math.floor(rawMonth / 20)];
  const year = century + d[0] * 10 + d[1];
  const day = d[4] * 10 + d[5];
  if (month < 1 || month > 12 || day < 1) return false;
  return day <= new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function isValidNip(text: string): boolean {
  const d = digitsOf(text);
  if (d.length !== 10 || d[0] === 0) return false;
  const check = weightedSum(d, [6, 5, 7, 2, 3, 4, 5, 6, 7]) % 11;
  return check !== 10 && check === d[9];
}

export function isValidRegon(text: string): boolean {
  const d = digitsOf(text);
  const weights =
    d.length === 9
      ? [8, 9, 2, 3, 4, 5, 6, 7]
      : d.length === 14
        ? [2, 4, 8, 5, 0, 9, 7, 3, 6, 1, 2, 4, 8]
        : null;
  if (!weights) return false;
  return (weightedSum(d, weights) % 11) % 10 === d[d.length - 1];
}

/** A Polish account number (NRB, 26 digits), with or without the PL of its IBAN. */
export function isValidPolishAccount(text: string): boolean {
  const digits = text.replace(/\D/g, "");
  if (digits.length !== 26) return false;
  // IBAN check: the country code and check digits move to the end, P=25, L=21.
  const rearranged = `${digits.slice(2)}2521${digits.slice(0, 2)}`;
  let remainder = 0;
  for (const char of rearranged) remainder = (remainder * 10 + Number(char)) % 97;
  return remainder === 1;
}

function letterValue(char: string): number {
  return char.charCodeAt(0) - 55; // A=10 … Z=35
}

/** A Polish identity card: three letters, six digits, the first digit a check digit. */
export function isValidIdCard(text: string): boolean {
  const compact = text.replace(/\s/g, "").toUpperCase();
  if (!/^[A-Z]{3}\d{6}$/.test(compact)) return false;
  const values = [...compact].map((char, index) =>
    index < 3 ? letterValue(char) : Number(char),
  );
  return weightedSum(values, [7, 3, 1, 9, 7, 3, 1, 7, 3]) % 10 === 0;
}

// Land register character values: digits as themselves, X=10, then A=11 to Z=33
// without Q and V.
const KW_ALPHABET = "0123456789XABCDEFGHIJKLMNOPRSTUWYZ";

/** A land and mortgage register number: WA1M/00012345/6. */
export function isValidLandRegister(text: string): boolean {
  const match = /^([A-Z]{2}\d[A-Z])\/(\d{8})\/(\d)$/.exec(text.toUpperCase());
  if (!match) return false;
  const chars = [...`${match[1]}${match[2]}`];
  const weights = [1, 3, 7];
  let sum = 0;
  for (const [index, char] of chars.entries()) {
    const value = KW_ALPHABET.indexOf(char);
    if (value < 0) return false;
    sum += value * weights[index % 3];
  }
  return sum % 10 === Number(match[3]);
}

type Detector = {
  kind: IdentifierKind;
  pattern: RegExp;
  /** Text that must end just before the candidate, if the identifier has no check digit. */
  label?: RegExp;
  valid?: (text: string) => boolean;
  key?: (text: string) => string;
};

const upperCompact = (text: string) => text.replace(/[\s-]/g, "").toUpperCase();
const digitsKey = (text: string) => text.replace(/\D/g, "");

// Earlier detectors win where two candidates overlap.
const DETECTORS: readonly Detector[] = [
  {
    kind: "EMAIL",
    pattern: new RegExp(`${B}[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}${E}`, "gu"),
    key: (text) => text.toLowerCase(),
  },
  {
    kind: "RACHUNEK",
    pattern: new RegExp(`${B}(?:PL ?)?\\d{2}(?:[ -]?\\d{4}){6}${E}`, "gu"),
    valid: isValidPolishAccount,
    key: digitsKey,
  },
  {
    kind: "KW",
    pattern: new RegExp(`${B}[A-Z]{2}\\d[A-Z]\\/\\d{8}\\/\\d${E}`, "gu"),
    valid: isValidLandRegister,
    key: (text) => text.toUpperCase(),
  },
  {
    kind: "REGON",
    pattern: new RegExp(`${B}\\d{14}${E}`, "gu"),
    valid: isValidRegon,
  },
  {
    kind: "PESEL",
    pattern: new RegExp(`${B}\\d{11}${E}`, "gu"),
    valid: isValidPesel,
  },
  {
    kind: "KRS",
    pattern: new RegExp(`${B}\\d{10}${E}`, "gu"),
    label: /\bKRS\b[^\n\d]{0,16}$/i,
  },
  {
    kind: "NIP",
    pattern: new RegExp(
      `${B}(?:PL ?)?(?:\\d{10}|\\d{3}[- ]\\d{3}[- ]\\d{2}[- ]\\d{2}|\\d{3}[- ]\\d{2}[- ]\\d{2}[- ]\\d{3})${E}`,
      "gu",
    ),
    valid: isValidNip,
    key: digitsKey,
  },
  {
    kind: "REGON",
    pattern: new RegExp(`${B}\\d{9}${E}`, "gu"),
    label: /\bREGON\b[^\n\d]{0,16}$/i,
    valid: isValidRegon,
  },
  {
    kind: "DOWOD",
    pattern: new RegExp(`${B}[A-Z]{3} ?\\d{6}${E}`, "gu"),
    valid: isValidIdCard,
    key: upperCompact,
  },
  {
    kind: "PASZPORT",
    pattern: new RegExp(`${B}[A-Z]{2} ?\\d{7}${E}`, "gu"),
    label: /\b(?:paszport\w*|passport)\b[^\n]{0,24}$/i,
    key: upperCompact,
  },
  {
    kind: "TELEFON",
    pattern: new RegExp(
      `${B}(?:\\+48|0048)[ -]?(?:\\d{3}[ -]?\\d{3}[ -]?\\d{3}|\\d{2}[ -]?\\d{3}[ -]?\\d{2}[ -]?\\d{2})${E}`,
      "gu",
    ),
    key: (text) => digitsKey(text).slice(-9),
  },
  {
    kind: "TELEFON",
    pattern: new RegExp(
      `${B}(?:\\d{3}[ -]?\\d{3}[ -]?\\d{3}|\\d{2}[ -]\\d{3}[ -]\\d{2}[ -]\\d{2})${E}`,
      "gu",
    ),
    label: /(?:\btel\b\.?|\btelefon\w*|\bkom\b\.?|\bkomórk\w*|\bphone\b|\bmobile\b)[^\n\d]{0,16}$/i,
    key: digitsKey,
  },
];

/** Every identifier in `text`, in order, none overlapping. */
export function findIdentifiers(text: string): IdentifierMatch[] {
  const found: IdentifierMatch[] = [];
  const taken = new Uint8Array(text.length);
  const overlaps = (start: number, end: number) => taken.subarray(start, end).includes(1);
  for (const detector of DETECTORS) {
    for (const candidate of text.matchAll(detector.pattern)) {
      const start = candidate.index;
      const value = candidate[0];
      const end = start + value.length;
      if (overlaps(start, end)) continue;
      if (detector.label && !detector.label.test(text.slice(Math.max(0, start - 40), start)))
        continue;
      if (detector.valid && !detector.valid(value)) continue;
      taken.fill(1, start, end);
      found.push({
        kind: detector.kind,
        start,
        end,
        text: value,
        key: (detector.key ?? digitsKey)(value),
      });
    }
  }
  return found.sort((a, b) => a.start - b.start);
}
