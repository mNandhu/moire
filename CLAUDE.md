# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Moiré is a pnpm monorepo for organizing AI-generated images. FastAPI backend (Python 3.11+, embedded SQLite for metadata via SQLAlchemy Core, local filesystem for thumbnail + original storage, WD ONNX model for AI tagging) + Vite/React/TypeScript frontend. Frontend talks to backend via REST; every backend route lives under `/api/v1` (`API_PREFIX` in `main.py`; root `/health` kept for probes) and the Vite dev server proxies `/api/*` → `http://127.0.0.1:8000` unchanged. **No external running dependencies**: no database server, no object store.

## Commands

Run from repo root unless noted.

```bash
pnpm install                 # install frontend deps (backend uses uv, see below)
pnpm dev                     # backend (uvicorn :8000, --reload) + frontend (vite :5173) together
# Benchmarks (API/DB, browser, scan, AI, combined load): bench/README.md
pnpm e2e                     # build the UI, then Playwright e2e (packages/e2e; sandbox backend :8020, fake ComfyUI :8191, fake LLM :8192)

# Backend (Python via uv; never call `python` directly). With the GPU tagger
# installed, a plain `uv run` reinstalls the CPU onnxruntime over it: use
# `node scripts/uv-backend.mjs run ...` instead (same args), as the pnpm scripts do.
uv --directory packages/backend sync                # install deps
uv --directory packages/backend run moire run --reload   # backend only (serves a built UI too)
uv --directory packages/backend run pytest          # all backend tests
uv --directory packages/backend run pytest tests/test_scanner.py::test_name   # single test

# Frontend (from packages/frontend)
pnpm test                    # vitest run (one-shot)
pnpm test:watch              # vitest watch
pnpm -C packages/frontend test src/lib/fuzzy.test.ts   # single test file
pnpm -C packages/frontend build   # tsc -b && vite build
```

The backend's import package is `moire` (`packages/backend/src/moire`, PyPI name `moire-gallery`, command `moire`). Backend env is optional: `SQLITE_PATH` (defaults to `<MOIRE_HOME>/data/moire.db`) and `THUMB_ROOT` (defaults to `<MOIRE_HOME>/data/thumbs`); `MOIRE_HOME` is the repo root in a checkout and the OS app-data folder for an installed copy. Settings load from `<MOIRE_HOME>/.env` then (checkout only) `packages/backend/.env` (`src/moire/core/config.py`). The SQLite schema is created on startup (`ensure_schema` in `main.py` lifespan); there is no schema migration step, but a column added to `schema.py` later is added to an existing table there too (declare it nullable or with a default, SQLite's rule for `ADD COLUMN`). One-off *data* migrations run right after it (`services/tags/migrations.py` `run_pending`, recorded in the `app_settings` row "migrations"). Backend tests now include router-level **integration tests** (`tests/test_*_integration.py`) that run against a temp-file SQLite DB via the `client`/`seed` fixtures in `tests/conftest.py`.

## Domain model

**Read `CONTEXT.md` first**: it is the authoritative glossary for Library, Image, the three tag kinds, Tag-state, Rating, Scan, AI Job, Tagger. Key invariants that constrain edits:

