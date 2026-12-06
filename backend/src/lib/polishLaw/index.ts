// Polish legal sources and public registers. Statutes come from the Sejm's
// ELI API and judgments from SAOS; the assistant's pl_law_* tools
// (modules/chat/engine/tools/polishLawTools.ts) use them when the deployment
// sets POLISH_LEGAL_SOURCES=true. Entity data comes from the KRS open API and
// the Ministry of Finance's VAT white list; the pl_registry_* tools
// (polishRegistryTools.ts) use them when it sets POLISH_REGISTRIES=true.
// All four are public services in Poland and need no key.

export {
  actStatus,
  clearActTextCache,
  isapUrl,
  parseEliId,
  readAct,
  searchActs,
} from "./eli";
export type { ActReading, ActStatus, ActSummary, ActTextSource, EliId } from "./eli";
export { PolishLawSourceError } from "./http";
export type { PolishLawFetch, PolishLawRequest, PolishSource } from "./http";
export { clearKrsCache, KRS_SEARCH_URL, krsDate, parseKrsNumber, readKrsExtract, stateAfterEntry } from "./krs";
export type { KrsEntry, KrsExtract, KrsOrgan, KrsRegister, KrsSummary } from "./krs";
export {
  checkVatWhitelist,
  clearVatWhitelistPause,
  parseAccountNumber,
  parseNip,
  parseRegon,
  todayInPoland,
  VAT_WHITELIST_SEARCH_URL,
} from "./vatWhitelist";
export type { VatPerson, VatSubject, VatWhitelistQuery, VatWhitelistResult } from "./vatWhitelist";
export {
  judgmentUrl,
  readJudgment,
  SAOS_COURT_TYPES,
  SAOS_COVERAGE,
  searchJudgments,
} from "./saos";
export type { JudgmentReading, JudgmentSummary, SaosCourtType } from "./saos";
export { findArticle, findPassages, htmlToText, normalizeArticle, tidyArticle } from "./text";

function flag(value: string | undefined): boolean {
  return /^(1|true|yes|on)$/i.test(value?.trim() ?? "");
}

/** Whether the deployment offers the Polish legal sources to the assistant. */
export function polishLegalSourcesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return flag(env.POLISH_LEGAL_SOURCES);
}

/** Whether the deployment offers the Polish public registers (KRS, VAT white list) to the assistant. */
export function polishRegistriesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return flag(env.POLISH_REGISTRIES);
}
