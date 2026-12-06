import { describe, expect, it } from "vitest";
import {
  findIdentifiers,
  isValidIdCard,
  isValidLandRegister,
  isValidNip,
  isValidPesel,
  isValidPolishAccount,
  isValidRegon,
} from "./identifiers";

// Synthetic or textbook values only: none of them belongs to a real person.
const PESEL = "44051401359";
const NIP = "5260250995";
const REGON9 = "123456785";
const REGON14 = "12345678512347";
const IBAN = "PL61109010140000071219812874";
const ID_CARD = "ABA300000";
const KW = "WA1M/00012345/1";

const kinds = (text: string) => findIdentifiers(text).map((match) => [match.kind, match.text]);

describe("check digits", () => {
  it("accepts valid and rejects altered PESEL numbers", () => {
    expect(isValidPesel(PESEL)).toBe(true);
    expect(isValidPesel("44051401358")).toBe(false);
    // Right check digit, impossible date (month 13).
    expect(isValidPesel("44133101354")).toBe(false);
  });

  it("checks NIP, REGON, accounts, identity cards and land registers", () => {
    expect(isValidNip(NIP)).toBe(true);
    expect(isValidNip("526-025-09-95")).toBe(true);
    expect(isValidNip("5260250994")).toBe(false);
    expect(isValidNip("0260250995")).toBe(false);
    expect(isValidRegon(REGON9)).toBe(true);
    expect(isValidRegon("123456784")).toBe(false);
    expect(isValidRegon(REGON14)).toBe(true);
    expect(isValidPolishAccount(IBAN)).toBe(true);
    expect(isValidPolishAccount("61 1090 1014 0000 0712 1981 2874")).toBe(true);
    expect(isValidPolishAccount("61109010140000071219812875")).toBe(false);
    expect(isValidIdCard(ID_CARD)).toBe(true);
    expect(isValidIdCard("ABA300001")).toBe(false);
    expect(isValidLandRegister(KW)).toBe(true);
    expect(isValidLandRegister("WA1M/00012345/2")).toBe(false);
    // A real register number published in a valuation report.
    expect(isValidLandRegister("KR1P/00155654/5")).toBe(true);
  });
});

describe("findIdentifiers", () => {
  it("finds identifiers with check digits wherever they are written", () => {
    const text =
      `Jan Kowalski, PESEL ${PESEL}, NIP 526-025-09-95, rachunek ${IBAN.slice(0, 4)} 1090 1014 0000 0712 1981 2874, ` +
      `dowód ${ID_CARD}, KW ${KW}, REGON ${REGON14}.`;
    expect(kinds(text)).toEqual([
      ["PESEL", PESEL],
      ["NIP", "526-025-09-95"],
      ["RACHUNEK", "PL61 1090 1014 0000 0712 1981 2874"],
      ["DOWOD", ID_CARD],
      ["KW", KW],
      ["REGON", REGON14],
    ]);
  });

  it("needs a label for identifiers without a reliable check digit", () => {
    expect(kinds("KRS: 0000123456")).toEqual([["KRS", "0000123456"]]);
    expect(kinds("sygn. 0000123456")).toEqual([]);
    expect(kinds(`REGON ${REGON9}`)).toEqual([["REGON", REGON9]]);
    expect(kinds(`kwota ${REGON9} zł`)).toEqual([]);
    expect(kinds("paszport nr AB 1234567")).toEqual([["PASZPORT", "AB 1234567"]]);
    expect(kinds("kod AB1234567")).toEqual([]);
    expect(kinds("tel. 601 234 567")).toEqual([["TELEFON", "601 234 567"]]);
    expect(kinds("+48 22 123 45 67")).toEqual([["TELEFON", "+48 22 123 45 67"]]);
    expect(kinds("cena 601 234 567 zł")).toEqual([]);
  });

  it("finds e-mail addresses", () => {
    expect(kinds("pisz na jan.kowalski@kancelaria.example.pl.")).toEqual([
      ["EMAIL", "jan.kowalski@kancelaria.example.pl"],
    ]);
  });

  it("leaves ordinary numbers, dates and parts of longer numbers alone", () => {
    expect(kinds("Dz.U. 2024 poz. 1061, art. 415 k.c., 12.03.2024, 1 234 567,89 zł")).toEqual([]);
    expect(kinds(`${PESEL}7`)).toEqual([]);
    expect(kinds(`1.${PESEL}`)).toEqual([]);
    expect(kinds(`x${NIP}`)).toEqual([]);
  });

  it("keys one identifier the same however it is written", () => {
    const [a, b] = findIdentifiers(`NIP ${NIP} oraz NIP PL 526-025-09-95`);
    expect(a.key).toBe(b.key);
  });
});
