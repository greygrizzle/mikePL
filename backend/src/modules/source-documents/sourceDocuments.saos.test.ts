import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../lib/supabase";
import type { McpCallRecord } from "../../lib/mcpConnectors";

const mocks = vi.hoisted(() => ({ getSaosJudgment: vi.fn() }));
vi.mock("../../lib/saos", async (original) => ({
  ...(await original<typeof import("../../lib/saos")>()),
  getSaosJudgment: mocks.getSaosJudgment,
}));

import { SAOS_CONNECTOR_ID, SAOS_TOOL_NAMES } from "../../lib/integrations/saos";
import { SAOS_API_BASE } from "../../lib/saos";
import { extractSaosSource, parseSaosDocumentId, saosDocumentId } from "./sourceDocuments.saos";
import {
  externalSourceFromMcpCall,
  getSourceDocument,
  SOURCE_PROVIDERS,
  sourceProviderFor,
} from "./sourceDocuments.providers";

const judgment = {
  id: 31345,
  citation: "Sąd Apelacyjny w Łodzi, wyrok z 2013-12-04, I ACa 772/13",
  case_numbers: ["I ACa 772/13"],
  court_type: "COMMON",
  court: "Sąd Apelacyjny w Łodzi",
  division: "I Wydział Cywilny",
  judgment_type: "SENTENCE",
  form: "wyrok",
  judgment_date: "2013-12-04",
  judges: [],
  keywords: [],
  url: "https://www.saos.org.pl/judgments/31345",
  source: {
    code: "COMMON_COURT",
    url: "http://orzeczenia.ms.gov.pl/ncourt-api/judgement/details?id=152500000000503_I_ACa_000772_2013_Uz_2013-12-04_001",
    publication_date: "2014-01-22",
  },
};
const text = "Więź emocjonalna łącząca powodów z ich matką nie ma statusu dobra osobistego.";

function call(overrides: Partial<McpCallRecord> = {}): McpCallRecord {
  return {
    connectorId: SAOS_CONNECTOR_ID,
    serverUrl: SAOS_API_BASE,
    toolName: SAOS_TOOL_NAMES.readJudgment,
    arguments: { judgment_id: 31345 },
    result: { judgment, text },
    ...overrides,
  };
}

describe("SAOS source documents", () => {
  beforeEach(() => mocks.getSaosJudgment.mockReset());

  it("owns saos: ids, one canonical id per judgment", () => {
    expect(saosDocumentId(31345)).toBe("saos:31345");
    expect(parseSaosDocumentId("saos:31345")).toBe(31345);
    expect(parseSaosDocumentId("saos:031345")).toBeNull();
    expect(parseSaosDocumentId("saos:31345:text")).toBeNull();
    expect(sourceProviderFor("saos:31345")?.id).toBe("saos");
    expect(sourceProviderFor("saos:broken")?.id).toBe("saos");
    for (const id of ["saos:31345", "eli:DU/2026/795", "case:1", "mcp:c:2:uk:3:abc"]) {
      expect(SOURCE_PROVIDERS.filter((provider) => provider.ownsDocumentId(id))).toHaveLength(1);
    }
  });

  it("turns a read judgment into a citable source without its text in the panel document", () => {
    const source = externalSourceFromMcpCall(call());
    expect(source?.text).toBe(text);
    expect(source?.document).toMatchObject({
      document_id: "saos:31345",
      title: judgment.citation,
      type: "case",
      provider: "saos",
      quote_verification: "exact",
      actions: [
        { type: "link", url: "https://www.saos.org.pl/judgments/31345" },
        { type: "link", url: judgment.source.url },
      ],
    });
    expect(source?.document.metadata).toContainEqual({ label: "Date", value: "2013-12-04", format: "date" });
    expect(JSON.stringify(source?.document)).not.toContain("Więź emocjonalna");
  });

  it.each([
    ["an MCP server's call", { connectorId: "11111111-1111-1111-1111-111111111111" }],
    ["another server", { serverUrl: "https://example.com/api" }],
    ["another tool", { toolName: SAOS_TOOL_NAMES.searchJudgments }],
    ["a different judgment than requested", { arguments: { judgment_id: 31346 } }],
    ["an empty text", { result: { judgment, text: "  " } }],
    ["no judgment", { result: { text } }],
  ])("refuses %s", (_label, overrides) => {
    expect(extractSaosSource(call(overrides as Partial<McpCallRecord>))).toBeNull();
  });

  it("reads the judgment again from the public API when the source is opened", async () => {
    mocks.getSaosJudgment.mockResolvedValueOnce({
      ...judgment,
      text,
      text_format: "html",
      dissenting_opinions: [],
    });
    const result = await getSourceDocument({} as Db, { userId: "user-1", documentId: "saos:31345" });
    expect(mocks.getSaosJudgment).toHaveBeenCalledWith(31345);
    expect(result).toMatchObject({
      ok: true,
      document: {
        document_id: "saos:31345",
        provider: "saos",
        subdocuments: [{ document_id: "saos:31345:text", type: "html", text }],
      },
    });
  });

  it("answers not found for a malformed id or a missing judgment", async () => {
    await expect(
      getSourceDocument({} as Db, { userId: "user-1", documentId: "saos:../etc" }),
    ).resolves.toMatchObject({ ok: false, kind: "not_found" });
    expect(mocks.getSaosJudgment).not.toHaveBeenCalled();
    mocks.getSaosJudgment.mockResolvedValueOnce(null);
    await expect(
      getSourceDocument({} as Db, { userId: "user-1", documentId: "saos:999999" }),
    ).resolves.toMatchObject({ ok: false, kind: "not_found" });
  });
});
