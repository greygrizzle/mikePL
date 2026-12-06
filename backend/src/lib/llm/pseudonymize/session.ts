import { findIdentifiers } from "./identifiers";

// A pseudonym session replaces the identifiers in everything one model request
// sends with tokens such as [PESEL_1], and puts the real values back into what
// the model returns. The mapping lives only in memory for that request: it is
// never stored, logged or sent anywhere.
//
// Tokens are numbered per kind in the order their identifiers are first seen,
// so the same conversation or source document always yields the same tokens
// and a provider's prompt cache keeps working.

const TOKEN = /\[([A-Z]+)_(\d+)\]/g;

/** Text a token may still grow into at the end of a streamed chunk. */
const TOKEN_PREFIX = /\[[A-Z]{0,12}(?:_\d{0,6})?$/;

export class PseudonymSession {
  private readonly tokenByKey = new Map<string, string>();
  private readonly valueByToken = new Map<string, string>();
  private readonly countByKind = new Map<string, number>();

  /** How many distinct identifiers this session has replaced. */
  get size(): number {
    return this.valueByToken.size;
  }

  pseudonymize(text: string): string {
    if (!text) return text;
    const matches = findIdentifiers(text);
    if (!matches.length) return text;
    let out = "";
    let at = 0;
    for (const match of matches) {
      out += text.slice(at, match.start) + this.tokenFor(match.kind, match.key, match.text);
      at = match.end;
    }
    return out + text.slice(at);
  }

  restore(text: string): string {
    if (!text || !this.valueByToken.size) return text;
    return text.replace(TOKEN, (token) => this.valueByToken.get(token) ?? token);
  }

  /** Restores every string inside a tool call's input. */
  restoreDeep<T>(value: T): T {
    if (typeof value === "string") return this.restore(value) as T;
    if (Array.isArray(value)) return value.map((item) => this.restoreDeep(item)) as T;
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, this.restoreDeep(item)]),
      ) as T;
    }
    return value;
  }

  /** A restorer for one stream of deltas (the answer, or the reasoning). */
  streamRestorer(emit: (text: string) => void): StreamRestorer {
    return new StreamRestorer(this, emit);
  }

  private tokenFor(kind: string, key: string, text: string): string {
    const mapKey = `${kind}\u0000${key}`;
    const existing = this.tokenByKey.get(mapKey);
    if (existing) return existing;
    const count = (this.countByKind.get(kind) ?? 0) + 1;
    this.countByKind.set(kind, count);
    const token = `[${kind}_${count}]`;
    this.tokenByKey.set(mapKey, token);
    this.valueByToken.set(token, text);
    return token;
  }
}

/**
 * Restores tokens in streamed text. A chunk can end halfway through a token,
 * so a trailing "[PESEL_" is held back until the next chunk completes it (or
 * shows it is not a token) or the stream is flushed.
 */
export class StreamRestorer {
  private held = "";

  constructor(
    private readonly session: PseudonymSession,
    private readonly emit: (text: string) => void,
  ) {}

  push(delta: string): void {
    const text = this.held + delta;
    const open = text.lastIndexOf("[");
    const tail = open >= 0 ? text.slice(open) : "";
    if (tail && TOKEN_PREFIX.test(tail)) {
      this.held = tail;
      this.send(text.slice(0, open));
    } else {
      this.held = "";
      this.send(text);
    }
  }

  flush(): void {
    const text = this.held;
    this.held = "";
    this.send(text);
  }

  private send(text: string): void {
    if (text) this.emit(this.session.restore(text));
  }
}
