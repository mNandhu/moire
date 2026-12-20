// The gallery search query: one boolean expression over search terms. The
// same grammar as the backend's services/images/query.py; both are held to
// packages/backend/tests/fixtures/mirrored/query_cases.json. Pure.
//
//   query   := or
//   or      := and ( OR and )*
//   and     := unary ( [AND] unary )*        side by side is AND
//   unary   := ( '-' | NOT ) unary | primary
//   primary := '(' or ')' | term
//   term    := [kind ':'] value              value: bare, or "quoted"
//
// NOT binds tightest, then AND, then OR. Operators are the words and / or /
// not in any case. A bracket opens a group only where a term could start;
// inside a bare term brackets balance within it, so `furina_(genshin_impact)`
// is one term. A kind prefix counts only at the start of a term and only for
// a known kind word (`:d`, `nier:automata` stay tags). A quoted value is
// literal; a bare value holding `*` is a tag pattern.

/** What a term searches. `tag` is a tag from any source, `ai` / `manual` /
 * `prompt` one source's; `library`, `model`, `workflow` set the gallery's
 * single field of that name instead (a top-level AND term only). */
export type TermKind =
  | "tag"
  | "pattern"
  | "ai"
  | "drawn"
  | "manual"
  | "prompt"
  | "character"
  | "lora"
  | "embedding"
  | "outfit"
  | "file"
  | "in_prompt"
  | "library"
  | "model"
  | "workflow"
  | "level";

export type Term = { type: "term"; kind: TermKind; value: string };
export type QueryNode =
  | Term
  | { type: "not"; child: QueryNode }
  | { type: "and"; children: QueryNode[] }
  | { type: "or"; children: QueryNode[] };

/** The words that name each kind (case folded). */
const PREFIXES: Readonly<Record<string, TermKind>> = {
  character: "character",
  char: "character",
  lora: "lora",
  embedding: "embedding",
  emb: "embedding",
  outfit: "outfit",
  file: "file",
  "in-prompt": "in_prompt",
  inprompt: "in_prompt",
  ai: "ai",
  drawn: "drawn",
  manual: "manual",
  prompt: "prompt",
  library: "library",
  lib: "library",
  model: "model",
  checkpoint: "model",
  ckpt: "model",
  workflow: "workflow",
  wf: "workflow",
  level: "level",
};

/** Each kind's prefix as written back. */
export const KIND_PREFIX: Partial<Record<TermKind, string>> = {
  character: "character",
  lora: "lora",
  embedding: "embedding",
  outfit: "outfit",
  file: "file",
  in_prompt: "in-prompt",
  ai: "ai",
  drawn: "drawn",
  manual: "manual",
  prompt: "prompt",
  library: "library",
  model: "model",
  workflow: "workflow",
  level: "level",
};

const SCOPE_KINDS: ReadonlySet<TermKind> = new Set(["library", "model", "workflow"]);
const TAG_KINDS: ReadonlySet<TermKind> = new Set(["tag", "ai", "manual", "prompt"]);
/** Kinds whose value is a tag name: `drawn:` too (in the picture, by the
 * tagger or an LLM check). */
export const TAG_NAMED: ReadonlySet<TermKind> = new Set([...TAG_KINDS, "drawn"]);

const MAX_TERMS = 50;
const MAX_DEPTH = 16;
const MAX_LEN = 1000;
const TAG_MAX = 128;
const TEXT_MAX = 200;
const WS = " \t\n\r";
// `text` without leading or trailing WS (the set Python strips by, not JS trim's).
const strip = (text: string) => text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
const OPS: Record<string, "OR" | "AND" | "NOT"> = { or: "OR", and: "AND", not: "NOT" };

export type QueryErrorCode =
  | "too_long"
  | "unclosed_quote"
  | "text_after_quote"
  | "empty_term"
  | "dangling_not"
  | "dangling_operator"
  | "stray_bracket"
  | "unclosed_bracket"
  | "empty_brackets"
  | "too_deep"
  | "too_many_terms"
  | "too_many_outfits"
  | "pattern_too_short"
  | "term_too_long"
  | "scope_nested";

