import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "../../supabase";

const mocks = vi.hoisted(() => ({
  getEliAct: vi.fn(),
  getEliActText: vi.fn(),
  searchEliActs: vi.fn(),
  reportError: vi.fn(),
}));
vi.mock("../../sejmEli", async (original) => ({
  ...(await original<typeof import("../../sejmEli")>()),
  getEliAct: mocks.getEliAct,
  getEliActText: mocks.getEliActText,
  searchEliActs: mocks.searchEliActs,
}));
vi.mock("../../observability/sentry", () => ({ reportError: mocks.reportError }));

import {
  DZIENNIK_USTAW_CONNECTOR_ID,
  DZIENNIK_USTAW_SYSTEM_PROMPT,
  DZIENNIK_USTAW_TEXT_PREVIEW_CHARS,
  DZIENNIK_USTAW_TOOL_NAMES,
  DZIENNIK_USTAW_TOOLS,
  buildDziennikUstawTools,
  dziennikUstawConnectorStatus,
  executeDziennikUstawToolCall,
  hasDziennikUstawTools,
  isDziennikUstawTool,
  removeDziennikUstaw,
  setDziennikUstawEnabled,
} from "../dziennikUstaw";
import { SEJM_ELI_API_BASE, SejmEliError, type EliActDetails } from "../../sejmEli";

type Row = { user_id: string; org_id: string | null; enabled: boolean };

/** Just enough of supabase-js for the connection table. */
function fakeDb(rows: Row[] = [], failure?: { code: string }) {
  const filtersOf = () => {
    const filters: ((row: Row) => boolean)[] = [];
    const chain = {
      eq(column: keyof Row, value: unknown) {
        filters.push((row) => row[column] === value);
        return chain;
      },
      filter(column: keyof Row, op: "eq" | "is", value: unknown) {
        filters.push((row) => (op === "is" ? row[column] === null : row[column] === value));
        return chain;
      },
      matches: (row: Row) => filters.every((filter) => filter(row)),
    };
    return chain;
  };
  const db = {
    from(table: string) {
      expect(table).toBe("user_dziennik_ustaw_connections");
      return {
        select() {
          const chain = filtersOf();
          return Object.assign(chain, {
            maybeSingle: async () =>
              failure
                ? { data: null, error: failure }
                : { data: rows.find(chain.matches) ?? null, error: null },
          });
        },
        async upsert(row: Row) {
          const existing = rows.find(
            (item) => item.user_id === row.user_id && item.org_id === row.org_id,
          );
          if (existing) existing.enabled = row.enabled;
          else rows.push({ user_id: row.user_id, org_id: row.org_id, enabled: row.enabled });
          return { error: null };
        },
        delete() {
          const chain = filtersOf();
          return Object.assign(chain, {
            then(resolve: (value: { error: null }) => void) {
              for (let i = rows.length - 1; i >= 0; i--) if (chain.matches(rows[i])) rows.splice(i, 1);
              resolve({ error: null });
            },
          });
        },
      };
    },
  };
  return db as unknown as Db;
}

const personal = { userId: "user-1", orgId: null };
const org = { userId: "user-1", orgId: "org-1" };

function act(overrides: Partial<EliActDetails> = {}): EliActDetails {
  return {
    eli: "DU/1964/93",
    citation: "Dz.U. 1964 nr 16 poz. 93",
    title: "Ustawa z dnia 23 kwietnia 1964 r. - Kodeks cywilny.",
    type: "Ustawa",
    status: "akt posiada tekst jednolity",
    in_force: "IN_FORCE",
    announcement_date: "1964-04-23",
    promulgation_date: "1964-05-18",
    entry_into_force: "1965-01-01",
    valid_from: "1965-01-01",
    repeal_date: null,
    legal_status_date: null,
    has_html_text: true,
    has_pdf_text: true,
    isap_url: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19640160093",
    keywords: [],
    released_by: [],
    references: {},
    ...overrides,
  };
}

