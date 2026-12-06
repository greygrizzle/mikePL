import { beforeEach, describe, expect, it, vi } from "vitest";

const { extractPdfText } = vi.hoisted(() => ({ extractPdfText: vi.fn() }));
vi.mock("../pdfText", () => ({ extractPdfText }));

import {
  actStatus,
  clearActTextCache,
  findArticle,
  findPassages,
  htmlToText,
  parseEliId,
  polishLegalSourcesEnabled,
  PolishLawSourceError,
  readAct,
  readJudgment,
  searchActs,
  searchJudgments,
} from ".";

const STATUTE = `[Page 1]
    DZIENNIK USTAW
    Art. 483. § 1. Można zastrzec w umowie, że naprawienie szkody
nastąpi przez zapłatę określonej sumy (kara umowna).

    § 2. Dłużnik nie może bez zgody wierzyciela zwolnić się z zobowiązania przez zapłatę kary umownej.

    Art. 484. § 1. W razie niewykonania zobowiązania kara umowna należy się wierzycielowi.

    § 2. Dłużnik może żądać zmniejszenia kary umownej, gdy kara umowna jest rażąco wygórowana.

    Art. 484a. Przepis dodany.
`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fetchFrom(routes: Record<string, () => Response>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const match = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!match) throw new Error(`unexpected request ${url}`);
    return routes[match]!();
  });
}

beforeEach(() => {
  clearActTextCache();
  extractPdfText.mockReset();
});

describe("parseEliId", () => {
  it("reads ELI ids and journal references", () => {
    expect(parseEliId("DU/1964/93")).toBe("DU/1964/93");
    expect(parseEliId("Dz.U. 2026 poz. 795")).toBe("DU/2026/795");
    expect(parseEliId("Dz. U. z 2026 r. poz. 795")).toBe("DU/2026/795");
    expect(parseEliId("Dz.U. 1964 nr 16 poz. 93")).toBe("DU/1964/93");
    expect(parseEliId("M.P. 2024 poz. 10")).toBe("MP/2024/10");
    expect(parseEliId("art. 415 k.c.")).toBeNull();
  });
});

describe("statute text", () => {
  it("finds an article up to the next one, one paragraph per §", () => {
    expect(findArticle(STATUTE, "484")).toEqual([
      "Art. 484.\n§ 1. W razie niewykonania zobowiązania kara umowna należy się wierzycielowi.\n§ 2. Dłużnik może żądać zmniejszenia kary umownej, gdy kara umowna jest rażąco wygórowana.",
    ]);
    expect(findArticle(STATUTE, "art. 484a")).toEqual(["Art. 484a. Przepis dodany."]);
    expect(findArticle(STATUTE, "485")).toEqual([]);
  });

  it("finds passages by word stems and names their article", () => {
    const passages = findPassages(STATUTE, "rażąco wygórow", { radius: 60 });
    expect(passages).toHaveLength(1);
    expect(passages[0]!.article).toBe("484");
    expect(passages[0]!.passage).toContain("rażąco wygórowana");
    expect(findPassages(STATUTE, "kar umown", { radius: 30 }).map((p) => p.article)).toEqual([
      "483",
      "483",
      "484",
      "484",
    ]);
  });

  it("turns judgment HTML into text", () => {
    expect(htmlToText("<p>Sąd&nbsp;Najwyższy</p><p>art.&#160;484 &sect; 2</p><script>x()</script>")).toBe(
      "Sąd Najwyższy\nart. 484 § 2",
    );
  });
});

