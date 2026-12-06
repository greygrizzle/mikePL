import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  checkVatWhitelist,
  clearKrsCache,
  clearVatWhitelistPause,
  parseAccountNumber,
  parseKrsNumber,
  parseNip,
  parseRegon,
  PolishLawSourceError,
  polishRegistriesEnabled,
  readKrsExtract,
  stateAfterEntry,
  todayInPoland,
} from ".";

// Shapes follow api-krs.ms.gov.pl and wl-api.mf.gov.pl answers; the entity is invented.

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function fetchFrom(routes: Record<string, () => Response>) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    const match = Object.keys(routes).find((prefix) => url.startsWith(prefix));
    if (!match) throw new Error(`unexpected request ${url}`);
    return routes[match]!();
  });
}

const KRS_API = "https://api-krs.ms.gov.pl/api/krs";

const CURRENT = {
  odpis: {
    rodzaj: "Aktualny",
    naglowekA: {
      rejestr: "RejP",
      numerKRS: "0000123456",
      stanZDnia: "30.11.2026",
      dataRejestracjiWKRS: "02.03.2015",
      numerOstatniegoWpisu: 3,
      dataOstatniegoWpisu: "10.10.2024",
      sygnaturaAktSprawyDotyczacejOstatniegoWpisu: "KR.XI NS-REJ.KRS/1/24/1",
      oznaczenieSaduDokonujacegoOstatniegoWpisu: "SĄD REJONOWY DLA KRAKOWA-ŚRÓDMIEŚCIA",
    },
    dane: {
      dzial1: {
        danePodmiotu: {
          formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          identyfikatory: { regon: "123456785", nip: "1234563218" },
          nazwa: "PRZYKŁADOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
        },
        siedzibaIAdres: {
          siedziba: { kraj: "POLSKA", wojewodztwo: "MAŁOPOLSKIE", miejscowosc: "KRAKÓW" },
          adres: { ulica: "UL. DŁUGA", nrDomu: "1", nrLokalu: "2", miejscowosc: "KRAKÓW", kodPocztowy: "31-001", kraj: "POLSKA" },
        },
        kapital: { wysokoscKapitaluZakladowego: { wartosc: "100000,00", waluta: "PLN" } },
      },
      dzial2: {
        reprezentacja: {
          nazwaOrganu: "ZARZĄD",
          sposobReprezentacji: "DWÓCH CZŁONKÓW ZARZĄDU ŁĄCZNIE",
          sklad: [
            {
              nazwisko: { nazwiskoICzlon: "K*******" },
              imiona: { imie: "J*n" },
              identyfikator: { pesel: "8**********" },
              funkcjaWOrganie: "PREZES ZARZĄDU",
              czyZawieszona: false,
            },
            { nazwisko: { nazwiskoICzlon: "N*****" }, funkcjaWOrganie: "CZŁONEK ZARZĄDU", czyZawieszona: true },
          ],
        },
        prokurenci: [{ nazwisko: { nazwiskoICzlon: "W*****" }, rodzajProkury: "SAMOISTNA" }],
      },
      dzial3: {
        przedmiotDzialalnosci: {
          przedmiotPrzewazajacejDzialalnosci: [{ opis: "DZIAŁALNOŚĆ PRAWNICZA", kodDzial: "69", kodKlasa: "10", kodPodklasa: "Z" }],
        },
        wzmiankiOZlozonychDokumentach: {
          wzmiankaOZlozeniuRocznegoSprawozdaniaFinansowego: [
            { dataZlozenia: "01.07.2024", zaOkresOdDo: "OD 01.01.2023 DO 31.12.2023" },
            { dataZlozenia: "02.07.2025", zaOkresOdDo: "OD 01.01.2024 DO 31.12.2024" },
          ],
        },
      },
      dzial4: {},
      dzial6: {
        likwidacja: [{ okreslenieOkolicznosci: "OTWARCIE LIKWIDACJI", sposobReprezentacji: "LIKWIDATOR SAMODZIELNIE" }],
      },
    },
  },
};

