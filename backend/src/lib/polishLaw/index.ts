// Polish legal sources: statutes from the Sejm's ELI API and judgments from
// SAOS. Both are public services in Poland and need no key. The assistant's
// pl_law_* tools (modules/chat/engine/tools/polishLawTools.ts) use them when
// the deployment turns them on (POLISH_LEGAL_SOURCES=true).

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
export type { PolishLawFetch, PolishLawRequest } from "./http";
export {
  judgmentUrl,
  readJudgment,
  SAOS_COURT_TYPES,
  SAOS_COVERAGE,
  searchJudgments,
} from "./saos";
export type { JudgmentReading, JudgmentSummary, SaosCourtType } from "./saos";
export { findArticle, findPassages, htmlToText, normalizeArticle, tidyArticle } from "./text";

/** Whether the deployment offers the Polish legal sources to the assistant. */
export function polishLegalSourcesEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test(env.POLISH_LEGAL_SOURCES?.trim() ?? "");
}
