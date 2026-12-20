"""The gallery search query: one boolean expression over search terms.

    query   := or
    or      := and ( OR and )*
    and     := unary ( [AND] unary )*        side by side is AND
    unary   := ( '-' | NOT ) unary | primary
    primary := '(' or ')' | term
    term    := [kind ':'] value              value: bare, or "quoted"

NOT binds tightest, then AND, then OR. Operators are the words ``and``,
``or``, ``not`` in any case. A bracket opens a group only where a term could
start; inside a bare term brackets balance within it, so
``furina_(genshin_impact)`` is one term and ``(a or b_(c))`` closes right. A
kind prefix counts only at the start of a term and only for a known kind
word; any other colon is part of the value (``:d``, ``nier:automata``). A
quoted value is literal: ``"star*"`` is a tag, ``"(9)"``, ``"-_-"`` and
``"or"`` too. A bare value holding ``*`` is a tag pattern.

The frontend parses the same grammar (features/images/lib/query.ts); both
are held to ``tests/fixtures/mirrored/query_cases.json``. Pure.
"""

from __future__ import annotations

from dataclasses import dataclass

# The term kinds and the words that name each (case folded). `tag` (any
# source) and `pattern` have no prefix: they are what a bare value is.
PREFIXES: dict[str, str] = {
    "character": "character",
    "char": "character",
    "lora": "lora",
    "embedding": "embedding",
    "emb": "embedding",
    "outfit": "outfit",
    "file": "file",
    "in-prompt": "in_prompt",
    "inprompt": "in_prompt",
    "ai": "ai",
    "drawn": "drawn",
    "manual": "manual",
    "prompt": "prompt",
    "library": "library",
    "lib": "library",
    "model": "model",
    "checkpoint": "model",
    "ckpt": "model",
    "workflow": "workflow",
    "wf": "workflow",
    "level": "level",
}
# Each kind's prefix as the serializer writes it.
KIND_PREFIX: dict[str, str] = {
    "character": "character",
    "lora": "lora",
    "embedding": "embedding",
    "outfit": "outfit",
    "file": "file",
    "in_prompt": "in-prompt",
    "ai": "ai",
    "drawn": "drawn",
    "manual": "manual",
    "prompt": "prompt",
    "library": "library",
    "model": "model",
    "workflow": "workflow",
    "level": "level",
}
# Kinds that set a single gallery field rather than test an image: only as a
# top-level AND term (the frontend lifts them out before sending).
SCOPE_KINDS = frozenset({"library", "model", "workflow"})
TAG_KINDS = frozenset({"tag", "ai", "manual", "prompt"})
# `drawn:` names a tag too: one in the picture, by the tagger or an LLM check.
TAG_NAMED = TAG_KINDS | {"drawn"}

MAX_TERMS = 50
MAX_DEPTH = 16
MAX_LEN = 1000
_TAG_MAX = 128
_TEXT_MAX = 200
_WS = " \t\n\r"
_OPS = {"or": "OR", "and": "AND", "not": "NOT"}


class QueryError(ValueError):
    """A query that doesn't parse or breaks a limit. ``code`` is stable (the
    frontend keys its message off it); ``start``/``end`` mark the spot."""

    def __init__(self, code: str, start: int = 0, end: int = 0) -> None:
        super().__init__(code)
        self.code = code
        self.start = start
        self.end = end


@dataclass(frozen=True)
class Term:
    kind: str
    value: str


@dataclass(frozen=True)
class Not:
    child: "Node"


@dataclass(frozen=True)
class And:
    children: tuple["Node", ...]


@dataclass(frozen=True)
class Or:
    children: tuple["Node", ...]


Node = Term | Not | And | Or


@dataclass(frozen=True)
class Token:
    # "(" ")" "-" "OR" "AND" "NOT" "TERM"
    type: str
    start: int
    end: int
    term: Term | None = None


def _code_points(s: str) -> int:
    return len(s)


def _read_quoted(text: str, i: int) -> tuple[str, int]:
    """The value of the quoted string starting at ``text[i] == '"'`` and the
    index past its closing quote."""
    start = i
    i += 1
    out: list[str] = []
    while i < len(text):
        c = text[i]
        if c == "\\" and i + 1 < len(text) and text[i + 1] in '"\\':
            out.append(text[i + 1])
            i += 2
            continue
        if c == '"':
            return "".join(out), i + 1
        out.append(c)
        i += 1
    raise QueryError("unclosed_quote", start, len(text))