// Entry 1 registers the company; entry 2 (2020) changes its name and board;
// entry 3 (2024) changes the representation rule.
const FULL = {
  odpis: {
    rodzaj: "Pełny",
    naglowekP: {
      numerKRS: "0000123456",
      wpis: [
        { numerWpisu: 1, opis: "REJESTRACJA", dataWpisu: "02.03.2015", sygnaturaAktSprawyDotyczacejWpisu: "A/1" },
        { numerWpisu: 2, opis: "ZMIANA DANYCH W REJESTRZE", dataWpisu: "15.06.2020", sygnaturaAktSprawyDotyczacejWpisu: "A/2" },
        { numerWpisu: 3, opis: "ZMIANA DANYCH W REJESTRZE", dataWpisu: "10.10.2024", sygnaturaAktSprawyDotyczacejWpisu: "A/3" },
      ],
    },
    dane: {
      dzial1: {
        danePodmiotu: {
          formaPrawna: [{ formaPrawna: "SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", nrWpisuWprow: "1" }],
          identyfikatory: [{ identyfikatory: { regon: "123456785" }, nrWpisuWprow: "1" }],
          nazwa: [
            { nazwa: "STARA NAZWA SP. Z O.O.", nrWpisuWprow: "1", nrWpisuWykr: "2" },
            { nazwa: "PRZYKŁADOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ", nrWpisuWprow: "2" },
          ],
          czyPosiadaStatusOPP: [{ czyPosiadaStatusOPP: false, nrWpisuWprow: "1" }],
        },
        siedzibaIAdres: {
          siedziba: [{ kraj: "POLSKA", wojewodztwo: "MAŁOPOLSKIE", miejscowosc: "KRAKÓW", nrWpisuWprow: "1" }],
        },
      },
      dzial2: {
        reprezentacja: [
          {
            nazwaOrganu: [{ nazwaOrganu: "ZARZĄD", nrWpisuWprow: "1" }],
            sposobReprezentacji: [
              { sposobReprezentacji: "KAŻDY CZŁONEK ZARZĄDU SAMODZIELNIE", nrWpisuWprow: "1", nrWpisuWykr: "3" },
              { sposobReprezentacji: "DWÓCH CZŁONKÓW ZARZĄDU ŁĄCZNIE", nrWpisuWprow: "3" },
            ],
            sklad: [
              { funkcjaWOrganie: [{ funkcjaWOrganie: "PREZES ZARZĄDU", nrWpisuWprow: "1", nrWpisuWykr: "2" }] },
              { funkcjaWOrganie: [{ funkcjaWOrganie: "PREZES ZARZĄDU", nrWpisuWprow: "2" }] },
              { funkcjaWOrganie: [{ funkcjaWOrganie: "CZŁONEK ZARZĄDU", nrWpisuWprow: "2" }] },
            ],
          },
        ],
      },
      dzial3: {
        przedmiotDzialalnosci: {
          przedmiotPrzewazajacejDzialalnosci: [
            { pozycja: [{ opis: "DZIAŁALNOŚĆ PRAWNICZA", kodDzial: "69", kodKlasa: "10", kodPodklasa: "Z", nrWpisuWprow: "1" }] },
          ],
        },
      },
    },
  },
};

beforeEach(() => {
  clearKrsCache();
  clearVatWhitelistPause();
});

