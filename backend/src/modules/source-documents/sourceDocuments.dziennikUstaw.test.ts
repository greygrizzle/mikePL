import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../lib/supabase";
import type { McpCallRecord } from "../../lib/mcpConnectors";

const mocks = vi.hoisted(() => ({
  getEliAct: vi.fn(),
  getEliActText: vi.fn(),
}));
vi.mock("../../lib/sejmEli", async (original) => ({
  ...(await original<typeof import("../../lib/sejmEli")>()),
  getEliAct: mocks.getEliAct,
  getEliActText: mocks.getEliActText,
}));

import {
  DZIENNIK_USTAW_CONNECTOR_ID,
  DZIENNIK_USTAW_TOOL_NAMES,
} from "../../lib/integrations/dziennikUstaw";
import { SEJM_ELI_API_BASE } from "../../lib/sejmEli";
import {
  dziennikUstawDocumentId,
  extractDziennikUstawSource,
  parseDziennikUstawDocumentId,
} from "./sourceDocuments.dziennikUstaw";
import {
  externalSourceFromMcpCall,
  getSourceDocument,
  SOURCE_PROVIDERS,
  sourceProviderFor,
} from "./sourceDocuments.providers";

const act = {
  eli: "DU/2026/795",
  citation: "Dz.U. 2026 poz. 795",
  title: "Obwieszczenie Marszałka Sejmu w sprawie ogłoszenia jednolitego tekstu ustawy - Kodeks cywilny",
  type: "Obwieszczenie",
  status: "obowiązujący",
  in_force: "IN_FORCE",
  announcement_date: "2026-05-27",
  promulgation_date: "2026-06-17",
  entry_into_force: null,
  valid_from: null,
  repeal_date: null,
  legal_status_date: "2026-05-19",
  has_html_text: false,
  has_pdf_text: true,
  isap_url: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU20260000795",
};
const text = "Art. 5. Nie można czynić ze swego prawa użytku, który by był sprzeczny z zasadami współżycia społecznego.";

function call(overrides: Partial<McpCallRecord> = {}): McpCallRecord {
  return {
    connectorId: DZIENNIK_USTAW_CONNECTOR_ID,
    serverUrl: SEJM_ELI_API_BASE,
    toolName: DZIENNIK_USTAW_TOOL_NAMES.readAct,
    arguments: { act: "Dz.U. 2026 poz. 795" },
    result: { act, text, format: "pdf" },
    ...overrides,
  };
}

describe("Dziennik Ustaw source documents", () => {
  beforeEach(() => {
    mocks.getEliAct.mockReset();
    mocks.getEliActText.mockReset();
  });

  it("owns eli: ids, one canonical id per act", () => {
    const ref = { publisher: "DU" as const, year: 2026, position: 795 };
    expect(dziennikUstawDocumentId(ref)).toBe("eli:DU/2026/795");
    expect(parseDziennikUstawDocumentId("eli:DU/2026/795")).toEqual(ref);
    expect(parseDziennikUstawDocumentId("eli:du/2026/795")).toBeNull();
    expect(parseDziennikUstawDocumentId("eli:Dz.U. 2026 poz. 795")).toBeNull();
    expect(sourceProviderFor("eli:DU/2026/795")?.id).toBe("dziennik_ustaw");
    expect(sourceProviderFor("eli:broken")?.id).toBe("dziennik_ustaw");
    for (const id of ["eli:DU/2026/795", "case:1", "mcp:c:2:uk:3:abc"]) {
      expect(SOURCE_PROVIDERS.filter((provider) => provider.ownsDocumentId(id))).toHaveLength(1);
    }
  });

  it("turns a read act into a citable source without its text in the panel document", () => {
    const source = externalSourceFromMcpCall(call());
    expect(source?.text).toBe(text);
    expect(source?.document).toMatchObject({
      document_id: "eli:DU/2026/795",
      title: `${act.title} (Dz.U. 2026 poz. 795)`,
      type: "legislation",
      provider: "dziennik_ustaw",
      quote_verification: "exact",
      actions: [
        { type: "download", url: `${SEJM_ELI_API_BASE}/acts/DU/2026/795/text.pdf` },
        { type: "link", url: act.isap_url },
      ],
    });
    expect(source?.document.metadata).toContainEqual({
      label: "Legal status as of",
      value: "2026-05-19",
      format: "date",
    });
    expect(JSON.stringify(source?.document)).not.toContain("Nie można czynić");
  });

  it.each([
    ["an MCP server's call", { connectorId: "11111111-1111-1111-1111-111111111111" }],
    ["another server", { serverUrl: "https://example.com/eli" }],
    ["another tool", { toolName: DZIENNIK_USTAW_TOOL_NAMES.getAct }],
    ["a different act than requested", { arguments: { act: "DU/2026/796" } }],
    ["an empty text", { result: { act, text: "  ", format: "pdf" } }],
    ["no act", { result: { text, format: "pdf" } }],
  ])("refuses %s", (_label, overrides) => {
    expect(extractDziennikUstawSource(call(overrides as Partial<McpCallRecord>))).toBeNull();
  });

  it("reads the act again from the public API when the source is opened", async () => {
    mocks.getEliAct.mockResolvedValueOnce(act);
    mocks.getEliActText.mockResolvedValueOnce({ text, format: "pdf" });
    const result = await getSourceDocument({} as Db, {
      userId: "user-1",
      documentId: "eli:DU/2026/795",
    });
    expect(mocks.getEliActText).toHaveBeenCalledWith(
      { publisher: "DU", year: 2026, position: 795 },
      { html: false, pdf: true },
    );
    expect(result).toMatchObject({
      ok: true,
      document: {
        document_id: "eli:DU/2026/795",
        provider: "dziennik_ustaw",
        subdocuments: [{ document_id: "eli:DU/2026/795:text", type: "html", text }],
      },
    });
  });

  it("answers not found for a malformed id or a missing act", async () => {
    await expect(
      getSourceDocument({} as Db, { userId: "user-1", documentId: "eli:../etc" }),
    ).resolves.toMatchObject({ ok: false, kind: "not_found" });
    mocks.getEliAct.mockResolvedValueOnce(null);
    await expect(
      getSourceDocument({} as Db, { userId: "user-1", documentId: "eli:DU/2026/99999" }),
    ).resolves.toMatchObject({ ok: false, kind: "not_found" });
    expect(mocks.getEliActText).not.toHaveBeenCalled();
  });
});
