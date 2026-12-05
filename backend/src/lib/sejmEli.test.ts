import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  guardedFetch: vi.fn(),
  extractPdfTextForModel: vi.fn(),
}));
vi.mock("./mcp/client", () => ({ guardedFetch: mocks.guardedFetch }));
vi.mock("./pdfText", () => ({ extractPdfTextForModel: mocks.extractPdfTextForModel }));

import {
  SEJM_ELI_API_BASE,
  SejmEliError,
  clearEliTextCache,
  compareEli,
  eliHtmlToText,
  getEliAct,
  getEliActText,
  parseEliReference,
  searchEliActs,
} from "./sejmEli";

const ACT = {
  address: "WDU19640160093",
  displayAddress: "Dz.U. 1964 nr 16 poz. 93",
  pos: 93,
  publisher: "DU",
  year: 1964,
  title: "Ustawa z dnia 23 kwietnia 1964 r. - Kodeks cywilny.",
  type: "Ustawa",
  status: "akt posiada tekst jednolity",
  inForce: "IN_FORCE",
  announcementDate: "1964-04-23",
  promulgation: "1964-05-18",
  entryIntoForce: "1965-01-01",
  textHTML: true,
  textPDF: true,
  keywords: ["kodeks cywilny"],
  releasedBy: ["SEJM"],
  references: {
    "Inf. o tekście jednolitym": [{ id: "DU/2024/1061" }, { id: "DU/2026/795" }, { id: "DU/2025/1071" }],
    "Akty zmieniające": [{ id: "DU/2026/507", date: "2028-11-01" }, { id: "not an act" }],
  },
};

const ISAP_HTML = `<!DOCTYPE html><html><body>
<h1><span class="head-type">Ustawa</span><span class="head-date">z dnia 23 kwietnia 1964&nbsp;r.</span><span class="head-title">Kodeks cywilny</span></h1>
<div id="toc"><h2>Spis treści</h2><ul><li>Księga pierwsza</li></ul></div>
<div class="unit unit_titl pro-text with-title"><h3>Tytuł I</h3><div class="unit-inner">
  <div class="unit unit_arti pro-text false"><h3 CLASS="pro-none"><B>Art.&nbsp;1.</B></h3><div class="unit-inner">
    <div class="unit unit_para pro-text false"><h3><B>§&nbsp;1.</B></h3><div class="unit-inner">
      <div data-template="xText" CLASS="pro-text">Kodeks niniejszy reguluje
        stosunki cywilnoprawne.</div></div></div>
    <div class="unit unit_para pro-text false"><h3><B>§&nbsp;2.</B></h3><div class="unit-inner">
      <div data-template="xText" CLASS="pro-text">Drugi paragraf.</div></div></div>
  </div></div>
  <div class="unit unit_arti pro-text false"><h3><B>Art.&nbsp;449<sup>1</sup>.</B></h3><div class="unit-inner">
    <div data-template="xText">Odpowiedzialność za produkt.</div></div></div>
  <span class="hidden">Treść ustawy</span>
</div></div>
</body></html>`;

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("parseEliReference", () => {
  it.each([
    ["DU/2024/1061", { publisher: "DU", year: 2024, position: 1061 }],
    ["du/2024/1061", { publisher: "DU", year: 2024, position: 1061 }],
    ["eli/MP/2023/15", { publisher: "MP", year: 2023, position: 15 }],
    ["Dz.U. 2024 poz. 1061", { publisher: "DU", year: 2024, position: 1061 }],
    ["Dz. U. z 2024 r. poz. 1061", { publisher: "DU", year: 2024, position: 1061 }],
    ["Dz. U. z 1964 r. Nr 16, poz. 93", { publisher: "DU", year: 1964, position: 93 }],
    ["Dz.U. 1964 nr 16 poz. 93", { publisher: "DU", year: 1964, position: 93 }],
    ["M.P. 2023 poz. 15", { publisher: "MP", year: 2023, position: 15 }],
  ])("reads %s", (value, expected) => {
    expect(parseEliReference(value)).toEqual(expected);
  });

  it.each(["", "DU/24/1", "XX/2024/1", "DU/2024/0", "DU/2024/1061/text.html", "../DU/2024/1", 42, null])(
    "refuses %s",
    (value) => {
      expect(parseEliReference(value)).toBeNull();
    },
  );

  it("orders acts by publisher, year and position", () => {
    expect(["DU/2026/795", "DU/2024/1061", "DU/2026/10"].sort(compareEli)).toEqual([
      "DU/2024/1061",
      "DU/2026/10",
      "DU/2026/795",
    ]);
  });
});

