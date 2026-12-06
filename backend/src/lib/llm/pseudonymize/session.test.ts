import { describe, expect, it } from "vitest";
import { PseudonymSession } from "./session";

const PESEL = "44051401359";
const NIP = "5260250995";

describe("PseudonymSession", () => {
  it("replaces identifiers with numbered tokens and restores them", () => {
    const session = new PseudonymSession();
    const text = `Powód (PESEL ${PESEL}) i pozwana (NIP ${NIP}); powód PESEL ${PESEL}.`;
    const hidden = session.pseudonymize(text);
    expect(hidden).toBe("Powód (PESEL [PESEL_1]) i pozwana (NIP [NIP_1]); powód PESEL [PESEL_1].");
    expect(hidden).not.toContain(PESEL);
    expect(session.restore(hidden)).toBe(text);
    expect(session.size).toBe(2);
  });

  it("numbers tokens in order of appearance, so the same text gives the same tokens", () => {
    const a = new PseudonymSession().pseudonymize(`${NIP} ${PESEL}`);
    const b = new PseudonymSession().pseudonymize(`${NIP} ${PESEL}`);
    expect(a).toBe(b);
  });

  it("restores only its own tokens", () => {
    const session = new PseudonymSession();
    session.pseudonymize(PESEL);
    expect(session.restore("[PESEL_1] [PESEL_2] [Note]")).toBe(`${PESEL} [PESEL_2] [Note]`);
  });

  it("restores strings inside tool inputs", () => {
    const session = new PseudonymSession();
    session.pseudonymize(PESEL);
    expect(
      session.restoreDeep({ query: "[PESEL_1]", nested: [{ find: "PESEL [PESEL_1]" }], limit: 3 }),
    ).toEqual({ query: PESEL, nested: [{ find: `PESEL ${PESEL}` }], limit: 3 });
  });

  it("holds back a token split across streamed chunks", () => {
    const session = new PseudonymSession();
    session.pseudonymize(`${PESEL} ${NIP}`);
    const out: string[] = [];
    const restorer = session.streamRestorer((text) => out.push(text));
    for (const chunk of ["PESEL: [PES", "EL_1], NIP: [", "NIP_1] and [a", "rt. 5] [PESEL"]) {
      restorer.push(chunk);
    }
    restorer.flush();
    expect(out.join("")).toBe(`PESEL: ${PESEL}, NIP: ${NIP} and [art. 5] [PESEL`);
    expect(out[0]).toBe("PESEL: ");
  });
});
