import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const lib = vi.hoisted(() => ({
  readKrsExtract: vi.fn(),
  checkVatWhitelist: vi.fn(),
}));

vi.mock("../../../../lib/polishLaw", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../lib/polishLaw")>()),
  ...lib,
}));

import { PolishLawSourceError } from "../../../../lib/polishLaw";
import { isPolishRegistryTool, POLISH_REGISTRY_TOOLS, runPolishRegistryTool } from "./polishRegistryTools";

const run = async (name: string, args: Record<string, unknown>) =>
  JSON.parse(await runPolishRegistryTool(name, args)) as Record<string, unknown>;

beforeEach(() => {
  for (const mock of Object.values(lib)) mock.mockReset();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("pl_registry tools", () => {
  it("are all named pl_registry_", () => {
    expect(POLISH_REGISTRY_TOOLS.every((tool) => isPolishRegistryTool(tool.function.name))).toBe(true);
    expect(POLISH_REGISTRY_TOOLS.every((tool) => tool.function.name.startsWith("pl_registry_"))).toBe(true);
  });

  it("read a KRS extract, now or on a past day", async () => {
    lib.readKrsExtract.mockResolvedValue({ found: true, state: "current", name: "X" });
    await run("pl_registry_krs", { krs: "KRS 19193" });
    expect(lib.readKrsExtract).toHaveBeenCalledWith("0000019193", { register: undefined, asOf: undefined }, expect.anything());
    await run("pl_registry_krs", { krs: "0000019193", as_of: "2024-05-01", register: "P" });
    expect(lib.readKrsExtract).toHaveBeenLastCalledWith("0000019193", { register: "P", asOf: "2024-05-01" }, expect.anything());
  });

  it("explain a number the register does not hold", async () => {
    lib.readKrsExtract.mockResolvedValue({ found: false, krs: "0000999999", register: null });
    expect(await run("pl_registry_krs", { krs: "999999" })).toMatchObject({
      found: false,
      note: expect.stringContaining("No entity with this number"),
    });
  });

  it("check an account against a payee when given both", async () => {
    lib.checkVatWhitelist.mockResolvedValue({ kind: "account_check", account_assigned: true });
    await run("pl_registry_vat_whitelist", {
      nip: "526-025-09-95",
      bank_account: "PL61 1090 1014 0000 0712 1981 2874",
      date: "2026-12-01",
    });
    expect(lib.checkVatWhitelist).toHaveBeenCalledWith(
      { nip: "5260250995", bankAccount: "61109010140000071219812874", date: "2026-12-01" },
      expect.anything(),
    );
  });

  it("look a taxpayer up by REGON or account, and say when none matches", async () => {
    lib.checkVatWhitelist.mockResolvedValue({ kind: "search", subjects: [], request_id: "r" });
    expect(await run("pl_registry_vat_whitelist", { regon: "123456785" })).toMatchObject({
      request_id: "r",
      note: expect.stringContaining("No taxpayer"),
    });
    expect(lib.checkVatWhitelist).toHaveBeenLastCalledWith({ regon: "123456785", date: undefined }, expect.anything());
    await run("pl_registry_vat_whitelist", { bank_account: "61109010140000071219812874" });
    expect(lib.checkVatWhitelist).toHaveBeenLastCalledWith(
      { bankAccount: "61109010140000071219812874", date: undefined },
      expect.anything(),
    );
  });

  it("refuse unusable input without calling the register", async () => {
    expect(await run("pl_registry_krs", {})).toHaveProperty("error");
    expect(await run("pl_registry_krs", { krs: "[KRS_1]" })).toHaveProperty("error");
    expect(await run("pl_registry_krs", { krs: "19193", as_of: "2026-12-07" })).toMatchObject({
      error: expect.stringContaining("future"),
    });
    expect(await run("pl_registry_krs", { krs: "19193", as_of: "1.05.2024" })).toHaveProperty("error");
    expect(await run("pl_registry_vat_whitelist", {})).toHaveProperty("error");
    expect(await run("pl_registry_vat_whitelist", { nip: "5260250994" })).toMatchObject({
      error: expect.stringContaining("check digit"),
    });
    expect(await run("pl_registry_vat_whitelist", { nip: "5260250995", bank_account: "123" })).toHaveProperty("error");
    expect(lib.readKrsExtract).not.toHaveBeenCalled();
    expect(lib.checkVatWhitelist).not.toHaveBeenCalled();
  });

  it("say which register could not be checked and where the user can check it", async () => {
    lib.checkVatWhitelist.mockRejectedValue(new PolishLawSourceError("vat_whitelist", 200, { blocked: true }));
    const blocked = await run("pl_registry_vat_whitelist", { nip: "5260250995" });
    expect(blocked.error).toContain("The VAT white list refused this server's request");
    expect(blocked.error).toContain("https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka");

    lib.readKrsExtract.mockRejectedValue(new PolishLawSourceError("krs", 503));
    const down = await run("pl_registry_krs", { krs: "19193" });
    expect(down.error).toContain("The KRS register could not be reached");
    expect(down.error).toContain("https://wyszukiwarka-krs.ms.gov.pl/");
  });

  it("rethrow unexpected failures", async () => {
    lib.readKrsExtract.mockRejectedValue(new TypeError("bug"));
    await expect(runPolishRegistryTool("pl_registry_krs", { krs: "19193" })).rejects.toThrow("bug");
  });
});
