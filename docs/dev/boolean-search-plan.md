# Boolean gallery search

Status: built 2026-12-07 (backend, frontend, e2e + docs commits after 8f1cf59a), unpushed. Not yet reviewed. Typing a multi-word file or prompt search needs a quote (`"filler 04`); suggestions search inside it.

The gallery search box becomes one boolean query, typed like a log search
(Datadog): terms side by side are ANDed, `or` / `and` between them, `-` for
NOT, brackets for grouping. It replaces the per-kind search lists and the
global Match any. Picked look: **C, typed query whose terms become chips**
(operators and brackets show as glyphs between the chips; mockup page in the
session that made this plan).

No backwards compatibility: Moiré has no real user base yet, so old gallery
links (`tags=`, `character=`, `logic=`...) simply stop filtering.

## Goals

- `char:furina (black_tuxedo or suit) -hat` works, typed or built by clicks.
- Every search term kind takes part: tags, tag patterns, characters, loras,
  embeddings, outfits, file names, prompt text.
- The URL alone rebuilds the view, chip order included (today the order
  lives in sessionStorage, `GalleryToolbar` `CHIP_ORDER_KEY`).
- The sectioned suggestions (Partial match, Characters, Tags, Libraries,
  Files, Prompt contains...) keep working for the term under the caret.

Out of scope: the filter panel's prompt terms (`pterms` / `plogic`), the
library / checkpoint / workflow filters (single-valued, they stay filter
fields: typing `library:x` still sets the library tab and leaves no chip).

## Grammar (one spec, two parsers)

```
query   := or
or      := and ( OR and )*
and     := unary ( [AND] unary )*        # side by side = AND
unary   := ( '-' | NOT ) unary | primary
primary := '(' or ')' | term
term    := [kind ':'] value              # value: bare word or "quoted"
```

- Precedence: NOT > AND > OR, as in standard boolean logic and Datadog.
  `a b or c` is `(a b) or c`.
- Operators are case-insensitive words `and`, `or`, `not`, standalone. A
  term spelled like one is quoted: `"or"`.
- **Brackets only count standalone.** A `(` opens a group only where a term
  could start (start, after whitespace, `(`, `-`). Inside a term, brackets
  balance within the term: `furina_(genshin_impact)` is one term, and a `)`
  that would unbalance the term ends it and closes a group:
  `(suit or furina_(genshin_impact))` parses as intended.
- `-` negates the term or bracket right after it, no space: `-hat`,
  `-(a or b)`. A term that starts with `-` (the `-_-` tag) is quoted.
- Quotes: `"..."` for values with spaces or reserved spellings
  (`in-prompt:"long hair"`, `outfit:"Rival coat"`, `file:"my pic"`);
  `\"` and `\\` escape inside.
- Kinds: `character:`/`char:`, `lora:`, `embedding:`/`emb:`, `outfit:`,
  `file:`, `in-prompt:`, and tag sources `ai:` (AI only), `manual:`,
  `prompt:` (prompt tags). A bare value is a tag from any source (today's
  `any:`), or a tag pattern when it holds `*`. `library:`, `model:`,
  `workflow:` are not query terms (see Out of scope).
- The URL carries the query **as the user wrote it** (tokens joined by one
  space, so brackets and `and` the user typed survive). A serializer
  (lower-case `or`, implicit AND, minimal brackets and quotes,
  parse(serialize(ast)) == ast) is for the link builders only; the input
  never rebuilds its chips from a re-serialized query.
- Only known kind words make a prefix (`char:`, `lora:`...); any other colon
  is part of the value, so `:d`, `;)`, `nier:automata` stay one tag term.
- `library:`, `model:`, `workflow:` are refused anywhere but as a top-level
  AND term (lifting one out of an `or` or a `-` would change the meaning).
- Limits (backend enforces, frontend mirrors to show the error early): at most
  50 terms, nesting depth 8, per-kind value rules as today (tag <= 128 chars,
  pattern >= 2 letters, file/prompt text non-empty, <= 200 chars, <= 10 outfits).
- Errors: unclosed / stray bracket, operator with nothing on one side,
  empty brackets, `-` with nothing after, unknown limits. The frontend keeps
  the last valid query applied and marks the bad spot; the backend answers 422.

A property test runs over real names: the tagger's vocabulary and the
library's distinct tags (prompt tags included): for each, `term(kind, value)`
-> serialize -> parse gives back exactly one Term with that value. It
settles `:d`, `;)`, `>_<`, `-_-`, `(9)` and whatever prompt tags hold.

A shared fixture, `packages/backend/tests/fixtures/mirrored/query_cases.json`
(input text -> AST as JSON, or error code), is read by both `pytest` and
`vitest`, as `image_payloads.json` already is, so the two parsers cannot drift.