describe("parsers", () => {
  it("reads KRS numbers", () => {
    expect(parseKrsNumber("0000019193")).toBe("0000019193");
    expect(parseKrsNumber("KRS 19193")).toBe("0000019193");
    expect(parseKrsNumber("krs: 0000-019-193")).toBe("0000019193");
    expect(parseKrsNumber("0")).toBeNull();
    expect(parseKrsNumber("12345678901")).toBeNull();
    expect(parseKrsNumber("[KRS_1]")).toBeNull();
  });

  it("accepts a NIP only with a valid check digit", () => {
    expect(parseNip("123-456-32-18")).toBe("1234563218");
    expect(parseNip("PL 1234563218")).toBe("1234563218");
    expect(parseNip("1234563219")).toBeNull();
    expect(parseNip("123456321")).toBeNull();
  });

  it("reads REGON and account numbers", () => {
    expect(parseRegon("123456785")).toBe("123456785");
    expect(parseRegon("12345678512347")).toBe("12345678512347");
    expect(parseRegon("1234567")).toBeNull();
    expect(parseAccountNumber("PL61 1090 1014 0000 0712 1981 2874")).toBe("61109010140000071219812874");
    expect(parseAccountNumber("61 1090 1014")).toBeNull();
  });

  it("gives the Polish calendar day", () => {
    expect(todayInPoland(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
    expect(todayInPoland(new Date("2026-07-01T21:59:00Z"))).toBe("2026-07-01");
  });

  it("is off unless the deployment turns it on", () => {
    expect(polishRegistriesEnabled({})).toBe(false);
    expect(polishRegistriesEnabled({ POLISH_REGISTRIES: "true" })).toBe(true);
    expect(polishRegistriesEnabled({ POLISH_LEGAL_SOURCES: "true" })).toBe(false);
  });
});

describe("stateAfterEntry", () => {
  it("keeps the versions in force after an entry and unwraps them", () => {
    const data = FULL.odpis.dane;
    expect(stateAfterEntry(data, 1)).toMatchObject({
      dzial1: { danePodmiotu: { nazwa: "STARA NAZWA SP. Z O.O.", czyPosiadaStatusOPP: false, identyfikatory: { regon: "123456785" } } },
      dzial2: { reprezentacja: [{ sposobReprezentacji: "KAŻDY CZŁONEK ZARZĄDU SAMODZIELNIE", sklad: [{ funkcjaWOrganie: "PREZES ZARZĄDU" }] }] },
      dzial3: { przedmiotDzialalnosci: { przedmiotPrzewazajacejDzialalnosci: [{ kodDzial: "69" }] } },
    });
    const later = stateAfterEntry(data, 3) as { dzial2: { reprezentacja: { sklad: unknown[]; sposobReprezentacji: string }[] } };
    expect(later.dzial2.reprezentacja[0]!.sposobReprezentacji).toBe("DWÓCH CZŁONKÓW ZARZĄDU ŁĄCZNIE");
    expect(later.dzial2.reprezentacja[0]!.sklad).toEqual([
      { funkcjaWOrganie: "PREZES ZARZĄDU" },
      { funkcjaWOrganie: "CZŁONEK ZARZĄDU" },
    ]);
  });
});

describe("readKrsExtract", () => {
  it("summarizes the current extract without people's identities", async () => {
    const fetch = fetchFrom({ [`${KRS_API}/OdpisAktualny/0000123456?rejestr=P`]: () => json(CURRENT) });
    const extract = await readKrsExtract("0000123456", {}, { fetch });
    expect(extract).toMatchObject({
      found: true,
      state: "current",
      state_as_of: "2026-11-30",
      registered_on: "2015-03-02",
      last_entry: { number: 3, date: "2024-10-10", case_number: "KR.XI NS-REJ.KRS/1/24/1" },
      register: "P",
      name: "PRZYKŁADOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
      nip: "1234563218",
      regon: "123456785",
      seat: "KRAKÓW, MAŁOPOLSKIE",
      address: "UL. DŁUGA 1/2, 31-001 KRAKÓW",
      share_capital: "100000,00 PLN",
      management: [
        {
          organ: "ZARZĄD",
          representation_method: "DWÓCH CZŁONKÓW ZARZĄDU ŁĄCZNIE",
          members: [{ function: "PREZES ZARZĄDU" }, { function: "CZŁONEK ZARZĄDU", suspended: true }],
        },
      ],
      procurators: [{ kind: "SAMOISTNA" }],
      main_activity: "69.10.Z DZIAŁALNOŚĆ PRAWNICZA",
      latest_financial_statement: { filed: "2025-07-02", period: "OD 01.01.2024 DO 31.12.2024" },
      debts_and_enforcement: [],
      dissolution_and_insolvency: ["likwidacja: OTWARCIE LIKWIDACJI; LIKWIDATOR SAMODZIELNIE"],
    });
    const text = JSON.stringify(extract);
    expect(text).not.toContain("K*******");
    expect(text).not.toContain("8**********");
  });

  it("falls back to the S register and reports a number that is in neither", async () => {
    const fetch = fetchFrom({
      [`${KRS_API}/OdpisAktualny/0000123456?rejestr=P`]: () => json({ status: 404 }, 404),
      [`${KRS_API}/OdpisAktualny/0000123456?rejestr=S`]: () => json(CURRENT),
      [`${KRS_API}/OdpisAktualny/0000999999`]: () => json({ status: 404 }, 404),
    });
    expect(await readKrsExtract("0000123456", {}, { fetch })).toMatchObject({ found: true, register: "S" });
    expect(await readKrsExtract("0000999999", {}, { fetch })).toEqual({ found: false, krs: "0000999999", register: null });
  });

  it("gives the state on a past day from the full extract", async () => {
    const fetch = fetchFrom({ [`${KRS_API}/OdpisPelny/0000123456?rejestr=P`]: () => json(FULL) });
    const in2019 = await readKrsExtract("0000123456", { asOf: "2019-01-01" }, { fetch });
    expect(in2019).toMatchObject({
      state: "as_of",
      as_of: "2019-01-01",
      after_entry: { number: 1, date: "2015-03-02" },
      next_entry: { number: 2, date: "2020-06-15" },
      name: "STARA NAZWA SP. Z O.O.",
      registered_on: "2015-03-02",
      management: [{ representation_method: "KAŻDY CZŁONEK ZARZĄDU SAMODZIELNIE", members: [{ function: "PREZES ZARZĄDU" }] }],
    });
    // The day of an entry counts: the entry was made that day.
    const onEntryDay = await readKrsExtract("0000123456", { asOf: "2024-10-10" }, { fetch });
    expect(onEntryDay).toMatchObject({ after_entry: { number: 3 }, next_entry: null, recent_entries: [{ number: 1 }, { number: 2 }, { number: 3 }] });
    expect(await readKrsExtract("0000123456", { asOf: "2010-01-01" }, { fetch })).toEqual({
      found: true,
      state: "not_yet_registered",
      krs: "0000123456",
      register: "P",
      as_of: "2010-01-01",
      registered_on: "2015-03-02",
    });
    // The full extract is fetched once for several days.
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("reports a page from an anti-bot gateway as a blocked source", async () => {
    const fetch = vi.fn(async () => new Response("<html>Request unsuccessful</html>", { headers: { "content-type": "text/html" } }));
    const error = await readKrsExtract("0000123456", {}, { fetch }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(PolishLawSourceError);
    expect(error).toMatchObject({ source: "krs", blocked: true });
  });
});

const WL_API = "https://wl-api.mf.gov.pl/api";

const SUBJECT = {
  name: "PRZYKŁADOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
  nip: "1234563218",
  statusVat: "Czynny",
  regon: "123456785",
  pesel: null,
  krs: "0000123456",
  residenceAddress: null,
  workingAddress: "UL. DŁUGA 1/2, 31-001 KRAKÓW",
  representatives: [{ firstName: "JAN", lastName: "KOWALSKI", pesel: "90010112345", nip: null, companyName: null }],
  authorizedClerks: [],
  partners: [{ companyName: "WSPÓLNIK S.A.", nip: "5260250995", pesel: null }],
  registrationLegalDate: "2015-04-01",
  registrationDenialDate: null,
  registrationDenialBasis: null,
  restorationDate: null,
  restorationBasis: null,
  removalDate: null,
  removalBasis: null,
  accountNumbers: ["61109010140000071219812874"],
  hasVirtualAccounts: false,
};

describe("checkVatWhitelist", () => {
  it("looks a taxpayer up by NIP on a given day", async () => {
    const fetch = fetchFrom({
      [`${WL_API}/search/nip/1234563218?date=2026-12-01`]: () =>
        json({ result: { subject: SUBJECT, requestId: "aB1-2", requestDateTime: "01-12-2026 10:00:00" } }),
    });
    const result = await checkVatWhitelist({ nip: "1234563218", date: "2026-12-01" }, { fetch });
    expect(result).toMatchObject({
      kind: "search",
      date: "2026-12-01",
      request_id: "aB1-2",
      subjects: [
        {
          name: "PRZYKŁADOWA SPÓŁKA Z OGRANICZONĄ ODPOWIEDZIALNOŚCIĄ",
          vat_status: "Czynny",
          address: "UL. DŁUGA 1/2, 31-001 KRAKÓW",
          registered_on: "2015-04-01",
          representatives: [{ name: "JAN KOWALSKI", nip: null }],
          partners: [{ name: "WSPÓLNIK S.A.", nip: "5260250995" }],
          bank_accounts: ["61109010140000071219812874"],
          has_virtual_accounts: false,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain("90010112345");
  });

  it("reports a taxpayer that is not on the list that day", async () => {
    const fetch = fetchFrom({
      [`${WL_API}/search/nip/1234563218`]: () => json({ result: { subject: null, requestId: "x" } }),
    });
    expect(await checkVatWhitelist({ nip: "1234563218", date: "2026-12-01" }, { fetch })).toMatchObject({
      kind: "search",
      subjects: [],
      request_id: "x",
    });
  });

  it("searches by account number and by REGON", async () => {
    const fetch = fetchFrom({
      [`${WL_API}/search/bank-account/61109010140000071219812874`]: () =>
        json({ result: { subjects: [SUBJECT], requestId: "y" } }),
      [`${WL_API}/search/regon/123456785`]: () => json({ result: { subject: SUBJECT, requestId: "z" } }),
    });
    expect(await checkVatWhitelist({ bankAccount: "61109010140000071219812874", date: "2026-12-01" }, { fetch })).toMatchObject({
      subjects: [{ nip: "1234563218" }],
    });
    expect(await checkVatWhitelist({ regon: "123456785", date: "2026-12-01" }, { fetch })).toMatchObject({
      request_id: "z",
      subjects: [{ krs: "0000123456" }],
    });
  });

  it("checks one account against one taxpayer", async () => {
    const fetch = fetchFrom({
      [`${WL_API}/check/nip/1234563218/bank-account/61109010140000071219812874?date=2026-12-01`]: () =>
        json({ result: { accountAssigned: "NIE", requestId: "c1", requestDateTime: "01-12-2026 10:00:00" } }),
    });
    expect(
      await checkVatWhitelist({ nip: "1234563218", bankAccount: "61109010140000071219812874", date: "2026-12-01" }, { fetch }),
    ).toEqual({
      kind: "account_check",
      date: "2026-12-01",
      nip: "1234563218",
      bank_account: "61109010140000071219812874",
      account_assigned: false,
      request_id: "c1",
      checked_at: "01-12-2026 10:00:00",
      search_url: "https://www.podatki.gov.pl/wykaz-podatnikow-vat-wyszukiwarka",
    });
  });

  it("passes on the list's own reason for refusing a request", async () => {
    const fetch = fetchFrom({
      [`${WL_API}/search/nip/`]: () => json({ code: "WL-103", message: "Data nie może być datą przyszłą." }, 400),
    });
    expect(await checkVatWhitelist({ nip: "1234563218", date: "2030-01-01" }, { fetch })).toEqual({
      kind: "refused",
      date: "2030-01-01",
      code: "WL-103",
      message: "Data nie może być datą przyszłą.",
    });
  });

  it("reports the anti-bot page and server errors as an unavailable source", async () => {
    const gateway = vi.fn(async () => new Response("<html>Incapsula</html>", { headers: { "content-type": "text/html" } }));
    await expect(checkVatWhitelist({ nip: "1234563218", date: "2026-12-01" }, { fetch: gateway })).rejects.toMatchObject({
      source: "vat_whitelist",
      blocked: true,
    });
    // Once refused, the list is not asked again for a while.
    await expect(checkVatWhitelist({ nip: "1234563218", date: "2026-12-01" }, { fetch: gateway })).rejects.toMatchObject({
      blocked: true,
    });
    expect(gateway).toHaveBeenCalledTimes(1);
    clearVatWhitelistPause();
    const down = vi.fn(async () => new Response("", { status: 500 }));
    await expect(checkVatWhitelist({ nip: "1234563218", date: "2026-12-01" }, { fetch: down })).rejects.toMatchObject({
      source: "vat_whitelist",
      status: 500,
      blocked: false,
    });
  });
});
