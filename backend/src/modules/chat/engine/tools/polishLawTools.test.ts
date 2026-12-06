import { beforeEach, describe, expect, it, vi } from "vitest";

const lib = vi.hoisted(() => ({
  searchActs: vi.fn(),
  actStatus: vi.fn(),
  readAct: vi.fn(),
  searchJudgments: vi.fn(),
  readJudgment: vi.fn(),
}));

vi.mock("../../../../lib/polishLaw", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/polishLaw")>()),
  ...lib,
}));

import { PolishLawSourceError } from "../../../../lib/polishLaw";
import { POLISH_LAW_TOOLS, runPolishLawTool } from "./polishLawTools";

const run = async (name: string, args: Record<string, unknown>) =>
  JSON.parse(await runPolishLawTool(name, args)) as Record<string, unknown>;

beforeEach(() => {
  for (const mock of Object.values(lib)) mock.mockReset();
});

describe("pl_law tools", () => {
  it("are all named pl_law_", () => {
    expect(POLISH_LAW_TOOLS.every((tool) => tool.function.name.startsWith("pl_law_"))).toBe(true);
  });

  it("accept an act as a journal reference", async () => {
    lib.readAct.mockResolvedValue({ eli: "DU/2026/795", text_source: "published", articles: ["Art. 484. …"] });
    await run("pl_law_read_act", { act: "Dz.U. 2026 poz. 795", article: "484" });
    expect(lib.readAct).toHaveBeenCalledWith("DU/2026/795", { article: "484", find: undefined }, expect.anything());
  });

  it("say when an article is not in the text", async () => {
    lib.readAct.mockResolvedValue({ eli: "DU/1964/93", text_source: "unified", articles: [] });
    expect(await run("pl_law_read_act", { act: "DU/1964/93", article: "9999" })).toMatchObject({
      note: expect.stringContaining("No such article"),
    });
  });

  it("refuse unusable input without calling the service", async () => {
    expect(await run("pl_law_read_act", { act: "art. 415 k.c." })).toHaveProperty("error");
    expect(await run("pl_law_search_judgments", {})).toHaveProperty("error");
    expect(await run("pl_law_read_judgment", { id: "34" })).toHaveProperty("error");
    expect(lib.readAct).not.toHaveBeenCalled();
    expect(lib.searchJudgments).not.toHaveBeenCalled();
  });

  it("only pass valid dates and court types to SAOS", async () => {
    lib.searchJudgments.mockResolvedValue({ total: 0, judgments: [] });
    const result = await run("pl_law_search_judgments", {
      case_number: "III CZP 11/20",
      court_type: "MOON_COURT",
      date_from: "yesterday",
      date_to: "2020-12-31",
    });
    expect(lib.searchJudgments).toHaveBeenCalledWith(
      expect.objectContaining({ caseNumber: "III CZP 11/20", courtType: undefined, dateFrom: undefined, dateTo: "2020-12-31" }),
      expect.anything(),
    );
    // An empty result reminds the model what SAOS does not hold.
    expect(result.note).toMatch(/Supreme Court judgments only until mid-2016/);
  });

  it("tell the model which source could not be checked", async () => {
    lib.actStatus.mockRejectedValue(new PolishLawSourceError("eli", 503));
    expect(await run("pl_law_act_status", { act: "DU/1964/93" })).toEqual({
      error: "The Sejm's ELI database could not be reached or answered with an error. Say that this source could not be checked.",
    });
    lib.readJudgment.mockRejectedValue(new Error("bug"));
    await expect(runPolishLawTool("pl_law_read_judgment", { id: 1 })).rejects.toThrow("bug");
  });
});
