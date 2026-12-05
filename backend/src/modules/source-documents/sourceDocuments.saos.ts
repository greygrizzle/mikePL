// SAOS (Polish court judgments, read through the public SAOS API) as a
// source provider.
//
// The connector's read tool returns a judgment's complete text, which
// becomes a citable source for the request. A citation carries only the
// judgment's `saos:` id; the panel reads the text again from the public API
// when the source is opened, so nothing of the judgment is stored with the
// chat and no connection is needed to view it.

import {
  SAOS_CONNECTOR_ID,
  SAOS_TOOL_NAMES,
  saosSourceText,
  type SaosReadResult,
} from "../../lib/integrations/saos";
import type { McpCallRecord } from "../../lib/mcpConnectors";
import {
  MAX_JUDGMENT_TEXT_CHARS,
  SAOS_API_BASE,
  getSaosJudgment,
  parseSaosJudgmentId,
  saosCitation,
  saosJudgmentUrl,
  type SaosJudgmentSummary,
} from "../../lib/saos";
import type {
  ExternalSource,
  SourceDocument,
  SourceDocumentAction,
  SourceDocumentMetadata,
} from "../../lib/sourceDocuments";
import type {
  SourceDocumentResult,
  SourceProvider,
  SourceProviderFetchArgs,
} from "./sourceDocuments.types";

const ID_PREFIX = "saos:";

/** A citation's stable id for a judgment: "saos:31345". */
export function saosDocumentId(id: number): string {
  return `${ID_PREFIX}${id}`;
}

/** The judgment an id from `saosDocumentId` names, or null. */
export function parseSaosDocumentId(documentId: string): number | null {
  if (!documentId.startsWith(ID_PREFIX)) return null;
  const rest = documentId.slice(ID_PREFIX.length);
  const id = parseSaosJudgmentId(rest);
  // Only the canonical spelling: one judgment, one id.
  return id !== null && String(id) === rest ? id : null;
}

type PanelJudgment = SaosJudgmentSummary & {
  source?: { url?: string | null } | null;
};

function panelDocument(judgment: PanelJudgment, text: string | null): SourceDocument {
  const documentId = saosDocumentId(judgment.id);
  const title = saosCitation(judgment);
  const metadata: SourceDocumentMetadata[] = [];
  if (judgment.judgment_date)
    metadata.push({ label: "Date", value: judgment.judgment_date, format: "date" });
  if (judgment.division) metadata.push({ label: "Division", value: judgment.division });
  if (judgment.case_numbers.length)
    metadata.push({ label: "Case number", value: judgment.case_numbers.join(", ") });
  const actions: SourceDocumentAction[] = [{ type: "link", url: saosJudgmentUrl(judgment.id) }];
  const original = judgment.source?.url;
  if (typeof original === "string" && /^https?:\/\//.test(original))
    actions.push({ type: "link", url: original });
  return {
    document_id: documentId,
    title,
    type: "case",
    metadata,
    actions,
    // `text`, not `html`: the shared panel renders it as plain text.
    subdocuments: [
      {
        document_id: `${documentId}:text`,
        title,
        type: "html",
        ...(text !== null ? { text } : {}),
      },
    ],
  };
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The judgment text in a successful read call of the native connector, bound
 * to the judgment that was asked for. A call from any MCP server is refused:
 * its connector id is a UUID, never this connector's.
 */
export function extractSaosSource(call: McpCallRecord): ExternalSource | null {
  if (
    call.connectorId !== SAOS_CONNECTOR_ID ||
    call.serverUrl !== SAOS_API_BASE ||
    call.toolName !== SAOS_TOOL_NAMES.readJudgment
  )
    return null;
  const result = record(call.result) as Partial<SaosReadResult> | null;
  const judgment = record(result?.judgment) as PanelJudgment | null;
  const text = typeof result?.text === "string" ? result.text : "";
  const requested = parseSaosJudgmentId(call.arguments.judgment_id);
  if (
    !judgment ||
    requested === null ||
    judgment.id !== requested ||
    typeof judgment.court !== "string" ||
    !Array.isArray(judgment.case_numbers) ||
    !text.trim() ||
    text.length > MAX_JUDGMENT_TEXT_CHARS * 2
  )
    return null;
  // The body travels in `text`, never in the panel document a citation keeps.
  return { text, document: panelDocument(judgment, null) };
}

async function fetchDocument(args: SourceProviderFetchArgs): Promise<SourceDocumentResult> {
  const id = parseSaosDocumentId(args.documentId);
  if (id === null) return { ok: false, kind: "not_found", detail: "Document not found" };
  const judgment = await getSaosJudgment(id);
  if (!judgment) return { ok: false, kind: "not_found", detail: "Judgment not found" };
  const text = saosSourceText(judgment);
  if (!text) return { ok: false, kind: "not_found", detail: "The judgment has no published text" };
  return { ok: true, document: panelDocument(judgment, text) };
}

export const saosSourceProvider: SourceProvider = {
  id: "saos",
  // The whole `saos:` namespace is this provider's, so a malformed id fails
  // closed as not found instead of reaching the uploaded-document paths.
  ownsDocumentId: (documentId) => documentId.startsWith(ID_PREFIX),
  quoteVerification: "exact",
  fetch: fetchDocument,
  fromMcpCall: extractSaosSource,
};
