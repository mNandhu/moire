// The search box's pieces: the query text as the box shows it, one chip,
// operator or bracket each (a `-` joins what it negates: `-hat`, `-(`). The
// query is the pieces joined by spaces, as the viewer wrote them. Pure.

import { QueryError, tokenize, tryParseQuery, type Term, type Token } from "./query";
import { isLevelName } from "@/features/tags/lib/sensitivity";

export type Piece =
  | { type: "term"; term: Term; negated: boolean }
  | { type: "op"; op: "OR" | "AND" | "NOT" }
  | { type: "open"; negated: boolean }
  | { type: "close" }
  | { type: "bad" };

/** `tokens` grouped into pieces: each `-` run joins the token after it. */
function group(text: string, tokens: Token[]): string[] {
  const out: string[] = [];
  let start: number | null = null;
  for (const tok of tokens) {
    if (tok.type === "-") {
      start ??= tok.start;
      continue;
    }
    out.push(text.slice(start ?? tok.start, tok.end));
    start = null;
  }
  return out;
}

/** `text` as pieces. Text that doesn't lex (an open quote) splits on
 * whitespace, so a bad link still shows what it holds. */
export function splitPieces(text: string): string[] {
  try {
    return group(text, tokenize(text));
  } catch (e) {
    if (!(e instanceof QueryError)) throw e;
    return text.split(/\s+/).filter(Boolean);
  }
}

/** What one piece is. */
export function pieceOf(piece: string): Piece {
  let toks: Token[];
  try {
    toks = tokenize(piece);
  } catch {
    return { type: "bad" };
  }
  let dashes = 0;
  while (toks[dashes]?.type === "-") dashes++;
  const rest = toks.slice(dashes);
  if (rest.length !== 1) return { type: "bad" };
  const tok = rest[0];
  const negated = dashes % 2 === 1;
  if (tok.type === "TERM") return { type: "term", term: tok.term, negated };
  if (tok.type === "(") return { type: "open", negated };
  if (tok.type === ")" && !dashes) return { type: "close" };
  if ((tok.type === "OR" || tok.type === "AND" || tok.type === "NOT") && !dashes) return { type: "op", op: tok.type };
  return { type: "bad" };
}

/** Whether `text` has a quote still open. */
function openQuote(text: string): boolean {
  let open = false;
  for (let i = 0; i < text.length; i++) {
    if (open && text[i] === "\\") i++;
    else if (text[i] === '"') open = !open;
  }
  return open;
}

/**
 * Typed text split into the pieces it commits and the text left typing. A
 * space ends a piece (space is AND), except inside a quote; `all` (Enter,
 * a paste, leaving the box) commits the last word too. Text that doesn't
 * lex yet stays typed.
 */
export function commitTyped(text: string, all: boolean): { pieces: string[]; rest: string } {
  if (!text.trim()) return { pieces: [], rest: all ? "" : text };
  if (openQuote(text)) {
    // Commit what comes before the open quote's word; keep typing it.
    const at = text.lastIndexOf('"', text.length);
    const wordStart = Math.max(text.lastIndexOf(" ", at), text.lastIndexOf("\t", at)) + 1;
    const before = commitTyped(text.slice(0, wordStart), true);
    return { pieces: before.pieces, rest: text.slice(wordStart) };
  }
  const endsInSpace = /\s$/.test(text);
  if (all || endsInSpace) {
    try {
      return { pieces: group(text, tokenize(text)), rest: "" };
    } catch {
      return { pieces: [], rest: text };
    }
  }
  // Mid-word: commit the words before the last one.
  const cut = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\t"), text.lastIndexOf("\n"));
  if (cut < 0) return { pieces: [], rest: text };
  const head = commitTyped(text.slice(0, cut + 1), true);
  return head.rest ? { pieces: [], rest: text } : { pieces: head.pieces, rest: text.slice(cut + 1) };
}

/** The query the pieces spell. */
export function joinPieces(pieces: readonly string[]): string {
  return pieces.join(" ");
}

/** Whether the pieces make a query, and if not why and which pieces the
 * error covers. */
export function checkPieces(pieces: readonly string[]): { ok: true } | { ok: false; code: string; at: number[] } {
  const parsed = tryParseQuery(joinPieces(pieces));
  if (!parsed.error) return { ok: true };
  const { code, start, end } = parsed.error;
  const at: number[] = [];
  let pos = 0;
  pieces.forEach((p, i) => {
    const s = pos;
    const e = pos + p.length;
    if (start < e && end > s) at.push(i);
    pos = e + 1;
  });
  return { ok: false, code, at };
}

/** The reason a query doesn't run, as the box says it. */
export const QUERY_ERRORS: Record<string, string> = {
  too_long: "This search is too long",
  unclosed_quote: "A quote isn't closed",
  text_after_quote: "Leave a space after the closing quote",
  empty_term: "Something is missing after the colon",
  dangling_not: "Nothing follows this minus",
  dangling_operator: "Something is missing on one side of this",
  stray_bracket: "This bracket closes nothing",
  unclosed_bracket: "This bracket isn't closed",
  empty_brackets: "These brackets hold nothing",
  too_deep: "Too many nested brackets",
  too_many_terms: "Too many search terms",
  too_many_outfits: "Too many outfits",
  pattern_too_short: "A pattern needs two letters or more",
  term_too_long: "This term is too long",
  scope_nested: "A library, checkpoint or workflow can't go inside OR, NOT or brackets",
  untagged_has_tag: "Untagged images have no AI or manual tags",
  bad_level: "A level is general, sensitive, questionable, explicit or unknown",
};

/** The server's reason for refusing a query the box let through (the
 * feed's 422: an unknown outfit, a pattern matching too many tags), as the
 * box says it. */
export function rejectionText(detail: string): string {
  const outfit = /^search query: no outfit ['"](.*)['"]$/.exec(detail);
  if (outfit) return `No outfit is called \u201c${outfit[1]}\u201d`;
  const code = /^search query: (\w+)$/.exec(detail)?.[1];
  if (code && QUERY_ERRORS[code]) return QUERY_ERRORS[code];
  if (/ matches too many tags/.test(detail)) return "A pattern matches too many tags: narrow it";
  if (/ match too many tags/.test(detail)) return "These patterns match too many tags together: narrow one";
  return detail;
}

/** Whether a feed 422's detail is about the search query (not another
 * filter a hand-edited link got wrong). */
export const isQueryRejection = (detail: string): boolean =>
  detail.startsWith("search query") || / too many tags/.test(detail);

/** The pieces a server refusal is about: the unknown outfit, the patterns
 * when one matches too many tags, the AI and manual tags Untagged rules out,
 * a level that names none, else every term. */
export function rejectedAt(pieces: readonly string[], detail: string): number[] {
  const outfit = /no outfit ['"](.*)['"]$/.exec(detail)?.[1];
  const patterns = / too many tags/.test(detail);
  const untagged = detail === "search query: untagged_has_tag";
  const level = detail === "search query: bad_level";
  const terms = pieces.flatMap((p, i) => {
    const piece = pieceOf(p);
    return piece.type === "term" ? [{ i, term: piece.term }] : [];
  });
  const hit = terms.filter(({ term }) =>
    outfit != null
      ? term.kind === "outfit" && term.value === outfit
      : patterns
        ? term.kind === "pattern"
        : untagged
          ? term.kind === "ai" || term.kind === "manual"
          : level
            ? term.kind === "level" && !isLevelName(term.value)
            : true,
  );
  return (hit.length ? hit : terms).map(({ i }) => i);
}
