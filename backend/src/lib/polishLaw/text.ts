// Text helpers for statutes and judgments: HTML to plain text, a statute's
// articles, and keyword passages.

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  sect: "§",
  ndash: "–",
  mdash: "—",
  bdquo: "„",
  rdquo: "”",
  ldquo: "“",
  oacute: "ó",
  Oacute: "Ó",
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name: string) => {
    if (name[0] === "#") {
      const code = name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
    }
    return ENTITIES[name] ?? entity;
  });
}

/** Readable text from a judgment's or an act's HTML: paragraphs on their own lines. */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|h[1-6]|li|tr|table|section|article)>/gi, "\n")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/[ \t ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const ARTICLE_HEADING = /(?:^|\n)[ \t]*Art\.[ \t]*(\d+[a-z]{0,3})\.(?=[\s§])/g;

/** Normalizes "art. 415a", "415 a" or "Art.415" to "415a". */
export function normalizeArticle(article: string): string | null {
  const match = /^\s*(?:art\.?\s*)?(\d+)\s*([a-z]{0,3})\s*\.?\s*$/i.exec(article);
  return match ? `${match[1]}${match[2].toLowerCase()}` : null;
}

/**
 * An article's text as one paragraph per "§", without the line breaks and
 * blank lines a PDF's layout leaves in it.
 */
export function tidyArticle(text: string): string {
  return text
    .replace(/\s+/g, " ")
    .replace(/ (§ \d+[a-z]{0,3}\.)/g, "\n$1")
    .trim();
}

/**
 * The text of an article, from its "Art. N." heading to the next article's.
 * A consolidated-text announcement repeats nothing before its annex, so the
 * first heading is the article itself; a later one (an amending act quoting
 * the same number) is returned too, at most `limit` in all.
 */
export function findArticle(text: string, article: string, limit = 2): string[] {
  const wanted = normalizeArticle(article);
  if (!wanted) return [];
  const headings = [...text.matchAll(ARTICLE_HEADING)];
  const found: string[] = [];
  for (const [index, heading] of headings.entries()) {
    if (heading[1].toLowerCase() !== wanted) continue;
    const start = heading.index + (heading[0].startsWith("\n") ? 1 : 0);
    const end = headings[index + 1]?.index ?? text.length;
    found.push(tidyArticle(text.slice(start, Math.min(end, start + 12_000))));
    if (found.length >= limit) break;
  }
  return found;
}

function normalizeForSearch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, " ");
}

/**
 * Passages containing every word of `query` within one window, with the
 * article they sit in when the text is a statute. Matching ignores case and
 * line breaks; Polish inflection is the caller's to cover with word stems.
 */
export function findPassages(
  text: string,
  query: string,
  { limit = 5, radius = 400 }: { limit?: number; radius?: number } = {},
): Array<{ article: string | null; passage: string }> {
  const words = normalizeForSearch(query).split(" ").filter((word) => word.length > 1);
  if (!words.length) return [];
  const lower = text.toLowerCase();
  const headings = [...text.matchAll(ARTICLE_HEADING)];
  const results: Array<{ article: string | null; passage: string }> = [];
  let from = 0;
  while (results.length < limit) {
    const at = lower.indexOf(words[0], from);
    if (at < 0) break;
    const start = Math.max(0, at - radius);
    const end = Math.min(text.length, at + radius);
    const window = normalizeForSearch(text.slice(start, end));
    if (words.every((word) => window.includes(word))) {
      let article: string | null = null;
      for (const heading of headings) {
        if (heading.index > at) break;
        article = heading[1];
      }
      results.push({
        article,
        passage: `${start > 0 ? "…" : ""}${text.slice(start, end).replace(/\s+/g, " ").trim()}${end < text.length ? "…" : ""}`,
      });
      from = end;
    } else {
      from = at + words[0].length;
    }
  }
  return results;
}