/** A query that doesn't parse or breaks a limit; `start`/`end` mark the
 * spot (UTF-16 offsets into the text). */
export class QueryError extends Error {
  constructor(
    readonly code: QueryErrorCode,
    readonly start = 0,
    readonly end = 0,
  ) {
    super(code);
  }
}

export type Token =
  | { type: "(" | ")" | "-" | "OR" | "AND" | "NOT"; start: number; end: number }
  | { type: "TERM"; start: number; end: number; term: Term };

const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/** Lengths in code points, as Python's len(). */
const codePoints = (s: string) => [...s].length;

function readQuoted(text: string, i: number): [string, number] {
  const start = i;
  i += 1;
  let out = "";
  while (i < text.length) {
    const c = text[i];
    if (c === "\\" && i + 1 < text.length && (text[i + 1] === '"' || text[i + 1] === "\\")) {
      out += text[i + 1];
      i += 2;
      continue;
    }
    if (c === '"') return [out, i + 1];
    out += c;
    i += 1;
  }
  throw new QueryError("unclosed_quote", start, text.length);
}

function readBare(text: string, i: number): number {
  let depth = 0;
  while (i < text.length) {
    const c = text[i];
    if (WS.includes(c)) break;
    if (c === "(") depth += 1;
    else if (c === ")") {
      if (depth === 0) break;
      depth -= 1;
    }
    i += 1;
  }
  return i;
}

function kindAt(text: string, i: number): [TermKind, number] | null {
  const colon = text.indexOf(":", i);
  if (colon <= i) return null;
  const word = text.slice(i, colon);
  for (const c of word) if (WS.includes(c) || c === "(" || c === ")" || c === '"') return null;
  const kind = has(PREFIXES, word.toLowerCase()) ? PREFIXES[word.toLowerCase()] : undefined;
  return kind ? [kind, colon + 1] : null;
}