describe("ELI", () => {
  it("searches acts in force, newest first, and names what a consolidated text consolidates", async () => {
    const fetch = fetchFrom({
      "https://api.sejm.gov.pl/eli/acts/search": () =>
        json({
          count: 1,
          items: [
            {
              ELI: "DU/2026/795",
              address: "WDU20260000795",
              displayAddress: "Dz.U. 2026 poz. 795",
              title: "Obwieszczenie … jednolitego tekstu ustawy - Kodeks cywilny",
              type: "Obwieszczenie",
              status: "obowiązujący",
              inForce: "IN_FORCE",
              promulgation: "2026-06-17",
              legalStatusDate: "2026-05-19",
              references: { "Tekst jednolity dla aktu": [{ id: "DU/1964/93" }] },
            },
          ],
        }),
    });
    const result = await searchActs({ title: "kodeks cywilny", inForceOnly: true }, { fetch });
    const url = new URL(String(fetch.mock.calls[0]![0]));
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      title: "kodeks cywilny",
      publisher: "DU",
      inForce: "1",
      sortBy: "promulgation",
      sortDir: "desc",
    });
    expect(result.acts[0]).toEqual({
      eli: "DU/2026/795",
      citation: "Dz.U. 2026 poz. 795",
      title: "Obwieszczenie … jednolitego tekstu ustawy - Kodeks cywilny",
      type: "Obwieszczenie",
      status: "obowiązujący",
      in_force: true,
      promulgated: "2026-06-17",
      url: "https://isap.sejm.gov.pl/isap.nsf/DocDetails.xsp?id=WDU20260000795",
      consolidates: "DU/1964/93",
      legal_status_date: "2026-05-19",
    });
  });

  it("gives the newest consolidated text and the amendments it does not include", async () => {
    const fetch = fetchFrom({
      "https://api.sejm.gov.pl/eli/acts/DU/1964/93": () =>
        json({
          ELI: "DU/1964/93",
          displayAddress: "Dz.U. 1964 nr 16 poz. 93",
          title: "Ustawa z dnia 23 kwietnia 1964 r. - Kodeks cywilny.",
          inForce: "IN_FORCE",
          references: {
            "Inf. o tekście jednolitym": [{ id: "DU/2025/1071" }, { id: "DU/2026/795" }, { id: "DU/2024/1061" }],
            "Akty zmieniające": [
              { id: "DU/2026/507", date: "2028-11-01" },
              { id: "DU/2026/184", date: "2026-05-19" },
              { id: "DU/2025/1508", date: "2025-12-04" },
            ],
          },
        }),
      "https://api.sejm.gov.pl/eli/acts/DU/2026/795": () =>
        json({ ELI: "DU/2026/795", displayAddress: "Dz.U. 2026 poz. 795", legalStatusDate: "2026-05-19" }),
    });
    const status = await actStatus("DU/1964/93", { fetch });
    expect(status.consolidated_text).toEqual({
      eli: "DU/2026/795",
      citation: "Dz.U. 2026 poz. 795",
      legal_status_date: "2026-05-19",
    });
    expect(status.later_amendments).toEqual([{ eli: "DU/2026/507", takes_effect: "2028-11-01" }]);
  });

  it("reads the unified text when there is one, and reuses it", async () => {
    extractPdfText.mockResolvedValue(STATUTE);
    const fetch = fetchFrom({
      "https://api.sejm.gov.pl/eli/acts/DU/1964/93/text/U/": () => new Response(new Uint8Array([1, 2, 3])),
      "https://api.sejm.gov.pl/eli/acts/DU/1964/93": () =>
        json({ ELI: "DU/1964/93", textPDF: true, texts: [{ fileName: "D19640093Lj.pdf", type: "U" }] }),
    });
    const first = await readAct("DU/1964/93", { article: "483" }, { fetch });
    expect(first.text_source).toBe("unified");
    expect(first.articles?.[0]).toMatch(/^Art\. 483\.\n§ 1\. Można zastrzec/);
    const second = await readAct("DU/1964/93", { find: "rażąco" }, { fetch });
    expect(second.passages?.[0]?.article).toBe("484");
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(extractPdfText).toHaveBeenCalledTimes(1);
  });

  it("retries a briefly unavailable service, then reports it", async () => {
    let calls = 0;
    const flaky = vi.fn(async () => (++calls === 1 ? new Response("", { status: 503 }) : json({ count: 0, items: [] })));
    await expect(searchActs({ title: "x" }, { fetch: flaky, retryDelayMs: 1 })).resolves.toEqual({ total: 0, acts: [] });
    const down = vi.fn(async () => new Response("", { status: 503 }));
    await expect(searchActs({ title: "x" }, { fetch: down, retryDelayMs: 1 })).rejects.toBeInstanceOf(PolishLawSourceError);
    expect(down).toHaveBeenCalledTimes(3);
    const missing = vi.fn(async () => new Response("", { status: 404 }));
    await expect(actStatus("DU/1999/1", { fetch: missing, retryDelayMs: 1 })).rejects.toMatchObject({ status: 404 });
    expect(missing).toHaveBeenCalledTimes(1);
  });
});

describe("SAOS", () => {
  it("searches by case number, newest first, with court and link", async () => {
    const fetch = fetchFrom({
      "https://www.saos.org.pl/api/search/judgments": () =>
        json({
          info: { totalResults: 1 },
          items: [
            {
              id: 34,
              courtType: "COMMON",
              courtCases: [{ caseNumber: "I ACa 756/12" }],
              judgmentType: "SENTENCE",
              judgmentDate: "2012-09-06",
              keywords: ["kara umowna"],
              division: { name: "I Wydział Cywilny", court: { name: "Sąd Apelacyjny w Krakowie" } },
              textContent: "naliczania <em>kary</em> umownej",
            },
          ],
        }),
    });
    const result = await searchJudgments({ caseNumber: "I ACa 756/12" }, { fetch });
    const url = new URL(String(fetch.mock.calls[0]![0]));
    expect(url.searchParams.get("caseNumber")).toBe("I ACa 756/12");
    expect(url.searchParams.get("sortingField")).toBe("JUDGMENT_DATE");
    expect(result).toEqual({
      total: 1,
      judgments: [
        {
          id: 34,
          case_numbers: ["I ACa 756/12"],
          court_type: "COMMON",
          court: "Sąd Apelacyjny w Krakowie, I Wydział Cywilny",
          judgment_type: "SENTENCE",
          date: "2012-09-06",
          keywords: ["kara umowna"],
          url: "https://www.saos.org.pl/judgments/34",
          snippet: "naliczania kary umownej",
        },
      ],
    });
  });

  it("reads a judgment's passages", async () => {
    const fetch = fetchFrom({
      "https://www.saos.org.pl/api/judgments/34": () =>
        json({
          data: {
            id: 34,
            courtCases: [{ caseNumber: "I ACa 756/12" }],
            judges: [{ name: "Anna Kowacz-Braun" }],
            legalBases: ["art. 484 § 2 k.c."],
            textContent: "<p>Uzasadnienie.</p><p>Sąd uznał, że kara umowna była rażąco wygórowana.</p>",
          },
        }),
    });
    const reading = await readJudgment(34, { find: "rażąco wygórow" }, { fetch });
    expect(reading.judges).toEqual(["Anna Kowacz-Braun"]);
    expect(reading.legal_bases).toEqual(["art. 484 § 2 k.c."]);
    expect(reading.passages?.[0]?.passage).toContain("rażąco wygórowana");
    expect(reading.excerpt).toBeUndefined();
  });
});

describe("polishLegalSourcesEnabled", () => {
  it("is off unless the deployment turns it on", () => {
    expect(polishLegalSourcesEnabled({})).toBe(false);
    expect(polishLegalSourcesEnabled({ POLISH_LEGAL_SOURCES: "true" })).toBe(true);
  });
});