def _read_bare(text: str, i: int) -> int:
    """The index where the bare value starting at ``i`` ends: at whitespace,
    or at a ``)`` that no ``(`` inside the value opened."""
    depth = 0
    while i < len(text):
        c = text[i]
        if c in _WS:
            break
        if c == "(":
            depth += 1
        elif c == ")":
            if depth == 0:
                break
            depth -= 1
        i += 1
    return i


def _kind_at(text: str, i: int) -> tuple[str, int] | None:
    """The kind a prefix at ``i`` names and the index past its colon."""
    colon = text.find(":", i)
    if colon <= i:
        return None
    word = text[i:colon]
    if any(c in _WS + '()"' for c in word):
        return None
    kind = PREFIXES.get(word.lower())
    return (kind, colon + 1) if kind else None


def tokenize(text: str) -> list[Token]:
    if _code_points(text) > MAX_LEN:
        raise QueryError("too_long", 0, len(text))
    tokens: list[Token] = []
    i = 0
    n = len(text)
    while i < n:
        c = text[i]
        if c in _WS:
            i += 1
            continue
        if c in "()":
            tokens.append(Token(c, i, i + 1))
            i += 1
            continue
        if c == "-":
            if i + 1 >= n or text[i + 1] in _WS or text[i + 1] == ")":
                raise QueryError("dangling_not", i, i + 1)
            tokens.append(Token("-", i, i + 1))
            i += 1
            continue
        start = i
        kind = "tag"
        prefixed = _kind_at(text, i)
        if prefixed:
            kind, i = prefixed
            if i >= n or text[i] in _WS or text[i] == ")":
                raise QueryError("empty_term", start, i)
        if text[i] == '"':
            value, i = _read_quoted(text, i)
            if i < n and text[i] not in _WS and text[i] != ")":
                raise QueryError("text_after_quote", start, _read_bare(text, i))
            if not value.strip(_WS):
                raise QueryError("empty_term", start, i)
        else:
            end = _read_bare(text, i)
            value = text[i:end]
            i = end
            if kind == "tag":
                op = _OPS.get(value.lower())
                if op:
                    tokens.append(Token(op, start, i))
                    continue
                if "*" in value:
                    kind = "pattern"
        tokens.append(Token("TERM", start, i, Term(kind, value)))
    return tokens


class _Parser:
    def __init__(self, text: str, tokens: list[Token]) -> None:
        self.text = text
        self.tokens = tokens
        self.i = 0

    def peek(self) -> Token | None:
        return self.tokens[self.i] if self.i < len(self.tokens) else None

    def take(self) -> Token:
        tok = self.tokens[self.i]
        self.i += 1
        return tok

    def parse(self) -> Node | None:
        if not self.tokens:
            return None
        node = self.or_(0)
        tok = self.peek()
        if tok is not None:
            # Only a `)` with no `(` can stop the top level.
            raise QueryError("stray_bracket", tok.start, tok.end)
        return node

    def or_(self, depth: int) -> Node:
        parts = [self.and_(depth)]
        while (tok := self.peek()) is not None and tok.type == "OR":
            self.take()
            if not self._starts_unary(self.peek()):
                raise QueryError("dangling_operator", tok.start, tok.end)
            parts.append(self.and_(depth))
        return _join(Or, parts)

    def and_(self, depth: int) -> Node:
        tok = self.peek()
        if tok is not None and tok.type in ("OR", "AND"):
            raise QueryError("dangling_operator", tok.start, tok.end)
        parts = [self.unary(depth)]
        while (tok := self.peek()) is not None:
            if tok.type == "AND":
                self.take()
                if not self._starts_unary(self.peek()):
                    raise QueryError("dangling_operator", tok.start, tok.end)
            elif not self._starts_unary(tok):
                break
            parts.append(self.unary(depth))
        return _join(And, parts)

    @staticmethod
    def _starts_unary(tok: Token | None) -> bool:
        return tok is not None and tok.type in ("(", "-", "NOT", "TERM")

    def unary(self, depth: int) -> Node:
        tok = self.peek()
        if tok is None:
            raise QueryError("dangling_operator", len(self.text), len(self.text))
        if tok.type in ("-", "NOT"):
            self.take()
            if depth + 1 > MAX_DEPTH:
                raise QueryError("too_deep", tok.start, tok.end)
            if not self._starts_unary(self.peek()):
                raise QueryError("dangling_not", tok.start, tok.end)
            child = self.unary(depth + 1)
            # `--x` is x.
            return child.child if isinstance(child, Not) else Not(child)
        if tok.type == "(":
            self.take()
            if depth + 1 > MAX_DEPTH:
                raise QueryError("too_deep", tok.start, tok.end)
            nxt = self.peek()
            if nxt is not None and nxt.type == ")":
                raise QueryError("empty_brackets", tok.start, nxt.end)
            if nxt is None:
                raise QueryError("unclosed_bracket", tok.start, tok.end)
            node = self.or_(depth + 1)
            close = self.peek()
            if close is None or close.type != ")":
                raise QueryError("unclosed_bracket", tok.start, tok.end)
            self.take()
            return node
        if tok.type == "TERM":
            self.take()
            assert tok.term is not None
            return tok.term
        if tok.type == ")":
            raise QueryError("stray_bracket", tok.start, tok.end)
        raise QueryError("dangling_operator", tok.start, tok.end)