export function tokenize(text: string): Token[] {
  if (codePoints(text) > MAX_LEN) throw new QueryError("too_long", 0, text.length);
  const tokens: Token[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (WS.includes(c)) {
      i += 1;
      continue;
    }
    if (c === "(" || c === ")") {
      tokens.push({ type: c, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (c === "-") {
      if (i + 1 >= n || WS.includes(text[i + 1]) || text[i + 1] === ")") throw new QueryError("dangling_not", i, i + 1);
      tokens.push({ type: "-", start: i, end: i + 1 });
      i += 1;
      continue;
    }
    const start = i;
    let kind: TermKind = "tag";
    const prefixed = kindAt(text, i);
    if (prefixed) {
      [kind, i] = prefixed;
      if (i >= n || WS.includes(text[i]) || text[i] === ")") throw new QueryError("empty_term", start, i);
    }
    let value: string;
    if (text[i] === '"') {
      [value, i] = readQuoted(text, i);
      if (i < n && !WS.includes(text[i]) && text[i] !== ")") throw new QueryError("text_after_quote", start, readBare(text, i));
      if (!strip(value)) throw new QueryError("empty_term", start, i);
    } else {
      const end = readBare(text, i);
      value = text.slice(i, end);
      i = end;
      if (kind === "tag") {
        const op = has(OPS, value.toLowerCase()) ? OPS[value.toLowerCase()] : undefined;
        if (op) {
          tokens.push({ type: op, start, end: i });
          continue;
        }
        if (value.includes("*")) kind = "pattern";
      }
    }
    tokens.push({ type: "TERM", start, end: i, term: { type: "term", kind, value } });
  }
  return tokens;
}

function join(type: "and" | "or", parts: QueryNode[]): QueryNode {
  if (parts.length === 1) return parts[0];
  const flat: QueryNode[] = [];
  for (const p of parts) {
    if (p.type === type) flat.push(...p.children);
    else flat.push(p);
  }
  return { type, children: flat };
}

class Parser {
  private i = 0;
  constructor(
    private readonly text: string,
    private readonly tokens: Token[],
  ) {}

  private peek(): Token | undefined {
    return this.tokens[this.i];
  }

  private take(): Token {
    return this.tokens[this.i++];
  }

  private static startsUnary(tok: Token | undefined): boolean {
    return tok != null && (tok.type === "(" || tok.type === "-" || tok.type === "NOT" || tok.type === "TERM");
  }

  parse(): QueryNode | null {
    if (!this.tokens.length) return null;
    const node = this.or(0);
    const tok = this.peek();
    if (tok) throw new QueryError("stray_bracket", tok.start, tok.end);
    return node;
  }

  private or(depth: number): QueryNode {
    const parts = [this.and(depth)];
    let tok: Token | undefined;
    while ((tok = this.peek()) && tok.type === "OR") {
      this.take();
      if (!Parser.startsUnary(this.peek())) throw new QueryError("dangling_operator", tok.start, tok.end);
      parts.push(this.and(depth));
    }
    return join("or", parts);
  }

  private and(depth: number): QueryNode {
    const first = this.peek();
    if (first && (first.type === "OR" || first.type === "AND")) throw new QueryError("dangling_operator", first.start, first.end);
    const parts = [this.unary(depth)];
    let tok: Token | undefined;
    while ((tok = this.peek())) {
      if (tok.type === "AND") {
        this.take();
        if (!Parser.startsUnary(this.peek())) throw new QueryError("dangling_operator", tok.start, tok.end);
      } else if (!Parser.startsUnary(tok)) break;
      parts.push(this.unary(depth));
    }
    return join("and", parts);
  }

  private unary(depth: number): QueryNode {
    const tok = this.peek();
    if (!tok) throw new QueryError("dangling_operator", this.text.length, this.text.length);
    if (tok.type === "-" || tok.type === "NOT") {
      this.take();
      if (depth + 1 > MAX_DEPTH) throw new QueryError("too_deep", tok.start, tok.end);
      if (!Parser.startsUnary(this.peek())) throw new QueryError("dangling_not", tok.start, tok.end);
      const child = this.unary(depth + 1);
      // `--x` is x.
      return child.type === "not" ? child.child : { type: "not", child };
    }
    if (tok.type === "(") {
      this.take();
      if (depth + 1 > MAX_DEPTH) throw new QueryError("too_deep", tok.start, tok.end);
      const next = this.peek();
      if (next?.type === ")") throw new QueryError("empty_brackets", tok.start, next.end);
      if (!next) throw new QueryError("unclosed_bracket", tok.start, tok.end);
      const node = this.or(depth + 1);
      const close = this.peek();
      if (close?.type !== ")") throw new QueryError("unclosed_bracket", tok.start, tok.end);
      this.take();
      return node;
    }
    if (tok.type === "TERM") {
      this.take();
      return tok.term;
    }
    if (tok.type === ")") throw new QueryError("stray_bracket", tok.start, tok.end);
    throw new QueryError("dangling_operator", tok.start, tok.end);
  }
}

/** Every term in `node`, in order. */
export function queryTerms(node: QueryNode | null): Term[] {
  if (!node) return [];
  if (node.type === "term") return [node];
  if (node.type === "not") return queryTerms(node.child);
  return node.children.flatMap(queryTerms);
}

function checkScope(node: QueryNode, top: boolean): void {
  if (node.type === "term") {
    if (SCOPE_KINDS.has(node.kind) && !top) throw new QueryError("scope_nested");
    return;
  }
  if (node.type === "not") return checkScope(node.child, false);
  const keep = top && node.type === "and";
  for (const c of node.children) checkScope(c, keep);
}

function checkTerm(t: Term): void {
  const v = t.value;
  if (t.kind === "pattern") {
    if (codePoints(strip(v.replace(/\*/g, ""))) < 2) throw new QueryError("pattern_too_short");
  } else if (TAG_NAMED.has(t.kind)) {
    if (codePoints(v) > TAG_MAX) throw new QueryError("term_too_long");
  } else if (codePoints(v) > TEXT_MAX) throw new QueryError("term_too_long");
  if (!strip(v)) throw new QueryError("empty_term");
}

/** `text` as a query tree, or null when it holds no terms. Throws
 * QueryError for a malformed query or a broken limit. */
export function parseQuery(text: string): QueryNode | null {
  const node = new Parser(text, tokenize(text)).parse();
  if (!node) return null;
  const found = queryTerms(node);
  if (found.length > MAX_TERMS) throw new QueryError("too_many_terms");
  found.forEach(checkTerm);
  if (found.filter((t) => t.kind === "outfit").length > 10) throw new QueryError("too_many_outfits");
  checkScope(node, true);
  return node;
}

/** `text` parsed, or the error it raises. */
export function tryParseQuery(text: string): { node: QueryNode | null; error?: undefined } | { node?: undefined; error: QueryError } {
  try {
    return { node: parseQuery(text) };
  } catch (e) {
    if (e instanceof QueryError) return { error: e };
    throw e;
  }
}

// -- Writing a query -----------------------------------------------------------

export function term(kind: TermKind, value: string): Term {
  return { type: "term", kind, value };
}

function lexesTo(text: string, t: Term): boolean {
  try {
    const toks = tokenize(text);
    return toks.length === 1 && toks[0].type === "TERM" && toks[0].term.kind === t.kind && toks[0].term.value === t.value;
  } catch {
    return false;
  }
}

/** `t` as query text: bare when that reads back as the same term, else
 * quoted. */
export function termText(t: Term): string {
  const p = KIND_PREFIX[t.kind];
  const prefix = p ? `${p}:` : "";
  const bare = prefix + t.value;
  if (lexesTo(bare, t)) return bare;
  return `${prefix}"${t.value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** `node` as canonical query text: implicit AND, lower-case `or`, brackets
 * only where precedence needs them. parseQuery(serializeQuery(n)) is n. */
export function serializeQuery(node: QueryNode | null): string {
  if (!node) return "";
  switch (node.type) {
    case "term":
      return termText(node);
    case "not": {
      const inner = serializeQuery(node.child);
      return node.child.type === "term" ? `-${inner}` : `-(${inner})`;
    }
    case "and":
      return node.children.map((c) => (c.type === "or" ? `(${serializeQuery(c)})` : serializeQuery(c))).join(" ");
    case "or":
      return node.children.map(serializeQuery).join(" or ");
  }
}

/** The query matching everything `parts` do: each a query's text (maybe
 * empty) or a term. For links that add to a query (a character's page adding
 * a lora). */
export function allOf(...parts: (string | Term | null | undefined)[]): string {
  const nodes: QueryNode[] = [];
  for (const p of parts) {
    if (!p) continue;
    const node = typeof p === "string" ? parseQuery(p) : p;
    if (node) nodes.push(node);
  }
  return nodes.length ? serializeQuery(join("and", nodes)) : "";
}

/** `node` as the mirrored fixtures spell it. */
export function queryJson(node: QueryNode | null): unknown {
  if (!node) return null;
  switch (node.type) {
    case "term":
      return { term: [node.kind, node.value] };
    case "not":
      return { not: queryJson(node.child) };
    default:
      return { [node.type]: node.children.map(queryJson) };
  }
}

/** The terms of the query `q`, none when it doesn't parse. */
export function termsOf(q: string): Term[] {
  const parsed = tryParseQuery(q);
  return parsed.error ? [] : queryTerms(parsed.node);
}

/** `q` ANDed with `t`. A query that doesn't parse keeps its text, the term
 * written after it. */
export function withTerm(q: string, t: Term): string {
  const parsed = tryParseQuery(q);
  if (parsed.error) return `${q.trim()} ${termText(t)}`;
  return allOf(q, t);
}