- **Image `_id` is `{library_id}:{relative/path}`.** ID lookups normalize `/` vs `\` (`services/tags/image_tags.py` `find_image`).
- **One `tags[]` array holds three tag kinds:** AI tags unprefixed (`1girl`), manual tags `manual:`-prefixed, prompt tags `prompt:`-prefixed. AI and prompt tags may overlap and are never deduped against each other.
- **Tag names are stored with underscores** (`blue_eyes`, Danbooru style); `services/tags/names.py` `canonical_name` is the one spelling rule. Every writer and every route/filter that takes a tag from the user canonicalizes (`image_tags.canonical_tag`), so `blue eyes` = `blue_eyes`. Spaces are display only (`features/tags/lib/tags.ts` `formatTag`); `toPromptText` builds paste-into-ComfyUI text (parens escaped).
- **`services/tags/image_tags.py` is the ONLY place that mutates `tags` and recomputes the summary flags** (`has_tags`, `has_ai_tags`, `has_prompt_tags`, `rating`). It writes the ordered `tags` JSON array, the flags, and the derived `image_tags(image_id, tag, base)` join rows **in one transaction** so they never drift. `normalize_rating` is the single rating normalizer.
- **`tags` is a JSON-array column on `images` (ordered, authoritative); `image_tags` + `image_gen_terms` are derived join tables** rebuilt transactionally from it/`gen.prompt_terms` to serve `GROUP BY`/`$in`/`$all` queries. `gen.*` scalars filtered in the feed are promoted to indexed `gen_*` columns; the full `gen` subdoc stays JSON.
- **The SQLite schema (tables + indexes) is defined once in `database/schema.py`** as a SQLAlchemy `MetaData`. `database/db.py` owns the async (app) and sync (scanner) engines, sets `WAL`/`busy_timeout` PRAGMAs, and creates the schema via `ensure_schema` on startup. **Writer discipline:** SQLite is single-writer. Keep scanner write-transactions small (they batch + commit often); the file lock + `busy_timeout` is the real cross-process serializer, not the per-side Python locks.
- **`_id` columns are `COLLATE BINARY`** (`_id` is the feed's final tie-break: cursor paging compares `(sort keys…, _id)` row values and must match the old byte-order sort).

## Backend layout

`src/moire/api/` routers (libraries, images, tags, ai, rules) mounted in `main.py` under `/api/v1/<name>`. `src/moire/services/` holds the logic, one subpackage per domain. A module drops the prefix its package already says (`services/tags/index.py`, not `tag_index.py`); importers bind it under the full name (`from ..services.tags import index as tag_index`), so call sites read `tag_index.invalidate()`:

- `tags/`: tag-state (`image_tags.py`), names, kinds, the cached tag views (`index.py`), rename/merge rules, Danbooru data, sensitivity, data migrations.
- `library/`: libraries and scanning: `scanner.py` (multithreaded walk → write thumb to FS → upsert + library progress), scan writer/reconcile/incremental, watchers, `storage_fs.py` (thumbnail FS keys/paths under `THUMB_ROOT`, atomic writes, traversal guard, `delete_by_prefix`), `thumbnailer.py`, `thumb_version.py`, `blurhash.py`.
- `images/`: the image feed, search, visibility, delete, size shapes.
- `metadata/`: reading generation metadata out of files: `gen_metadata.py`, `prompt_parse.py`, `reproject.py` (prompt-tag extraction), extraction rulesets, workflow identity/signatures, ComfyUI graph text.
- `ai/`: the tagger (`tagger.py`: WD ONNX model lifecycle vs pure `select_tags` inference), `jobs.py` (queued cancellable batch tagging worker, started in lifespan), `settings.py`, and the small models a part can do without (`optional_model.py`: face detection, insight outlines, character likeness).
- `generate/`: Generate and ComfyUI: batches, jobs, compose, limits, Generators, `comfy_*` client/settings, presets, styles, recipes, remix, prompt board, `runs/` (the run engine: calibration sweeps and experiments).
- `civitai/`: CivitAI's catalogue (`client.py` the only thing that asks it, off until switched on; `catalogue.py`, `shape.py`) and which model an installed file is (`links.py`). Its rating mask always comes from the sensitivity filter.
- `characters/`: character pages, look, attire, outfits.
- top level: cross-domain pieces (`activity.py`, `app_settings.py`, `onboarding.py`, `startup.py`).

**Media delivery** streams everything from the local filesystem through the API: thumbnails from `THUMB_ROOT` (full size read in one thread hop from the key the id derives, no DB lookup, `storage_fs.read_thumb`, so anything deleting an image must also remove that file; `FileResponse` for the rest; `?size=small` serves a ~256px copy made beside the thumbnail on first ask, `storage_fs.small_thumb_path`; use it for postage-stamp previews via `lib/media.ts` `smallThumb`, never for face crops), originals via `FileResponse` from their on-disk library path. Thumbnail URLs are versioned (`?v=`, a hash of the thumbnail file's own mtime and size; `put_thumb` skips identical bytes so a rescan doesn't churn it) and served `immutable`; build them only through `services/library/thumb_version.py` (lists carry `thumb_url`; a page holding only an id uses `useThumbUrl`), since an unversioned URL is revalidated on every load. Originals support Range requests; both thumb and original have HEAD endpoints. New media endpoints should serve from the FS with a HEAD counterpart. A single exposed port covers remote access; front with nginx for TLS/static offload (see `deploy/nginx.conf.example`).

## Frontend layout

`src/` is grouped by domain, mirroring the backend's `services/` subpackages. Import across folders with the `@/` alias (`@/features/tags/lib/tags`), and within one folder with `./`:

- `features/<domain>/` holds a domain's `components/`, `hooks/` and `lib/` (pure logic and its TanStack queries, `lib/queries.ts`): `images` (gallery feed, filters, grid, `components/viewer/` for the image view), `tags` (incl. sensitivity, tag settings, `components/stats/`), `characters` (incl. outfits), `generate` (incl. prompt board, `components/workflow-setup/`, `lib/prompt/`), `metadata` (rules, workflow families, gen metadata), `civitai` (catalogue and model pages), `compare` (the pinned image and the Compare view), `ai`, `activity` (background tasks), `library`, `onboarding`, `overview`, `settings` (the Settings page's `components/sections/` and their `registry`).
- `app/`: the shell (`App`, `RootRoutes`, `PageHeader`/`PageBody`, sidebar, search palette, shortcut overlay). `pages/`: route entry points only.
- Top-level `components/ui/`, `hooks/` and `lib/` hold only what is shared across domains (design system, `useHotkeys`/`useDismiss`/`useLocalPref`, `api`/`cn`/`format`/`fuzzy`/`media`/`shortcuts`). New code goes in its domain's feature folder; move it up only once a second domain needs it.
- Imports point down only: ESLint (`no-restricted-imports`) stops shared code importing `@/features`, `@/app` or `@/pages`, and a feature importing `@/app` or `@/pages`. Features may import each other.
- `pnpm -C packages/frontend knip` reports unused files, exports and dependencies; CI runs it.

- **`features/images/lib/imageFilter.ts`** (`parseFilters`/`serializeFilters`) is the single source of truth for the gallery filter ⇄ URL round-trip; keep URL and query key in sync through it. The search is one boolean query string, `q` (CONTEXT.md, Search query), parsed by `services/images/query.py` and `features/images/lib/query.ts`, which the shared `tests/fixtures/mirrored/query_cases.json` keeps in step: change both with the fixture.
- **`features/images/hooks/useImageFeed.ts`**: one shared TanStack `useInfiniteQuery` keyed by the filter; `AllImagesPage` and `ImageView` read the same cache, so paging in one is visible in the other. The feed is newest first by file `mtime` (or oldest / top rated via `sort`), keyset-paged on `(sort keys…, _id)`; the server builds the cursor from the values it sorted on and the client passes back the `X-Next-Cursor` header as-is (`features/images/lib/imageApi.ts`). Each order in `services/images/feed.py` `SORTS` has a matching expression index in `schema.py`, built from the same `SORT_RECENT`/`SORT_SCORE` expressions; `test_image_feed.py` checks the first page walks it.
- **`lib/media.ts`** lazily resolves a media URL; with FS-backed thumbnails it is effectively a passthrough (the HEAD probe detects a plain image response and returns the endpoint as-is). Kept for future modes that need a per-tile resolve.
- Pure logic lives in a `lib/` folder (the feature's, or the shared one) with colocated `*.test.ts` (fuzzy, gen, gridNav, masonryLayout, imageFilter, ai). Prefer adding pure functions there with tests over logic inside components.
- `features/images/components/VirtualizedGrid.tsx` + `masonryLayout.ts` compute row spans from width/height for a stable, reflow-free grid.
- **No native browser menus.** Never use `<select>`, `<datalist>` or other browser-drawn pickers and menus: use `components/ui/Picker.tsx` (fuzzy search on long lists, groups, custom trigger) or `DropdownMenu`, `DateField` for a day (not `<input type="date">`), and `TagSuggestList` for autocomplete of tags (the CivitAI search has rows of its own, `CatalogueSearch`). Native controls only where nothing else can do the job (a file picker).
- **Shared parts before new ones** (`components/ui/`): `Segmented` for a few choices side by side (`onRadioKeys` for a radio row with its own look), `Popover` for a panel at a button, `Drawer` for one at the page's side, `Dialog` (`placement="full"` for images), `Disclosure` / `FoldChevron` for what folds, `NumberStepper`; `LibraryImage` for an image by id, `useSwipe`, `useCopy`, `plural` (`lib/format.ts`), `PHONE` / `TOUCH` (`lib/screen.ts`).
- **No native `title` tooltips.** Name an icon-only control with `aria-label`. Hover text goes in `components/ui/Tooltip.tsx`, and only when it earns it: why a control is off, a caveat, a chart value, a hidden label (`bubble` for short labels). Don't restate the visible text or spell out a truncated name.
- **Keep the e2e suite in step with the UI.** When adding or changing UI functionality, add or update the Playwright specs in `packages/e2e/tests` (and the Covered / Still to cover lists in `docs/dev/e2e-scenarios.md`) in the same change; a renamed button or label breaks their role/label selectors. Run `pnpm e2e` before committing UI work.

## Gotchas

- Use the engine helpers from `database/db.py` (`async_conn`/`async_tx` async, `sync_conn`/`sync_tx` for scanner/reproject threads) with the table objects in `database/schema.py` (imported as `t`); don't open connections ad hoc. All writes go through the `*_tx` helpers.
- Keep list responses minimal via column `select(...)` projections; return full rows only when needed.
- `tags` GET aggregation is cached (`services/tags/index.py`; past its ~30s TTL with no write since, a view is served while one build replaces it). **Invalidation is structural. Don't clear it from call sites.** Async tag writes dirty it via `image_tags`' transaction owners; the sync path leaves it to whoever owns the transaction (reprojection soft-invalidates per write commit in `_flush_batch` and hard-invalidates once when the run ends, `reproject._run_writes`). A new writer that owns its own transaction must call `tag_index.invalidate()` *after* it commits. A bulk background writer (the AI job: `replace_ai_many(..., bulk=True)`, written behind the next inference and closed before the job ends) only soft-invalidates, so views may lag it by their soft window (ten times the view's last build time, 15 s to 60 s) instead of rebuilding per image, and must end the run with `image_tags.end_bulk_writes()`. `invalidate(refresh=True)` (the AI job's end, one image's AI tagging) bumps the generation but not the floor, so readers get the previous view while one build replaces it (one soft writes passed only while younger than `_STALE_MAX_SECONDS`), and a build begun before it still stores, served stale; it is opt-in only, for writes nobody waits to see: never for the sensitivity filter (some cache keys leave the filter out) or a user's own edit, and `invalidate` itself makes it strict while the filter is on (`refresh_allowed_when`). A re-tag's `clear_ai` is a soft write its job ends on every path (`ai/jobs.py` `_note_end`). Read a new view through `tag_index.cached(name, key, build)`: it serves a soft-stale view while one background build replaces it and shares one build between concurrent misses.
- **Reprojection skips rows whose inputs are unchanged.** A non-forced library, by-signature or full run only reads raws whose `image_gen_derived.derive_key` stamp differs from the run's key (ruleset, extraction settings, merge/split rules, `gen_metadata.DERIVE_VERSION`). So a code change to what extraction derives (or to the prompt-tag mirror: `to_prompt`, `with_replaced_prompt`, `base_of`) reaches existing rows only through a reprojection-only migration entry (`services/tags/migrations.py`, run forced) or a `DERIVE_VERSION` bump. Write `image_gen_raw` only through `scanner.write_gen_raws`, which clears the stamp.
- In `content-visibility:auto` is a known paint-gap hazard in the virtualized grid (see project memory); avoid reintroducing it.
