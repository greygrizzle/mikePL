// The assistant's Polish public register tools: the National Court Register
// (KRS) and the Ministry of Finance's VAT white list. Offered when the
// deployment sets POLISH_REGISTRIES=true, and never in a workspace that keeps
// its work local, because a lookup sends the number it looks up to the
// register. Unlike the pl_law_* searches, a lookup needs the real number, so
// when identifiers are pseudonymized these tools get it back from the token
// (lib/llm/pseudonymize); the register already holds that number, and what
// the request reveals is that someone looked it up.

import {
  checkVatWhitelist,
  KRS_SEARCH_URL,
  parseAccountNumber,
  parseKrsNumber,
  parseNip,
  parseRegon,
  PolishLawSourceError,
  readKrsExtract,
  todayInPoland,
  VAT_WHITELIST_SEARCH_URL,
  type VatWhitelistQuery,
} from "../../../../lib/polishLaw";

export const POLISH_REGISTRY_TOOL_NAMES = {
  krs: "pl_registry_krs",
  vatWhitelist: "pl_registry_vat_whitelist",
} as const;

const NAMES = new Set<string>(Object.values(POLISH_REGISTRY_TOOL_NAMES));

export function isPolishRegistryTool(name: string): boolean {
  return NAMES.has(name);
}

export const POLISH_REGISTRY_SYSTEM_PROMPT = `POLISH PUBLIC REGISTERS:
Check facts about a Polish company or other entity in its register instead of relying on documents or memory.

KRS (National Court Register), with pl_registry_krs:
- It gives the entity's name, legal form, NIP, REGON, seat and address, share capital, how it is represented (the representation rule and the management board by function), procurators, supervisory bodies, main activity, the latest financial statement filed, and anything recorded about debts, enforcement, liquidation, bankruptcy, restructuring or mergers.
- With as_of (YYYY-MM-DD) it gives the state after the last entry made on or before that day, for example to check the representation rule on the day a contract was signed. next_entry shows the first later change.
- The open KRS API masks people's names and PESEL numbers. Never guess who holds a function; say that the official extract (the official_extract link) shows the names.
- Many entries record a change rather than make it: a board member's appointment usually takes effect under the company's own resolution, and the entry can come weeks later. Give the entry numbers and dates you rely on, and say when the answer turns on the difference.

VAT white list (the Ministry of Finance's list of VAT taxpayers), with pl_registry_vat_whitelist:
- Look a taxpayer up by NIP, REGON or bank account for a given day (date, default today): VAT status (Czynny, Zwolniony, Niezarejestrowany), registration, refusal, removal or restoration and its legal basis, representatives, and the bank accounts on the list.
- To check whether an account is on the list for a payee, give both nip and bank_account. That check also covers virtual accounts, which the list of accounts does not show.
- Give the date checked and quote request_id: the Ministry's search accepts it as proof that the check was made.

Register data is as of the date the tool reports; say so. If a tool reports that a register could not be checked, say which one and give the user its search page; do not fill the gap from memory as if it were checked.`;