describe("eliHtmlToText", () => {
  it("keeps unit labels on the line of the text they number and drops the table of contents", async () => {
    const text = await eliHtmlToText(ISAP_HTML);
    expect(text).toContain("Ustawa z dnia 23 kwietnia 1964 r. Kodeks cywilny");
    expect(text).toContain("Tytuł I");
    expect(text).toContain("Art. 1. § 1. Kodeks niniejszy reguluje stosunki cywilnoprawne.");
    expect(text).toContain("§ 2. Drugi paragraf.");
    expect(text).toContain("Art. 449¹. Odpowiedzialność za produkt.");
    expect(text).not.toContain("Spis treści");
    expect(text).not.toContain("Treść ustawy");
  });
});

describe("Sejm ELI requests", () => {
  beforeEach(() => {
    mocks.guardedFetch.mockReset();
    mocks.extractPdfTextForModel.mockReset();
    clearEliTextCache();
  });

  it("reads an act's details with its related acts newest first", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(jsonResponse(ACT));
    const act = await getEliAct({ publisher: "DU", year: 1964, position: 93 });
    expect(mocks.guardedFetch.mock.calls[0][0]).toBe(`${SEJM_ELI_API_BASE}/acts/DU/1964/93`);
    expect(act).toMatchObject({
      eli: "DU/1964/93",
      citation: "Dz.U. 1964 nr 16 poz. 93",
      in_force: "IN_FORCE",
      isap_url: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU19640160093",
    });
    expect(act?.references["Inf. o tekście jednolitym"]).toEqual({
      total: 3,
      acts: [{ eli: "DU/2026/795" }, { eli: "DU/2025/1071" }, { eli: "DU/2024/1061" }],
    });
    expect(act?.references["Akty zmieniające"]).toEqual({
      total: 1,
      acts: [{ eli: "DU/2026/507", date: "2028-11-01" }],
    });
  });

  it("answers null for a position the journal does not have", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(new Response("", { status: 404 }));
    await expect(getEliAct({ publisher: "DU", year: 2024, position: 99999 })).resolves.toBeNull();
  });

  it("names the status of a failed request without its body", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(new Response("upstream secret", { status: 503 }));
    const error = await getEliAct({ publisher: "DU", year: 2024, position: 1 }).catch((e) => e);
    expect(error).toBeInstanceOf(SejmEliError);
    expect(error.status).toBe(503);
    expect(error.message).not.toContain("upstream secret");
  });

  it("searches with the given criteria, most recently changed first", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(
      jsonResponse({ totalCount: 61, items: [ACT, { title: "no address" }] }),
    );
    const result = await searchEliActs({
      title: "kodeks cywilny",
      keywords: ["prawo, cywilne"],
      inForce: true,
      limit: 500,
      dateFrom: "2020-01-01",
      dateTo: "not a date",
    });
    const url = new URL(mocks.guardedFetch.mock.calls[0][0]);
    expect(url.pathname).toBe("/eli/acts/search");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      publisher: "DU",
      title: "kodeks cywilny",
      keyword: "prawo  cywilne",
      inForce: "1",
      dateFrom: "2020-01-01",
      limit: "50",
      sortBy: "change",
      sortDir: "desc",
    });
    expect(result.total).toBe(61);
    expect(result.acts.map((act) => act.eli)).toEqual(["DU/1964/93"]);
  });

  it("prefers the act's HTML text and caches it", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(new Response(ISAP_HTML, { status: 200 }));
    const ref = { publisher: "DU" as const, year: 1964, position: 93 };
    const first = await getEliActText(ref, { html: true, pdf: true });
    const second = await getEliActText(ref, { html: true, pdf: true });
    expect(first?.format).toBe("html");
    expect(second).toBe(first);
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
    expect(mocks.extractPdfTextForModel).not.toHaveBeenCalled();
  });

  it("reads the PDF's text when the act has no HTML", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(
      new Response(new Uint8Array([37, 80, 68, 70]), { status: 200 }),
    );
    mocks.extractPdfTextForModel.mockResolvedValueOnce("  Art. 1. Tekst jednolity.  ");
    const text = await getEliActText(
      { publisher: "DU", year: 2026, position: 795 },
      { html: false, pdf: true },
    );
    expect(mocks.guardedFetch.mock.calls[0][0]).toBe(`${SEJM_ELI_API_BASE}/acts/DU/2026/795/text.pdf`);
    expect(text).toEqual({ text: "Art. 1. Tekst jednolity.", format: "pdf" });
  });

  it("answers null for an act without a published text", async () => {
    await expect(
      getEliActText({ publisher: "DU", year: 1950, position: 1 }, { html: false, pdf: false }),
    ).resolves.toBeNull();
    expect(mocks.guardedFetch).not.toHaveBeenCalled();
  });

  it("refuses a body larger than its cap", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(
      new Response("x", { status: 200, headers: { "content-length": String(500 * 1024 * 1024) } }),
    );
    await expect(
      getEliActText({ publisher: "DU", year: 2026, position: 1 }, { html: false, pdf: true }),
    ).rejects.toBeInstanceOf(SejmEliError);
  });
});