describe("Dziennik Ustaw connection", () => {
  it("is offered in Discover until added, then switched per workspace", async () => {
    const db = fakeDb();
    expect(await dziennikUstawConnectorStatus(personal, db)).toEqual({ installed: false, enabled: false });
    expect(await setDziennikUstawEnabled(personal, true, db)).toEqual({ installed: true, enabled: true });
    expect(await dziennikUstawConnectorStatus(org, db)).toEqual({ installed: false, enabled: false });
    expect(await setDziennikUstawEnabled(personal, false, db)).toEqual({ installed: true, enabled: false });
    expect(await removeDziennikUstaw(personal, db)).toEqual({ installed: false, enabled: false });
    expect(await dziennikUstawConnectorStatus(personal, db)).toEqual({ installed: false, enabled: false });
  });

  it("gives a conversation the tools only where the connector is on", async () => {
    const db = fakeDb([
      { user_id: "user-1", org_id: null, enabled: true },
      { user_id: "user-1", org_id: "org-1", enabled: false },
    ]);
    const tools = await buildDziennikUstawTools(personal, db);
    expect(tools).toBe(DZIENNIK_USTAW_TOOLS);
    expect(hasDziennikUstawTools(tools)).toBe(true);
    expect(await buildDziennikUstawTools(org, db)).toEqual([]);
    expect(await buildDziennikUstawTools({ userId: "user-2", orgId: null }, db)).toEqual([]);
  });

  it("offers nothing, without reporting, on a database that predates the table", async () => {
    mocks.reportError.mockReset();
    expect(await buildDziennikUstawTools(personal, fakeDb([], { code: "PGRST205" }))).toEqual([]);
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("names every tool with the connector's prefix and puts its rules in the prompt", () => {
    for (const tool of DZIENNIK_USTAW_TOOLS) {
      expect(isDziennikUstawTool(tool.function.name)).toBe(true);
      expect(DZIENNIK_USTAW_SYSTEM_PROMPT).toContain(tool.function.name);
    }
    expect(isDziennikUstawTool("mcp_dziennik_ustaw_read_act")).toBe(false);
  });
});

describe("Dziennik Ustaw tool calls", () => {
  const db = () => fakeDb([{ user_id: "user-1", org_id: null, enabled: true }]);

  beforeEach(() => {
    mocks.getEliAct.mockReset();
    mocks.getEliActText.mockReset();
    mocks.searchEliActs.mockReset();
    mocks.reportError.mockReset();
  });

  it("refuses to run while the connector is off", async () => {
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.getAct,
      { act: "DU/1964/93" },
      fakeDb([{ user_id: "user-1", org_id: null, enabled: false }]),
    );
    expect(result.event).toMatchObject({ status: "error", connector_name: "Dziennik Ustaw", tool_name: "get_act" });
    expect(JSON.parse(result.content).error).toContain("turned off");
    expect(mocks.getEliAct).not.toHaveBeenCalled();
  });

  it("asks for a usable act address", async () => {
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.readAct,
      { act: "Kodeks cywilny" },
      db(),
    );
    expect(JSON.parse(result.content)).toEqual({
      ok: false,
      error: expect.stringContaining("ELI address"),
    });
    expect(mocks.reportError).not.toHaveBeenCalled();
  });

  it("searches with the model's criteria", async () => {
    mocks.searchEliActs.mockResolvedValueOnce({ total: 1, offset: 0, acts: [act()] });
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.searchActs,
      { title: " kodeks cywilny ", publisher: "du", in_force: true, limit: 5 },
      db(),
    );
    expect(mocks.searchEliActs).toHaveBeenCalledWith(
      expect.objectContaining({ title: "kodeks cywilny", publisher: "DU", inForce: true, limit: 5 }),
      undefined,
    );
    expect(JSON.parse(result.content)).toMatchObject({ ok: true, total: 1, returned: 1 });
    expect(result.event.status).toBe("ok");
  });

  it("refuses a search without any criterion", async () => {
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.searchActs,
      { in_force: true },
      db(),
    );
    expect(result.event.status).toBe("error");
    expect(mocks.searchEliActs).not.toHaveBeenCalled();
  });

  it("names the latest consolidated text and the amendments taking effect after it", async () => {
    mocks.getEliAct
      .mockResolvedValueOnce(
        act({
          references: {
            "Inf. o tekście jednolitym": {
              total: 2,
              acts: [{ eli: "DU/2025/1071" }, { eli: "DU/2026/795" }],
            },
            "Akty zmieniające": {
              total: 3,
              acts: [
                { eli: "DU/2026/507", date: "2028-11-01" },
                { eli: "DU/2026/600", date: "2026-07-01" },
                { eli: "DU/2026/184", date: "2026-05-19" },
              ],
            },
          },
        }),
      )
      .mockResolvedValueOnce(
        act({
          eli: "DU/2026/795",
          citation: "Dz.U. 2026 poz. 795",
          title: "Obwieszczenie ... jednolitego tekstu ustawy - Kodeks cywilny",
          legal_status_date: "2026-05-19",
          has_html_text: false,
        }),
      );
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.getAct,
      { act: "Dz. U. z 1964 r. Nr 16, poz. 93" },
      db(),
    );
    expect(mocks.getEliAct.mock.calls.map((call) => call[0])).toEqual([
      { publisher: "DU", year: 1964, position: 93 },
      { publisher: "DU", year: 2026, position: 795 },
    ]);
    const content = JSON.parse(result.content);
    expect(content.latest_consolidated_text).toMatchObject({
      eli: "DU/2026/795",
      legal_status_date: "2026-05-19",
      has_text: true,
    });
    expect(content.amendments_effective_after_consolidated_text).toEqual([
      { eli: "DU/2026/600", date: "2026-07-01" },
      { eli: "DU/2026/507", date: "2028-11-01" },
    ]);
  });

  it("records the act's complete text and hands the model the first part", async () => {
    const text = `Art. 1. ${"x".repeat(DZIENNIK_USTAW_TEXT_PREVIEW_CHARS)} Art. 2. Koniec.`;
    mocks.getEliAct.mockResolvedValueOnce(act({ keywords: ["kodeks"], references: { a: { total: 0, acts: [] } } }));
    mocks.getEliActText.mockResolvedValueOnce({ text, format: "html" });
    const result = await executeDziennikUstawToolCall(
      personal,
      DZIENNIK_USTAW_TOOL_NAMES.readAct,
      { act: "DU/1964/93" },
      db(),
    );
    expect(result.truncated).toBe(true);
    expect(result.call).toMatchObject({
      connectorId: DZIENNIK_USTAW_CONNECTOR_ID,
      serverUrl: SEJM_ELI_API_BASE,
      toolName: DZIENNIK_USTAW_TOOL_NAMES.readAct,
      arguments: { act: "DU/1964/93" },
      result: { text, format: "html", act: expect.objectContaining({ eli: "DU/1964/93" }) },
    });
    expect((result.call?.result as { act: object }).act).not.toHaveProperty("references");
    const content = JSON.parse(result.content);
    expect(content.text).toHaveLength(DZIENNIK_USTAW_TEXT_PREVIEW_CHARS);
    expect(content.text_chars).toBe(text.length);
    // The original act of an act with consolidated texts is not current law.
    expect(content.wording_note).toContain("consolidated text");
  });

  it("tells the model about an API failure and reports server errors only", async () => {
    mocks.getEliAct.mockRejectedValueOnce(new SejmEliError("The Sejm ELI API answered with status 503. Try again later.", { status: 503 }));
    const failed = await executeDziennikUstawToolCall(personal, DZIENNIK_USTAW_TOOL_NAMES.getAct, { act: "DU/2024/1" }, db());
    expect(JSON.parse(failed.content).error).toContain("503");
    expect(mocks.reportError).toHaveBeenCalledTimes(1);

    mocks.getEliAct.mockRejectedValueOnce(new SejmEliError("rate limited", { status: 429 }));
    await executeDziennikUstawToolCall(personal, DZIENNIK_USTAW_TOOL_NAMES.getAct, { act: "DU/2024/1" }, db());
    expect(mocks.reportError).toHaveBeenCalledTimes(1);
  });
});