export const POLISH_REGISTRY_TOOLS = [
  {
    type: "function",
    function: {
      name: POLISH_REGISTRY_TOOL_NAMES.krs,
      description:
        "Read a Polish entity's National Court Register (KRS) extract: its current state, or with as_of its state on a past day. Returns company data, the representation rule, management and supervisory bodies by function (people's names are masked), procurators, capital, the latest financial statement filed, and records of debts, liquidation, bankruptcy or mergers.",
      parameters: {
        type: "object",
        properties: {
          krs: { type: "string", description: 'The KRS number, e.g. "0000019193".' },
          as_of: {
            type: "string",
            description: "YYYY-MM-DD: the state after the last entry made on or before this day. Omit for the current state.",
          },
          register: {
            type: "string",
            enum: ["P", "S"],
            description: "P (entrepreneurs) or S (associations, foundations and other organizations). Omit to try both.",
          },
        },
        required: ["krs"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: POLISH_REGISTRY_TOOL_NAMES.vatWhitelist,
      description:
        "Check the Polish VAT white list (wykaz podatników VAT) on a given day: look a taxpayer up by NIP, REGON or bank account, or give a NIP and an account to check whether that account is on the list for that taxpayer. Returns the VAT status, registration and removal data, representatives, bank accounts and a request_id that proves the check.",
      parameters: {
        type: "object",
        properties: {
          nip: { type: "string", description: "The taxpayer's NIP (10 digits)." },
          regon: { type: "string", description: "The taxpayer's REGON (9 or 14 digits)." },
          bank_account: { type: "string", description: "A Polish account number (26 digits, NRB)." },
          date: { type: "string", description: "YYYY-MM-DD, not in the future. Default today." },
        },
      },
    },
  },
] as const;

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function invalid(message: string): string {
  return JSON.stringify({ error: message });
}

/** A YYYY-MM-DD day that is not after today in Poland, or an error message. */
function pastDay(value: unknown, field: string): { day?: string; error?: string } {
  const day = text(value);
  if (day === undefined) return {};
  if (!DATE.test(day) || Number.isNaN(Date.parse(`${day}T00:00:00Z`))) {
    return { error: `Give ${field} as YYYY-MM-DD.` };
  }
  if (day > todayInPoland()) return { error: `${field} cannot be in the future.` };
  return { day };
}

const REGISTER_NAMES = { krs: "The KRS register", vat_whitelist: "The VAT white list" } as const;
const SEARCH_PAGES = { krs: KRS_SEARCH_URL, vat_whitelist: VAT_WHITELIST_SEARCH_URL } as const;

function unavailable(error: unknown): string {
  if (error instanceof PolishLawSourceError && (error.source === "krs" || error.source === "vat_whitelist")) {
    const name = REGISTER_NAMES[error.source];
    const detail = error.blocked
      ? "refused this server's request (its anti-bot gateway blocks automated requests from some networks)"
      : "could not be reached or answered with an error";
    return JSON.stringify({
      error: `${name} ${detail}. Say that this register could not be checked, and that the user can check it at ${SEARCH_PAGES[error.source]}.`,
    });
  }
  throw error;
}

/** Runs one pl_registry_* call and returns the tool result the model reads. */
export async function runPolishRegistryTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  const request = { signal };
  try {
    switch (name) {
      case POLISH_REGISTRY_TOOL_NAMES.krs: {
        const krs = parseKrsNumber(text(args.krs) ?? "");
        if (!krs) return invalid("Give the entity's KRS number (up to 10 digits).");
        const asOf = pastDay(args.as_of, "as_of");
        if (asOf.error) return invalid(asOf.error);
        const register = args.register === "P" || args.register === "S" ? args.register : undefined;
        const extract = await readKrsExtract(krs, { register, asOf: asOf.day }, request);
        if (!extract.found) {
          return JSON.stringify({
            ...extract,
            note: "No entity with this number in the KRS register. Check the number; an entity removed long ago or registered only in an older register is not in the KRS.",
          });
        }
        if (extract.state === "not_yet_registered") {
          return JSON.stringify({ ...extract, note: "The entity was not yet entered in the KRS on that day." });
        }
        return JSON.stringify(extract);
      }
      case POLISH_REGISTRY_TOOL_NAMES.vatWhitelist: {
        const date = pastDay(args.date, "date");
        if (date.error) return invalid(date.error);
        const rawNip = text(args.nip);
        const rawRegon = text(args.regon);
        const rawAccount = text(args.bank_account);
        const nip = rawNip ? parseNip(rawNip) : null;
        const regon = rawRegon ? parseRegon(rawRegon) : null;
        const account = rawAccount ? parseAccountNumber(rawAccount) : null;
        if (rawNip && !nip) return invalid("That NIP is not valid: it needs 10 digits with a correct check digit.");
        if (rawRegon && !regon) return invalid("A REGON has 9 or 14 digits.");
        if (rawAccount && !account) return invalid("A Polish account number (NRB) has 26 digits.");
        let query: VatWhitelistQuery;
        if (nip) query = { nip, bankAccount: account ?? undefined, date: date.day };
        else if (regon) query = { regon, date: date.day };
        else if (account) query = { bankAccount: account, date: date.day };
        else return invalid("Give a NIP, a REGON or an account number; to check an account against a payee, give the NIP and the account.");
        const result = await checkVatWhitelist(query, request);
        if (result.kind === "search" && result.subjects.length === 0) {
          return JSON.stringify({
            ...result,
            note: "No taxpayer on the list matches on that day. The list covers active and exempt VAT taxpayers and those refused or removed in the last five years.",
          });
        }
        return JSON.stringify(result);
      }
      default:
        return invalid(`Unknown tool ${name}.`);
    }
  } catch (error) {
    return unavailable(error);
  }
}
