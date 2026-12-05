import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ guardedFetch: vi.fn() }));
vi.mock("./mcp/client", () => ({ guardedFetch: mocks.guardedFetch }));

import {
  SAOS_API_BASE,
  SaosError,
  clearSaosJudgmentCache,
  getSaosJudgment,
  lawJournalEntryCode,
  parseSaosJudgmentId,
  saosCitation,
  saosExcerpt,
  saosTextToPlain,
  searchSaosJudgments,
} from "./saos";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const COMMON_ITEM = {
  id: 31345,
  courtType: "COMMON",
  courtCases: [{ caseNumber: "I ACa 772/13" }],
  judgmentType: "SENTENCE",
  judges: [
    { name: "Hanna Rojewska", function: null, specialRoles: ["REPORTING_JUDGE"] },
    { name: "Wiesława Kuberska", function: null, specialRoles: [] },
  ],
  textContent: "o <em>zadośćuczynienie</em> na skutek apelacji &amp; zażalenia",
  keywords: ["dobra osobiste", "zadośćuczynienie"],
  division: {
    id: 993,
    name: "I Wydział Cywilny",
    court: { id: 154, name: "Sąd Apelacyjny w Łodzi" },
  },
  judgmentDate: "2013-12-04",
};

const SUPREME_DETAIL = {
  id: 76275,
  courtType: "SUPREME",
  courtCases: [{ caseNumber: "I CSK 462/09" }],
  judgmentType: "DECISION",
  judgmentDate: "2010-03-25",
  judges: [{ name: "Mirosław Bączyk", specialRoles: ["PRESIDING_JUDGE"] }],
  source: {
    code: "SUPREME_COURT",
    judgmentUrl: "http://www.sn.pl/orzecznictwo/SitePages/Baza_orzeczen",
    publicationDate: "2013-08-27",
  },
  textContent: "Sygn. akt I CSK 462/09   \r\nPOSTANOWIENIE\n\n\n\nDnia 25 marca 2010 r.",
  legalBases: ["art. 875 k.c."],
  referencedRegulations: [
    { journalTitle: "Kodeks cywilny", journalNo: 16, journalYear: 1964, journalEntry: 93, text: "Kodeks cywilny (Dz. U. z 1964 r. Nr 16, poz. 93 - art. 875)" },
  ],
  referencedCourtCases: [{ caseNumber: "III CZP 32/11", judgmentIds: [95454, "bad"] }],
  keywords: [],
  judgmentForm: { name: "postanowienie SN" },
  personnelType: "THREE_PERSON",
  division: { id: 3, name: "Wydział I", chamber: { id: 2, name: "Izba Cywilna" } },
  chambers: [{ id: 2, name: "Izba Cywilna" }],
  dissentingOpinions: [{ authors: ["Zbigniew Kwaśniewski"], textContent: "<p>Nie zgadzam się.</p>" }],
};