def _join(cls, parts: list[Node]) -> Node:
    """One node for ``parts`` under ``cls``, nested ones of the same kind
    flattened in."""
    if len(parts) == 1:
        return parts[0]
    flat: list[Node] = []
    for p in parts:
        flat.extend(p.children if isinstance(p, cls) else (p,))
    return cls(tuple(flat))


def terms(node: Node | None) -> list[Term]:
    """Every term in ``node``, in order."""
    if node is None:
        return []
    if isinstance(node, Term):
        return [node]
    if isinstance(node, Not):
        return terms(node.child)
    return [t for c in node.children for t in terms(c)]


def _check_scope(node: Node, top: bool) -> None:
    if isinstance(node, Term):
        if node.kind in SCOPE_KINDS and not top:
            raise QueryError("scope_nested")
        return
    if isinstance(node, Not):
        _check_scope(node.child, False)
        return
    keep = top and isinstance(node, And)
    for c in node.children:
        _check_scope(c, keep)


def _check_term(t: Term) -> None:
    v = t.value
    if t.kind == "pattern":
        if _code_points(v.replace("*", "").strip(_WS)) < 2:
            raise QueryError("pattern_too_short")
    elif t.kind in TAG_NAMED:
        if _code_points(v) > _TAG_MAX:
            raise QueryError("term_too_long")
    elif _code_points(v) > _TEXT_MAX:
        raise QueryError("term_too_long")
    if not v.strip(_WS):
        raise QueryError("empty_term")


def parse(text: str) -> Node | None:
    """``text`` as a query tree, or None when it holds no terms. Raises
    :class:`QueryError` for a malformed query or a broken limit."""
    tokens = tokenize(text)
    node = _Parser(text, tokens).parse()
    if node is None:
        return None
    found = terms(node)
    if len(found) > MAX_TERMS:
        raise QueryError("too_many_terms")
    for t in found:
        _check_term(t)
    if sum(1 for t in found if t.kind == "outfit") > 10:
        raise QueryError("too_many_outfits")
    _check_scope(node, True)
    return node


# -- Writing a query -----------------------------------------------------------


def _lexes_to(text: str, term: Term) -> bool:
    try:
        toks = tokenize(text)
    except QueryError:
        return False
    return len(toks) == 1 and toks[0].type == "TERM" and toks[0].term == term


def term_text(term: Term) -> str:
    """``term`` as query text: bare when that reads back as the same term,
    else quoted."""
    prefix = f"{KIND_PREFIX[term.kind]}:" if term.kind in KIND_PREFIX else ""
    bare = prefix + term.value
    if _lexes_to(bare, term):
        return bare
    escaped = term.value.replace("\\", "\\\\").replace('"', '\\"')
    return f'{prefix}"{escaped}"'


def serialize(node: Node | None) -> str:
    """``node`` as canonical query text: implicit AND, lower-case ``or``,
    brackets only where precedence needs them. ``parse(serialize(n)) == n``."""
    if node is None:
        return ""
    if isinstance(node, Term):
        return term_text(node)
    if isinstance(node, Not):
        inner = serialize(node.child)
        return f"-{inner}" if isinstance(node.child, (Term, Not)) else f"-({inner})"
    if isinstance(node, And):
        return " ".join(
            f"({serialize(c)})" if isinstance(c, Or) else serialize(c)
            for c in node.children
        )
    return " or ".join(serialize(c) for c in node.children)


def to_json(node: Node | None):
    """``node`` as the mirrored fixtures spell it."""
    if node is None:
        return None
    if isinstance(node, Term):
        return {"term": [node.kind, node.value]}
    if isinstance(node, Not):
        return {"not": to_json(node.child)}
    key = "and" if isinstance(node, And) else "or"
    return {key: [to_json(c) for c in node.children]}