## Backend

- `services/images/query.py` (new, pure): tokenizer, parser, AST
  (`Term(kind, value)`, `Not`, `And`, `Or`), canonical serializer, limits.
- `FeedFilter`: `q: str | None` plus the parsed `query` (set in
  `__post_init__`, errors as `FeedFilterError`). Removed: `tags`, `logic`,
  `character`, `tag_match`, `lora`, `embedding`, `outfit`, `name`, `ptext`.
  `no_tags=1` beside a query with any positive tag term is refused, as with
  `tags` today.
- `_resolved`: walks the terms once, resolving characters (`names_of`),
  patterns (`_tag_match_bases`) and outfits (`wear_rule`) into a per-term map
  (`resolved_terms`), with the existing `TAG_MATCH_CAP` over the whole query.
- `feed_where`: `_search_conds` becomes `_query_cond(node)`: each term kind
  keeps its current SQL (EXISTS on `image_tags` by tag / base, `image_loras`,
  `image_embeddings`, `wear_condition`, `name_matches`, `prompt_matches`);
  `And` / `Or` / `Not` map to `sa.and_` / `sa.or_` / `sa.not_`.
  **NULL-safe leaves:** every leaf is an EXISTS or a coalesced boolean, since
  `NOT` over a predicate on a nullable column (prompt text, file name, an
  outfit's wear condition) is NULL and would drop the row; e.g.
  `-in-prompt:x` must keep images with no prompt. NOT of an unknown
  character / outfit (false today) matches everything: correct, kept.
- `_drive_by_rarest`: drives only by **required** positive terms: tag,
  character and pattern terms reached from the root through `And` nodes
  only (never under `Or` or `Not`). An all-AND query drives exactly as today;
  a root `Or` drives by nothing (today's Match any). Replaces `_any_of_search`.
  `test_image_feed.py`'s plan checks must keep passing.
- `tags/kinds.py` `tag_match_groups` goes; `expand_search_tag` stays (a tag
  term's ids).
- API `feed_filter`: one `q` param replaces the nine lists and `logic`.
- Callers outside the app code that tsc won't catch: grep the old params
  across `packages/e2e` (e.g. `tag-page.spec.ts` reads
  `/images/ids?tags=any%3Asolo`), `bench/`, `scripts/`, `docs/`.
- Tests: rewrite filter params to `q` (mostly mechanical; `seed(tags=...)`
  is unrelated and stays); new `test_query.py` (parser, serializer, mirrored
  cases); feed integration tests for OR, NOT, brackets, NOT of a character
  (all of its names), NOT inside OR, driver choice under each shape.

## Frontend

- `features/images/lib/query.ts` (new, pure, tested): the same tokenizer,
  parser, AST, serializer and limits, plus helpers the app links with:
  `term(kind, value)` (quoting), `allOf(...terms)` (an AND query), and
  `queryTerms(ast)` for counts / context names.
- `Filters`: `q: string` (canonical text) replaces `tags`, `logic`,
  `character`, `lora`, `embedding`, `outfit`, `tagMatch`, `name`,
  `promptText`. URL param `q`. `searchTermCount`, `withoutFilters`,
  `hasActiveFilter`, `galleryContext` read it. The Match any option and chip
  go.
- `features/tags/lib/searchTerms.ts`: `searchTerms` / `withSearchTerms` /
  `keepOrder` go; what stays is the kind table and the resolve step that
  turns a committed term's typed name into its stored value (character tag,
  lora spelling, outfit id), and that pulls `library:` / `model:` /
  `workflow:` out into their filter fields.
- Outfit terms store the outfit id (`outfit:<id>`, `outfit:default:<char>`);
  the chip shows the name, as today.
- Every link into the gallery (about 25 `galleryHref` call sites: character
  and tag pages, Discover, Overview, TagPanel, GenPanel, MadeWithChips,
  outfits, Ctrl+K search, empty gallery, rules...) builds `q` with
  `allOf(term(...))`. The character-page look chips become
  `char:x look`.
- **`QueryInput`** (new, gallery only; `TagSearchInput` stays for Bulk tag
  and the filter panel):
  - Model: a list of tokens (term chip, `or`/`and` glyph, bracket glyph, `-`
    folded into its term as a NOT chip) plus a caret index between tokens and
    the text being typed there. Chips wrap onto more lines.
  - Typing: the text at the caret feeds `gallerySuggestions` as today
    (a leading `-` or `(` is set aside first). Enter / Tab / a picked row
    commits the text as a term chip in place (resolved as above). **A space
    separates terms (space = AND, decided 2026-12-07)**: the draft text goes
    through the same lexer as a paste, so typing and pasting never differ.
    Inside an open quote a space is part of the value. Multi-word names are
    typed with underscores (`blue_hair`) or picked from the suggestions,
    which insert the term quoted when it needs it (`outfit:"Rival coat"`,
    `in-prompt:"long hair"`). Shift+Enter keeps "every tag holding the text".
  - Clicking a chip opens it as text at its place, with completion; Enter /
    Tab / pick turns it back into a chip, Escape restores it.
  - Backspace on empty text opens the token before the caret as text;
    Left / Right on empty text move the caret between tokens.
  - Pasting a query parses it into tokens.
  - `QueryInput` owns its token state; each change joins the tokens and,
    when they parse, applies them (`setFilters({ ...filters, q })`). While
    they don't, the last valid query stays applied, the half-typed tokens stay
    on screen, and the bad token / bracket is marked with the reason in a
    tooltip. It re-syncs from `q` only when `q` changes from outside (a link,
    Back).
- Chip labels as today: kind label (Character, LoRA...), the tag group for a
  plain tag, the NOT chip in its own colour, `OR` in the accent glyph.

## Tests and docs

- vitest: `query.test.ts` (mirrored cases, round trip, quoting, bracket
  rule, limits), `QueryInput` behaviour (commit, operators, click-to-edit,
  backspace, paste, invalid query kept unapplied), link builders.
- e2e: update the specs that read old params (gallery: tag search URL, Match
  any, chip order; tag-panel; outfits; discover; view-context; tag-page's
  character chip); add a spec for OR, NOT, brackets, click-to-edit and the
  URL rebuilding the chips. `docs/dev/e2e-scenarios.md` in step.
- `CONTEXT.md` (Image filter) and `CLAUDE.md` (the filter/URL note) describe
  the query.

## Commits

1. The character-chip fix already in the tree (`characterFilters` uses
   `character:`), on its own.
2. Backend: query parser, `FeedFilter.q`, SQL, driver, tests.
3. Frontend: `query.ts`, `Filters.q`, link builders, Match any removed.
4. Frontend: `QueryInput` replacing the gallery's `TagSearchInput`.
5. e2e + docs.

## Review findings (Codex, 2026-12-07) and what the plan does about them

1. Typing vs paste disagreeing: one lexer for both, chips and error spans
   derived from its parse (decided with the space question below).
2. Unresolved terms under NOT: an unknown **outfit** id is a term error
   (422 / marked chip), not a silent false that `-` turns into "everything".
   A character keeps today's fallback (`char:dog` = the `dog` tag); `-char:x`
   negates the whole alias-group EXISTS. Tests: canonical-only and
   alias-only images under `-char:`, no-prompt images under `-in-prompt:`.
3. Draft vs applied: `QueryInput` keeps a draft apart from the applied `q`.
   A server 422 (a valid pattern over the expansion cap) marks the draft and
   puts the last applied query back; a malformed deep link opens with the
   error shown and the feed **not** fetched unfiltered.
4. Scope commands (`library:`...) under OR / NOT: refused before any filter
   field changes, on paste too (already above).
5. Literal forms: a kind prefix counts only at the start of a term; a quoted
   value is literal (`"star*"` is the tag, not a pattern; `"(9)"`, `":)"`,
   `"-_-"` are tags). Whitespace is ASCII space / tab / newline only;
   operator words fold ASCII case; lengths count code points
   (`len()` / `[...s].length`). Mirrored fixtures add `:d`, `^_^`, `>_<`,
   `"(9)"`, `":)"`, `"-_-"`, escaped quotes / backslashes,
   `outfit:default:furina`, and a deep `-` chain against the depth cap.
6. SQLite bind budget: count the binds a query renders (twice for the
   grouped view, plus the panel's) and skip the id driver when its ids would
   push past a budget well under 32,766; test `rare (a or -b)` vs
   `(rare a) or -b`, with and without `pterms`.
7. `no_tags`: no guard. Untagged stays an outer `has_tags IS FALSE` and the
   query runs inside it (`no_tags=1&q=prompt:lake` can match).
8. Outfits by id end to end (suggestion rows, chip edits); same-named
   outfits disambiguated in the suggestions. Links that add to an existing
   query compose ASTs (`and(base.q, term)`), e.g. MadeWithChips on a
   character page keeps `char:x`. Also update the direct filter readers:
   TagPanel's image feed, the panel's LoRA / embedding pickers, Clear search
   (`emptyGallery.ts`).
9. Visibility: pattern expansion reading raw tags (hidden ones included) is
   today's behaviour and stays out of scope; a parity test runs one nested
   query across feed, groups, ids and random, before and after tightening
   sensitivity, with a group whose newest member fails the query.

## Open questions

- Should a NOT-only query (`-hat`) be allowed? Yes: everything without the
  term (the rest of the filter still scopes it).