describe("SAOS client", () => {
  beforeEach(() => {
    mocks.guardedFetch.mockReset();
    clearSaosJudgmentCache();
  });

  it("parses judgment ids strictly", () => {
    expect(parseSaosJudgmentId(31345)).toBe(31345);
    expect(parseSaosJudgmentId(" 31345 ")).toBe(31345);
    for (const value of [0, -1, 1.5, "31345abc", "../1", "", null, "0123"]) {
      expect(parseSaosJudgmentId(value)).toBeNull();
    }
  });

  it("reads a law journal entry from a plain code or a Dziennik Ustaw citation", () => {
    expect(lawJournalEntryCode("1964/93")).toBe("1964/93");
    expect(lawJournalEntryCode("Dz. U. z 1964 r. Nr 16, poz. 93")).toBe("1964/93");
    expect(lawJournalEntryCode("DU/2024/1061")).toBe("2024/1061");
    expect(lawJournalEntryCode("MP/2023/15")).toBeNull();
    expect(lawJournalEntryCode("kodeks")).toBeNull();
  });

  it("searches with the documented parameters and summarises each hit", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(
      jsonResponse({ items: [COMMON_ITEM, { id: "not a number" }], info: { totalResults: 596 } }),
    );
    const result = await searchSaosJudgments({
      query: "zadośćuczynienie",
      keywords: ["dobra osobiste", " "],
      judgmentTypes: ["SENTENCE", "RESOLUTION"],
      courtType: "COMMON",
      lawJournalEntry: "Dz. U. z 1964 r. Nr 16, poz. 93",
      dateFrom: "2010-01-01",
      sort: "most_cited",
      limit: 500,
      page: 2,
    });
    const url = new URL(mocks.guardedFetch.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe(`${SAOS_API_BASE}/search/judgments`);
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      all: "zadośćuczynienie",
      courtType: "COMMON",
      lawJournalEntryCode: "1964/93",
      judgmentDateFrom: "2010-01-01",
      sortingField: "REFERENCING_JUDGMENTS_COUNT",
      sortingDirection: "DESC",
      pageSize: "20",
      pageNumber: "2",
    });
    expect(url.searchParams.getAll("keywords")).toEqual(["dobra osobiste"]);
    expect(url.searchParams.getAll("judgmentTypes")).toEqual(["SENTENCE", "RESOLUTION"]);
    expect(result.total).toBe(596);
    expect(result.results).toEqual([
      {
        id: 31345,
        case_numbers: ["I ACa 772/13"],
        court_type: "COMMON",
        court: "Sąd Apelacyjny w Łodzi",
        division: "I Wydział Cywilny",
        judgment_type: "SENTENCE",
        form: "wyrok",
        judgment_date: "2013-12-04",
        judges: [
          { name: "Hanna Rojewska", roles: ["REPORTING_JUDGE"] },
          { name: "Wiesława Kuberska", roles: [] },
        ],
        keywords: ["dobra osobiste", "zadośćuczynienie"],
        url: "https://www.saos.org.pl/judgments/31345",
        excerpt: "o zadośćuczynienie na skutek apelacji & zażalenia",
      },
    ]);
  });

  it("drops impossible judgment dates", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(
      jsonResponse({ items: [{ ...COMMON_ITEM, judgmentDate: "3013-12-04" }], info: { totalResults: 1 } }),
    );
    const [hit] = (await searchSaosJudgments({ query: "x" })).results;
    expect(hit.judgment_date).toBeNull();
    expect(saosCitation(hit)).toBe("Sąd Apelacyjny w Łodzi, wyrok, I ACa 772/13");
  });

  it("refuses malformed dates and journal entries before calling the API", async () => {
    await expect(searchSaosJudgments({ query: "x", dateTo: "2020/01/01" })).rejects.toBeInstanceOf(SaosError);
    await expect(searchSaosJudgments({ lawJournalEntry: "MP/2023/15" })).rejects.toThrow(/law_journal_entry/);
    expect(mocks.guardedFetch).not.toHaveBeenCalled();
  });

  it("reads one judgment with its text, references and dissenting opinions, and caches it", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(jsonResponse({ links: [], data: SUPREME_DETAIL }));
    const judgment = await getSaosJudgment(76275);
    expect(mocks.guardedFetch.mock.calls[0][0]).toBe(`${SAOS_API_BASE}/judgments/76275`);
    expect(judgment).toMatchObject({
      id: 76275,
      court: "Sąd Najwyższy",
      division: "Izba Cywilna, Wydział I",
      form: "postanowienie SN",
      legal_bases: ["art. 875 k.c."],
      referenced_regulations: [
        { journal_year: 1964, journal_no: 16, journal_entry: 93 },
      ],
      referenced_court_cases: [{ case_number: "III CZP 32/11", judgment_ids: [95454] }],
      dissenting_opinions: [{ authors: ["Zbigniew Kwaśniewski"], text: "Nie zgadzam się." }],
      source: { code: "SUPREME_COURT", url: null, publication_date: "2013-08-27" },
      text: "Sygn. akt I CSK 462/09\nPOSTANOWIENIE\n\nDnia 25 marca 2010 r.",
      text_format: "text",
    });
    expect(saosCitation(judgment!)).toBe(
      "Sąd Najwyższy, postanowienie SN z 2010-03-25, I CSK 462/09",
    );
    expect(await getSaosJudgment(76275)).toBe(judgment);
    expect(mocks.guardedFetch).toHaveBeenCalledTimes(1);
  });

  it("answers null for a missing judgment and a SaosError without upstream text for a failure", async () => {
    mocks.guardedFetch.mockResolvedValueOnce(jsonResponse({ error: {} }, 404));
    expect(await getSaosJudgment(999999999)).toBeNull();
    mocks.guardedFetch.mockResolvedValueOnce(new Response("upstream secret", { status: 503 }));
    const failure = await getSaosJudgment(1).catch((error) => error);
    expect(failure).toBeInstanceOf(SaosError);
    expect(failure.status).toBe(503);
    expect(failure.message).not.toContain("upstream secret");
    mocks.guardedFetch.mockRejectedValueOnce(new Error("ENOTFOUND"));
    await expect(getSaosJudgment(2)).rejects.toThrow("could not be reached");
  });

  it("turns common-court HTML into plain text and keeps plain text as it is", () => {
    const html =
      '<p>\n<strong>\n<!-- -->Sygn. akt I ACa 772/13</strong>\n</p><div><h2>WYROK</h2><p>Dnia 4 grudnia 2013 roku</p><p>art. 448&nbsp;k.c.</p></div>';
    expect(saosTextToPlain(html)).toEqual({
      text: "Sygn. akt I ACa 772/13\n\nWYROK\n\nDnia 4 grudnia 2013 roku\n\nart. 448 k.c.",
      format: "html",
    });
    expect(saosTextToPlain("Art. 5 < art. 6\nzdanie")).toEqual({
      text: "Art. 5 < art. 6\nzdanie",
      format: "text",
    });
    expect(saosExcerpt("  ")).toBeNull();
    expect(saosExcerpt("a".repeat(700))).toHaveLength(600);
  });
});
