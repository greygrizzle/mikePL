import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../supabase";

const mocks = vi.hoisted(() => ({
  getSaosJudgment: vi.fn(),
  searchSaosJudgments: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("../../saos", async (original) => ({
  ...(await original<typeof import("../../saos")>()),
  getSaosJudgment: mocks.getSaosJudgment,
  searchSaosJudgments: mocks.searchSaosJudgments,
}));
vi.mock("../../observability/sentry", () => ({ reportError: mocks.reportError }));

import {
  SAOS_CONNECTOR_ID,
  SAOS_SYSTEM_PROMPT,
  SAOS_TEXT_PREVIEW_CHARS,
  SAOS_TOOL_NAMES,
  SAOS_TOOLS,
  buildSaosTools,
  executeSaosToolCall,
  hasSaosTools,
  isSaosTool,
  removeSaos,
  saosConnectorStatus,
  setSaosEnabled,
} from "../saos";
import { buildDziennikUstawTools } from "../dziennikUstaw";
import { SAOS_API_BASE, SaosError, type SaosJudgment } from "../../saos";
import { legalSourceDb } from "./legalSourceDb";

function fakeDb(
  rows: Parameters<typeof legalSourceDb>[1] = [],
  failure?: { code: string },
): Db {
  return legalSourceDb("saos", rows, failure);
}

const personal = { userId: "user-1", orgId: null };
const org = { userId: "user-1", orgId: "org-1" };

function judgment(overrides: Partial<SaosJudgment> = {}): SaosJudgment {
  return {
    id: 31345,
    case_numbers: ["I ACa 772/13"],
    court_type: "COMMON",
    court: "Sąd Apelacyjny w Łodzi",
    division: "I Wydział Cywilny",
    judgment_type: "SENTENCE",
    form: "wyrok",
    judgment_date: "2013-12-04",
    judges: [],
    keywords: ["zadośćuczynienie"],
    url: "https://www.saos.org.pl/judgments/31345",
    legal_bases: ["art. 448 k.c."],
    referenced_regulations: [],
    referenced_court_cases: [],
    lower_court_judgments: [],
    decision: null,
    summary: null,
    means_of_appeal: null,
    judgment_result: null,
    dissenting_opinions: [],
    source: { code: "COMMON_COURT", url: null, publication_date: "2014-01-22" },
    text: "WYROK\n\nSąd Apelacyjny w Łodzi oddala apelację.",
    text_format: "html",
    ...overrides,
  };
}

describe("SAOS connection", () => {
  it("is offered in Discover until added, then switched per workspace", async () => {
    const db = fakeDb();
    expect(await saosConnectorStatus(personal, db)).toEqual({ installed: false, enabled: false });
    expect(await setSaosEnabled(personal, true, db)).toEqual({ installed: true, enabled: true });
    expect(await saosConnectorStatus(org, db)).toEqual({ installed: false, enabled: false });
    expect(await setSaosEnabled(personal, false, db)).toEqual({ installed: true, enabled: false });
    expect(await removeSaos(personal, db)).toEqual({ installed: false, enabled: false });
  });

  it("keeps its switch apart from Dziennik Ustaw's", async () => {
    const db = fakeDb([{ user_id: "user-1", org_id: null, source: "dziennik_ustaw", enabled: true }]);
    expect(await buildSaosTools(personal, db)).toEqual([]);
    expect((await buildDziennikUstawTools(personal, db)).length).toBeGreaterThan(0);
    await setSaosEnabled(personal, true, db);
    expect(await buildSaosTools(personal, db)).toBe(SAOS_TOOLS);
    await removeSaos(personal, db);
    expect((await buildDziennikUstawTools(personal, db)).length).toBeGreaterThan(0);
  });

  it("offers nothing, without reporting, on a database that predates the table", async () => {
    mocks.reportError.mockReset();
    expect(await buildSaosTools(personal, fakeDb([], { code: "PGRST205" }))).toEqual([]);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("names every tool with the connector's prefix and puts its rules in the prompt", () => {
    for (const tool of SAOS_TOOLS) {
      expect(isSaosTool(tool.function.name)).toBe(true);
      expect(SAOS_SYSTEM_PROMPT).toContain(tool.function.name);
    }
    expect(hasSaosTools(SAOS_TOOLS)).toBe(true);
    expect(hasSaosTools([])).toBe(false);
    expect(isSaosTool("mcp_saos_read_judgment")).toBe(false);
  });
});

describe("SAOS tool calls", () => {
  const db = () => fakeDb([{ user_id: "user-1", org_id: null, enabled: true }]);

  beforeEach(() => {
    mocks.getSaosJudgment.mockReset();
    mocks.searchSaosJudgments.mockReset();
    mocks.reportError.mockReset();
  });

  it("refuses to run while the connector is off", async () => {
    const result = await executeSaosToolCall(
      personal,
      SAOS_TOOL_NAMES.readJudgment,
      { judgment_id: 31345 },
      fakeDb([{ user_id: "user-1", org_id: null, enabled: false }]),
    );
    expect(result.event).toMatchObject({ status: "error", connector_name: "SAOS", tool_name: "read_judgment" });
    expect(JSON.parse(result.content).error).toContain("turned off");
    expect(mocks.getSaosJudgment).not.toHaveBeenCalled();
  });

  it("searches with the model's arguments mapped onto the client's", async () => {
    mocks.searchSaosJudgments.mockResolvedValueOnce({
      total: 1,
      page: 0,
      page_size: 10,
      results: [{ ...judgment(), excerpt: "oddala apelację" }],
    });
    const result = await executeSaosToolCall(
      personal,
      SAOS_TOOL_NAMES.searchJudgments,
      {
        query: "zadośćuczynienie",
        court_type: "common",
        judgment_types: ["SENTENCE"],
        keywords: ["dobra osobiste", 7],
        sort: "date_desc",
        limit: 5,
      },
      db(),
    );
    expect(mocks.searchSaosJudgments).toHaveBeenCalledWith(
      expect.objectContaining({
        query: "zadośćuczynienie",
        courtType: "COMMON",
        judgmentTypes: ["SENTENCE"],
        keywords: ["dobra osobiste"],
        sort: "date_desc",
        limit: 5,
      }),
      undefined,
    );
    const content = JSON.parse(result.content);
    expect(content).toMatchObject({ ok: true, total: 1, returned: 1 });
    expect(content.judgments[0].citation).toBe(
      "Sąd Apelacyjny w Łodzi, wyrok z 2013-12-04, I ACa 772/13",
    );
    expect(result.event).toMatchObject({ status: "ok", connector_id: SAOS_CONNECTOR_ID, tool_title: "Search judgments" });
  });

  it("asks for a criterion and rejects unknown enum values", async () => {
    let result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.searchJudgments, {}, db());
    expect(JSON.parse(result.content).error).toContain("at least one");
    result = await executeSaosToolCall(
      personal,
      SAOS_TOOL_NAMES.searchJudgments,
      { query: "x", court_type: "ADMIN" },
      db(),
    );
    expect(JSON.parse(result.content).error).toContain("court_type must be one of");
    expect(mocks.searchSaosJudgments).not.toHaveBeenCalled();
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("reads a judgment, appends dissenting opinions and records the call for the source provider", async () => {
    mocks.getSaosJudgment.mockResolvedValueOnce(
      judgment({ dissenting_opinions: [{ authors: ["Jan Kowalski"], text: "Nie zgadzam się." }] }),
    );
    const result = await executeSaosToolCall(
      personal,
      SAOS_TOOL_NAMES.readJudgment,
      { judgment_id: "31345" },
      db(),
    );
    const text = "WYROK\n\nSąd Apelacyjny w Łodzi oddala apelację.\n\nZDANIE ODRĘBNE (Jan Kowalski)\n\nNie zgadzam się.";
    expect(mocks.getSaosJudgment).toHaveBeenCalledWith(31345, undefined);
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, text, text_chars: text.length });
    expect(result.call).toMatchObject({
      connectorId: SAOS_CONNECTOR_ID,
      serverUrl: SAOS_API_BASE,
      toolName: SAOS_TOOL_NAMES.readJudgment,
      result: { judgment: { id: 31345, citation: "Sąd Apelacyjny w Łodzi, wyrok z 2013-12-04, I ACa 772/13" }, text },
    });
    expect((result.call?.result as { judgment: object }).judgment).not.toHaveProperty("text");
  });

  it("hands the model a preview of a long judgment", async () => {
    mocks.getSaosJudgment.mockResolvedValueOnce(judgment({ text: "x".repeat(SAOS_TEXT_PREVIEW_CHARS + 10) }));
    const result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.readJudgment, { judgment_id: 1 }, db());
    expect(result.truncated).toBe(true);
    expect(JSON.parse(result.content).text).toHaveLength(SAOS_TEXT_PREVIEW_CHARS);
    expect((result.call?.result as { text: string }).text).toHaveLength(SAOS_TEXT_PREVIEW_CHARS + 10);
  });

  it("returns failures to the model, reporting only unexpected ones", async () => {
    let result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.readJudgment, { judgment_id: "abc" }, db());
    expect(JSON.parse(result.content).error).toContain("judgment_id");
    mocks.getSaosJudgment.mockResolvedValueOnce(null);
    result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.readJudgment, { judgment_id: 5 }, db());
    expect(JSON.parse(result.content).error).toContain("no judgment with id 5");
    expect(mocks.reportError).not.toHaveBeenCalled();

    mocks.getSaosJudgment.mockRejectedValueOnce(new SaosError("The SAOS API answered with status 503. Try again later.", { status: 503 }));
    result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.readJudgment, { judgment_id: 5 }, db());
    expect(JSON.parse(result.content).error).toContain("503");
    expect(mocks.reportError).toHaveBeenCalledTimes(1);

    mocks.getSaosJudgment.mockRejectedValueOnce(new Error("secret internals"));
    result = await executeSaosToolCall(personal, SAOS_TOOL_NAMES.readJudgment, { judgment_id: 5 }, db());
    expect(JSON.parse(result.content).error).toBe("The SAOS call failed. Try again.");
  });

  it("does not report a stopped turn", async () => {
    const controller = new AbortController();
    mocks.getSaosJudgment.mockImplementationOnce(async () => {
      controller.abort();
      throw new Error("aborted");
    });
    const result = await executeSaosToolCall(
      personal,
      SAOS_TOOL_NAMES.readJudgment,
      { judgment_id: 5 },
      db(),
      controller.signal,
    );
    expect(JSON.parse(result.content).error).toBe("The SAOS call was stopped.");
    expect(mocks.reportError).not.toHaveBeenCalled();
  });
});
