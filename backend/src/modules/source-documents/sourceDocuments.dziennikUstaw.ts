// Dziennik Ustaw (the Polish Journal of Laws, read through the Sejm's ELI
// API) as a source provider.
//
// The connector's read tool returns an act's complete official text, which
// becomes a citable source for the request. A citation carries only the
// act's `eli:` id; the panel reads the text again from the public API when
// the source is opened, so nothing of the act is stored with the chat and
// no connection is needed to view it.

import {
  DZIENNIK_USTAW_CONNECTOR_ID,
  DZIENNIK_USTAW_TOOL_NAMES,
  type DziennikUstawReadResult,
} from "../../lib/integrations/dziennikUstaw";
import type { McpCallRecord } from "../../lib/mcpConnectors";
import {
  MAX_ACT_TEXT_CHARS,
  SEJM_ELI_API_BASE,
  eliPath,
  eliPdfUrl,
  getEliAct,
  getEliActText,
  parseEliReference,
  type EliActSummary,
  type EliReference,
} from "../../lib/sejmEli";
import type { ExternalSource, SourceDocument, SourceDocumentMetadata } from "../../lib/sourceDocuments";
import type {
  SourceDocumentResult,
  SourceProvider,
  SourceProviderFetchArgs,
} from "./sourceDocuments.types";

const ID_PREFIX = "eli:";

/** A citation's stable id for an act: "eli:DU/2024/1061". */
export function dziennikUstawDocumentId(ref: EliReference): string {
  return `${ID_PREFIX}${eliPath(ref)}`;
}

/** The act an id from `dziennikUstawDocumentId` names, or null. */
export function parseDziennikUstawDocumentId(documentId: string): EliReference | null {
  if (!documentId.startsWith(ID_PREFIX)) return null;
  const path = documentId.slice(ID_PREFIX.length);
  const ref = parseEliReference(path);
  // Only the canonical spelling: one act, one id.
  return ref && eliPath(ref) === path ? ref : null;
}

function panelDocument(
  ref: EliReference,
  act: EliActSummary,
  text: string | null,
): SourceDocument {
  const documentId = dziennikUstawDocumentId(ref);
  const title = `${act.title} (${act.citation})`;
  const metadata: SourceDocumentMetadata[] = [];
  if (act.status) metadata.push({ label: "Status", value: act.status });
  if (act.legal_status_date)
    metadata.push({ label: "Legal status as of", value: act.legal_status_date, format: "date" });
  if (act.promulgation_date)
    metadata.push({ label: "Published", value: act.promulgation_date, format: "date" });
  if (act.entry_into_force)
    metadata.push({ label: "In force from", value: act.entry_into_force, format: "date" });
  return {
    document_id: documentId,
    title,
    type: "legislation",
    metadata,
    actions: [
      ...(act.has_pdf_text ? [{ type: "download" as const, url: eliPdfUrl(ref) }] : []),
      ...(act.isap_url ? [{ type: "link" as const, url: act.isap_url }] : []),
    ],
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
 * The act text in a successful read call of the native connector, bound to
 * the act that was asked for. A call from any MCP server is refused: its
 * connector id is a UUID, never this connector's.
 */
export function extractDziennikUstawSource(call: McpCallRecord): ExternalSource | null {
  if (
    call.connectorId !== DZIENNIK_USTAW_CONNECTOR_ID ||
    call.serverUrl !== SEJM_ELI_API_BASE ||
    call.toolName !== DZIENNIK_USTAW_TOOL_NAMES.readAct
  )
    return null;
  const result = record(call.result) as Partial<DziennikUstawReadResult> | null;
  const act = record(result?.act) as EliActSummary | null;
  const text = typeof result?.text === "string" ? result.text : "";
  const requested = parseEliReference(call.arguments.act);
  if (
    !act ||
    !requested ||
    act.eli !== eliPath(requested) ||
    typeof act.title !== "string" ||
    !text.trim() ||
    text.length > MAX_ACT_TEXT_CHARS
  )
    return null;
  // The body travels in `text`, never in the panel document a citation keeps.
  return { text, document: panelDocument(requested, act, null) };
}

async function fetchDocument(args: SourceProviderFetchArgs): Promise<SourceDocumentResult> {
  const ref = parseDziennikUstawDocumentId(args.documentId);
  if (!ref) return { ok: false, kind: "not_found", detail: "Document not found" };
  const act = await getEliAct(ref);
  if (!act) return { ok: false, kind: "not_found", detail: "Act not found" };
  const text = await getEliActText(ref, {
    html: act.has_html_text,
    pdf: act.has_pdf_text,
  });
  if (!text) return { ok: false, kind: "not_found", detail: "The act has no published text" };
  return { ok: true, document: panelDocument(ref, act, text.text) };
}

export const dziennikUstawSourceProvider: SourceProvider = {
  id: "dziennik_ustaw",
  // The whole `eli:` namespace is this provider's, so a malformed id fails
  // closed as not found instead of reaching the uploaded-document paths.
  ownsDocumentId: (documentId) => documentId.startsWith(ID_PREFIX),
  quoteVerification: "exact",
  fetch: fetchDocument,
  fromMcpCall: extractDziennikUstawSource,
};
