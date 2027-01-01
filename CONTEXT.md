# Moiré: Domain Context

Glossary of the core domain concepts and the modules that own them. Keep names
here in sync with the code; when a module is named after a concept, the concept
belongs in this file.

## Concepts

- **AI Insights** compare the prompt and tagger results with the image. A finding may contain up to four **regions** in the displayed image orientation, each a `[left, top, right, bottom]` rectangle in fractions of width and height from the top left. Absent and whole-image findings have no location. Older checks remain valid and Check again can add locations. A prompted character the tagger didn't see is judged by their usual look: the recipe's identity tags with the user's edits, less what the image's own prompt changes or keeps out. One with no look left to know them by isn't judged, and is out of the count. For an image Moiré queued the check is also told the character and outfit picked for it, as its batch sent them, so other clothes than those count against it unless its prompt asks for them. Pointing at a finding lifts its regions off the picture while the rest dims: along the real outline where there is one (Insight outlines), else through a soft window. (`services/llm/feedback.py`, `features/llm/components/Locations.tsx`)

- **Library**: a root directory of images registered for indexing. Owns scan
  progress state. (`api/libraries.py`, lifecycle in `services/library/ops.py`,
  `models/library.py`)
- **Image**: one indexed file. Id is `{library_id}:{path-relative-to-root}`.
- **Tag**: a label on an image. Three kinds share one `tags` array:
  - **AI tag**: produced by the tagger, stored unprefixed (`1girl`).
  - **Manual tag**: user-applied, stored with a `manual:` prefix.
  - **Prompt tag**: extracted from generation prompts by reprojection, stored
    with a `prompt:` prefix (`prompt:masterpiece`). Owned by reprojection, not the
    user; mirrors `gen.prompt_terms` (which stays the fast search field). AI and
    prompt tags may overlap (e.g. `1girl` and `prompt:1girl` coexist); they are
    distinct kinds and are never deduped against each other.
  - **Tag name**: every kind is stored in one canonical spelling, words joined
    by underscores (`blue_eyes`, `hu_tao_(genshin_impact)`), the WD tagger's
    own vocabulary. `blue eyes` and `blue_eyes` are the same tag. Owned by
    `services/tags/names.py` (`canonical_name`); `image_tags.canonical_tag`
    applies it to a prefixed tag. The UI shows underscores as spaces
    (`features/tags/lib/tags.ts` `formatTag`), and kaomoji (`^_^`) keep theirs.
- **Tag rename / merge**: renaming a tag onto a new name, or onto an existing
  one (a merge). The kind is kept. AI tags are never renamed (fixed,
  deterministic vocabulary). Manual tags are rewritten once
  (`image_tags.rename_manual`). Prompt tags are rebuilt by reprojection, so a
  merge is stored as a **Merge rule** (`tag_rules`, `from -> [to]`, kept one
  hop) that reprojection applies to the extracted terms. A **Split rule** is
  the same row with several targets (`long_white_hair` -> `long_hair`,
  `white_hair`). Owned by `services/tags/rename.py` (writes) and
  `services/tags/rules.py` (reads, `apply_rules`); `/tags/rules` in the API,
  `useTagRules` in the frontend. Code never calls these *aliases* (that word
  is a Danbooru alias or a character's bare name). Not to be confused with a
  **Ruleset**: what the Rules tab of a workflow's page (`gen_rulesets`) edits, one
  workflow signature's extraction rules saying where its prompt and fields
  are. Merge rules live on the Tags page.
- **Suggested merge**: a merge or split rule for a prompt tag that isn't a
  Danbooru tag, read from Danbooru's list: its alias, a respelling, colour
  plus thing as one tag, a split per describing word, or the colour dropped.
  Only suggested; the user accepts them on the Tags page.
  (`services/tags/canon.py`)
- **Tag-state**: the invariant binding `tags` to its summary flags:
  `has_tags` (any *curatable* tag, meaning a non-`prompt:` tag, so prompt-only images
  stay "Untagged"), `has_ai_tags` (any tag that is *neither* `manual:` nor
  `prompt:`), and `has_prompt_tags` (any `prompt:` tag), plus `rating`.
  Owned by `services/tags/image_tags.py`, the single place that mutates tags and
  recomputes the flags, so they can never drift. Its two transaction owners also
  dirty the **Tag index**; the sync path (`replace_prompt_sync`) leaves that to the
  caller that owns the transaction, i.e. `reproject._flush_batch`, once per batch.
- **Tag index**: the aggregated views *derived* from Tag-state: the grouped tag
  counts (per stored tag, or collapsed across sources into one `any:<base>`
  entry counting distinct images), the per-tag **mosaic samples** (a pinned
  `tag_meta` thumbnail first, then a fixed per-tag shuffle), and the Tags
  page's own views: `browse` (one entry per tag name, sources merged,
  optionally one source) and a per-tag `detail` (counts by source, use over
  time, loras, workflows, related tags). Samples, `browse` and `detail` leave
  quarantined images out, like the feed (`image_tags.not_quarantined`), so a
  count matches its gallery link. A **pinned cover** belongs to the tag name,
  not to a source (`tag_index.pin_key`). All are memoized with a short TTL
  except `detail`. **Invalidation belongs to the index, not its callers**
  (`services/tags/index.py`): tag writers dirty it once their transaction has
  committed, so a new writer cannot forget to. A cached entry is valid only
  within its TTL *and* its generation, which also means a read that started
  before a write cannot store its stale result afterwards. The mirror of the
  Tag-state single-owner rule, one level up.
- **Tag category**: character or general, from the tagger's word list
  (`selected_tags.csv`, category 4 = character). A prompt tag spelled like a
  listed character counts as one too. A bare name without its series
  (`furina` for `furina_(genshin_impact)`) counts only when the library backs
  it: most of its visible images also carry the series tag or the full name,
  so ordinary words that happen to be characters (`sunny`, `white_rabbit`)
  don't. No downloaded model, no characters. The user's say on a character
  page (`characters.kind`) beats the list both ways. (`services/tags/categories.py`;
  the library check and the one "is a character" rule are
  `services/tags/character_names.py`)
- **Character page**: one character at `/characters/:tag`, any of its names
  leading there. A bare name folds into its full name when both are in the
  library (an *alias*, counted as one). Its colour comes from hair and eye
  tags (solo images when there are enough), never pixels, unless the user
  picks one; its signature tags are the tagger's general tags common on its
  images and rare elsewhere, read from its solo images when there are
  enough of them, trusted only when the share holds up for that many images (so a
  one-off tag on a 3-image character is dropped), and keeping one hair and
  one eye colour (two with `multicolored_hair` / `heterochromia`). The page
  shows only the look and outfit ones (body, animal traits like `cat_girl`
  and `tail`, and what they wear): scene, framing, pose, expression
  (`@_@`, `closed_eyes`), props and tags the groups can't place, common to a
  few images of one set, aren't a look.
  Few images shows a "may be off" note. The avatar is the tag's cover pin; one
  made by hand from a picture has that picture until they have an image
  (`services/characters/picture.py`, under the sensitivity filter like any). The
  `characters` table holds only overrides. (`services/characters/pages.py`; the
  look statistics in `services/characters/look.py`)
- **Face detection**: an optional anime face model (YOLOv8 nano, ONNX,
  downloaded from Settings > Tagging) that finds the face in each
  character's avatar, in a background worker, kept in `image_faces`. Avatars
  crop to it; a centre the user sets wins. Several faces: the largest
  confident one, so a hand-set centre fixes shared images.
  (`services/ai/face_detect.py`, `features/characters/lib/character.ts` `avatarCrop`)
- **Insight outlines**: an optional model (MobileSAM, ONNX, downloaded from
  Settings > Tagging or the welcome steps) that finds the outline of what an
  AI insight points at, from the thumbnail and the region's box. Traced after
  each check, or on the first look at an older one, and kept in
  `image_outlines` for that check only. A region without a clean outline is
  kept as such; a model that is missing, switched off or failing keeps
  nothing, so it is tried again. The sensitivity filter hides a finding's
  outline with the finding. (`services/ai/outline_model.py`,
  `services/llm/outlines.py`, `features/llm/lib/outlines.ts`)
- **Character likeness**: an optional model (CCIP, ONNX, offered like the
  insight outlines) that measures how alike two anime characters are. It
  breaks a tie between two images of an experiment with references, and only
  when it sees their character in one of them.
  (`services/ai/likeness_model.py`, `services/llm/matching.py` `nearer`)
- **Rating**: one of `-`, `general`, `sensitive`, `questionable`, `explicit`.
  Normalized in one place (`image_tags.normalize_rating`) and written only
  through `image_tags.set_rating` (with `set_score` / `set_quarantine` for the
  other per-image scalars), so the single-owner rule holds; routers never
  assemble the UPDATE.
- **Generation metadata**: the AI-art data embedded in an image file by the
  tool that made it. `services/metadata/gen_metadata.py` owns both halves: `read_gen_raw`
  **captures** the raw doc from an open image (the only PIL-touching step; the
  scanner calls it at open time so the ordering can't be got wrong), and
  `extract` **derives** the structured `gen.*` fields from that stored raw, so
  reprojection never touches disk again. All format knowledge, ComfyUI's two
  PNG text chunks, A1111's `parameters` chunk, and A1111's EXIF `UserComment`
  with its charset prefixes, sits behind the pure `gen_raw_from_embedded`,
  which takes the embedded sources as plain values so every branch is reachable
  from a table test.
- **Runtime-built prompt**: a prompt assembled while the workflow runs (a
  captioner's output joined to fixed text), so the graph never holds it. The
  extractor walks upstream from the sampler (`comfy_text.resolve_text`):
  literal text, then the text computed from the graph's string nodes
  (`services/metadata/text_eval.py`: literals, find/replace, regex extraction, joins;
  exact or nothing), then text a display node (pysssss ShowText and kin)
  recorded for that node (`display_cache`, from the graph's `text_0` or the
  editor workflow's widget value), then links, SDXL `text_g`/`text_l`, string
  widgets, and concat nodes joining whatever parts resolve. A display node's
  record is written when the prompt is *queued*, so it holds the previous
  run's text; computed text beats it everywhere, pins on a display path
  included (`gen_metadata.pin_value`).
- **Guessed prompt**: a ComfyUI prompt or negative that neither the sampler
  walk nor the user's pins found (remote queues, custom-node pipelines), picked
  from the graph's texts by keyword match (`services/metadata/prompt_guess.py`). Each
  text is scored by the positive/negative keyword lists (Settings › Prompt
  Guessing, `app_settings` row "extraction"); a side needs more hits than the
  other, and shown text beats static widgets, then more hits, then longer.
  `gen.guessed` names the guessed fields; the UI labels them "Guessed". A
  guess only ever fills an empty field.
- **LoRA**: an add-on network an image was generated with, recorded as
  structured data (`gen.loras = [{name, strength}]`), never as a tag. From
  ComfyUI lora-loader nodes (LoraLoader, rgthree Power Lora Loader, stackers;
  zero-strength or switched-off entries skipped) and A1111 `<lora:name:w>`
  prompt tokens. `name` is the file name without folders or extension. The
  derived `image_loras` rows serve the LoRA feed filter and its counts.
  (`gen_metadata.comfy_loras` / `prompt_loras`)
- **Embedding**: a textual inversion a prompt names, ComfyUI's
  `embedding:name` (or `<embedding:name>`), recorded as structured data
  (`gen.embeddings = [{name, negative}]`, from both prompts), never as a tag.
  `name` drops folders and extension and keeps its case. The derived
  `image_embeddings` rows serve the embedding feed filter and its counts.
  Bare A1111 embedding names read as ordinary words.
  (`gen_metadata.prompt_embeddings`)
- **Prompt parsing**: turning prompt text into prompt tags, best effort. Prompts
  are hand-written and often malformed, so `services/metadata/prompt_parse.py` never
  rejects input: it reads emphasis groups the way ComfyUI does, cuts pieces at
  separators and group edges, and classifies each as **tag**, **prose** (a
  sentence fragment: stays in the prompt, never a tag) or **noise** (leaked
  settings, joiners, stray weights). The raw prompt is never changed, so a
  parser improvement reaches existing images by reprojection (a named
  `tag_migrations` step).
- **Prompt weight**: how strongly the prompt asked for a prompt tag, read from
  its emphasis by the rule of the tool that made the image (`gen.source`):
  ComfyUI weighs only a closed `(...)`, x1.1, and an explicit `(...:w)`
  replaces the weight around it; A1111 multiplies every `(` (x1.1 or its
  `:w`) and divides by 1.1 per `[`. `{...}` and a bare `smile:1.05` are text
  to both. Stored beside the tag, never in it: `gen.prompt_weights`
  (`{term: weight}`, positive prompt only, terms not at 1, through merge
  rules) and the `weight` column of `image_gen_terms`.
  (`prompt_parse.Piece.weight`, `gen_metadata.prompt_weights`; the frontend's
  `promptOutline` reads Generate's prompt with the ComfyUI rule.)
- **Scan**: discovering a library's files, indexing them, and **reconciling**
  away images that vanished from disk. (`services/library/scanner.py`, with
  `thumbnailer.py` and the watcher's `scan_incremental.py`;
  `scan_reconcile.reconcile_stale` is the pure deletion-decision step.) The scan's batched
  transactional writer is `services/library/scan_writer.py` (`ScanWriter`: accumulate,
  flush every N, flush the remainder); the bounded-concurrency worker loop is
  `services/library/batch_pool.py`.
- **Thumbnail**: a WebP render of an image stored on the local filesystem under
  `THUMB_ROOT`. (`services/library/storage_fs.py`)
- **AI Job**: a queued, cancellable batch tagging unit. (`services/ai/jobs.py`)
- **Notification**: finished work someone waits on, told to them: a scan
  they started (a rescan, a new library, also one asked for while a
  watcher's scan ran; not a watcher's own), an AI Job of more than one
  image or of the filter's unknown images (not auto-tag's, not a cancelled
  one) and a generate batch (not a test run, not one cancelled). The server
  announces each (`services/activity.announce`, the activity poll's
  `events`); the UI shows a toast while its tab is looked at, and a system
  notification while it is hidden or its window unfocused, when turned on
  in Settings > Appearance (`useActivityNotifications`). A system
  notification, and a toast while the sensitivity filter is on, names a
  batch by its number only: its name can hold prompt words.
- **Tagger / Model**: the WD ONNX model. Load/idle-unload lifecycle and the pure
  inference step `select_tags` live in `services/ai/tagger.py`; model **download**
  (HuggingFace fetch, progress, cancel) is its own dependency-free module
  `services/ai/tagger_download.py` (also home to `model_target`, the one place the
  `(model_repo, cache_dir)` default is resolved). The API's combined model status
  is assembled once by `ai_tagger.model_status_view` so routes don't reach into
  the managers' internals.
- **AI Settings**: persisted tagger knobs; validation is pure
  (`ai_settings.clean_settings_patch`). (`services/ai/settings.py`)
- **Image feed (backend)**: how an Image filter becomes SQL. A `FeedFilter`
  validates its own inputs on construction (`FeedFilterError` → HTTP 422);
  `feed_where` builds the WHERE clause; `list_feed` / `list_groups` run the
  cursor-paged feed and the batch-collapsed grouped view. The feed and grouped
  view share one builder so they can never drift. (`services/images/feed.py`)
  The grouped view's "batches" are **groups** (`images.gen_group_id`): for a
  Moiré output its Generation batch, one press of Queue (`batch:<id>`,
  `generate/image_batch.py`); for any other image, and a test run, what its
  metadata says (`gen.group_id`: same workflow signature, positive prompt and
  checkpoint). An image two batches returned is in the later one's group, and
  whatever drops a request's outputs regroups the images in the same
  transaction (`regroup`). The viewer's "This batch" strip reads the group too,
  so a tile and the strip agree; a batch's Generation page (`gen_batch`) lists
  all it returned. A batch's tile opens in the whole
  grouped list, which the arrows walk; one batch alone is its Generation page
  or a `group_id` link.
- **Attire tag**: a general tag naming something worn (`serafuku`,
  `thighhighs`), from a list built from Danbooru's attire tag groups and
  limited to the tagger's vocabulary. Each carries its group (headwear,
  legwear, ...). The list is a slice of the **tag-group list**
  (`data/tag_groups.json`, built from the whole `tag_groups` wiki hub by
  `scripts/build_tag_groups.py`): every tag keeps its category (body, attire,
  ...), its most specific group and its other places. Attire is a set of
  groups, not one category. (`services/characters/attire.py`)
- **Prompt board**: Generate's Prompt read as a board under its text: each
  tag in the part of the scene it sets (subject, hair, eyes, expression, body,
  attire, pose, framing, background, lighting, style, other, quality), so a
  tag that pulls a picture the wrong way, or a part left unsaid, shows. Each
  box suggests and takes its own tags; the text stays the one source. A tag's
  section comes from the tag-group list (through the facets) and from
  **Danbooru's tag list**: every Danbooru tag with 20+ posts, its category,
  post count and aliases (`eyes_closed` is `closed_eyes`), downloaded on first use
  into the model cache and refreshed quarterly (`services/tags/danbooru.py`).
  A name in neither list is **unknown**. The aliases serve the board only:
  library tags never go through them. A box sets the tags of the other layers
  (a character, the Prefix, the LoRAs' words) apart from the Prompt's own, and
  a tag sent more than once says on hover who else sends it, and Clean up takes
  it out of the Prompt.
  (`services/generate/prompt_board.py`,
  `features/generate/lib/prompt/promptOutline.ts`, `features/generate/components/PromptBoard.tsx`)
- **Outfit**: a named set of attire tags saved from an image (that image is
  its thumbnail), for the character it was saved under, or shared with all
  characters. User-made; suggested groupings come later. An image **wears**
  it when it carries two thirds of its tagger-checkable tags and, for a
  character's own outfit (saved or their Default), that character under any
  of their names, merged ones included; a shared outfit or a starter is worn
  by anybody. The outfit's thumbnail always counts
  (`services/characters/outfit_wear.py`).
- **Starter outfit**: one of the general outfits that ship with Moiré
  (`data/starter_outfits.json`, a cover each), listed under Starter in the
  Outfit picker and on the Outfits page so a new library has outfits to pick
  before any are saved. Worn as it is (outfit id `starter:<id>`); "Save as my
  outfit" copies it into an ordinary Outfit. For a character, its cover is
  their best image wearing it, if any, else the shipped one
  (`services/characters/starters.py`).
- **Character recipe**: what picking a character puts in a prompt: the
  character tag (full name), its **identity tags** (signature tags that are
  body features, not attire, expressions or passing eye states), a default outfit (its attire signature tags, swappable
  for a saved Outfit), and a LoRA with strength for each base model it has one
  for (the one most used where the character was prompted *and* the tagger
  confirmed it, weighted by score), or none. Generate sends the one for the
  checkpoint's base model, else for the nearest it is built on, else the one
  for any base model.
  Computed from the library; the user's edits (drop a tag, pick a LoRA or
  "No LoRA" for a base model) are stored on top and win. A recipe is **weak** when the tagger seldom confirms
  the character on images that prompted it; the rate is shown with and
  without the LoRA.
  A character only the tagger lists, with no image yet, has a recipe of just
  its name.
- **Merged character**: a character page folded into another's (`character_folds`,
  read where pages are grouped): an outfit's own tag
  (`kamisato_ayaka_(springbloom_missive)`) is one more name of the character.
  New character takes such tags along before any image has them; the merge holds
  once one does. (`services/characters/merge.py`)
- **Character guess**: a character the composer offers for its prompt. A
  remix takes one the prompt surely names (the full name, the name beside
  its series, or a name of several words the library has) by itself; a one-word
  name, one in a sentence, or a look (enough of a character's identity tags,
  the rare ones counting more, and nobody else near) is only offered.
  (`services/generate/remix.py` `named_characters`, `character_guess.py`)
- **Prompt blocks**: how the composer holds a prompt: Base (the Generator's
  own text), Character (a recipe), Outfit, and Extra (free tags), joined in
  that order when queued. Swapping a character or outfit swaps only its block.
  The negative has Base and Extra. LoRAs sit beside the blocks, not in the
  text: the **character LoRA** belongs to the recipe and swaps with it;
  **style LoRAs** are picked by the user and stay when the character changes.
- **Style**: what makes an image look the way it does, whatever it is of, kept
  under a name by the user: a checkpoint, LoRAs at their strengths, the words
  that go with them, and (each only if the style is to set it) a negative and
  the sampling. Saved from an image, where the words that say how it is drawn,
  or repeat in the prompts made with the same models, are lit to begin with, or
  from Generate's draft. Putting one on sets all of it, on a workflow that runs
  it, and leaves the prompt, characters, size and seed; its words stand in for
  the prefix. The draft is then free to change: what differs is named, to
  reset, update the style with, or save as another. An image is **made in** a
  style when it has its checkpoint and exactly its LoRAs at their strengths (one
  without LoRAs also goes by its words). Not a **style LoRA**, of which it may
  hold several. (`services/generate/styles.py`,
  `features/generate/lib/styles.ts`)
- **Generator**: what Moiré queues on ComfyUI: a ComfyUI graph plus slots
  (positive, negative, seed, LoRA insertion point, ...) naming where each
  value is written. Its default Base is the positive text of the image it was
  made from, minus character and outfit tags. Either
  the built-in one or made from a workflow family. A family-made Generator is a
  snapshot: it never follows newer images of the family on its own, only when
  the user updates it. A Generator is **ready** only after a test run whose
  image reached the library. The UI calls it a **workflow** (one that is set
  up to run in Generate): the same ComfyUI workflow the extraction rules and
  the gallery filter list, at a later stage. "Generator" stays the code and
  API name. In code, `workflow_family` / `features/metadata/lib/workflows.ts` are the families
  (editor graph ids); `features/generate/lib/generatorRunBar.ts` is the Generators' run bar.
- **Base model**: what a checkpoint is built on, and what a LoRA or a
  workflow works with (Illustrious, Anima, or a name of the user's own). They
  form a tree (`services/metadata/base_models.py`, NoobAI on Illustrious on
  SDXL): supporting one supports all that is built on it. A checkpoint has
  one, a LoRA and a Generator any number; each is the user's word, else read
  CivitAI's for the version it is linked to, else read from the file's header
  and name, else (a LoRA) from the checkpoints the library used it with. Unknown is never held against anything, and a
  mismatch switches a style LoRA off or warns, but never blocks a batch.
- **Clip skip**: which of the text encoder's last layers the prompt is read
  from, counted as ComfyUI does (-2 is A1111's 2; `services/generate/clip_skip.py`).
  A sampling setting like CFG, but it needs no slot: Moiré writes the workflow's
  own `CLIPSetLastLayer`, or puts one in after the CLIP its prompts read when a
  value is asked for. 0 is the **model's own** (already -2 for SDXL). Only a
  workflow that runs elsewhere names its input as the `clip_skip` slot.
  Read from an image's metadata too (`gen.clip_skip`, empty for the model's own;
  an extraction rule pins it for a workflow that runs elsewhere).
- **Model defaults**: the prefix and negative presets, sampler, scheduler,
  steps, CFG and clip skip Generate starts a checkpoint on; each missing one is its base
  model's (`model_profiles`, put together by `features/generate/lib/baseModels.ts`).
  Picking another checkpoint swaps them, but for what the user changed by hand.
  Its prefix and negative are a shared preset or its **own preset**: text
  written on its page, a `prompt_presets` row with `model` set, one of each kind.
- **CivitAI link**: the CivitAI model and version an installed file is
  (`civitai_links`, `services/civitai/links.py`). The user's word wins, then
  the version id in a name CivitAI's node pack saved
  (`civitai_<versionId>_<name>`), then the file's hash, then a **guess**: the
  one version that goes by the file's name (`by="guess"`, shown as Guessed until
  confirmed; off until its setting is on, else only when Find on CivitAI is
  pressed, as the name is sent to CivitAI). That prefix stays on
  disk, since the node pack goes by it, and is never shown.
  A linked model has **one page**, `InstalledModel`, at its own address and at
  its version's (`/models/civitai/:id?version=`): CivitAI's images, versions and
  words with the library's; the library's alone while CivitAI can't be reached.
- **Trigger words**: what a LoRA's maker says to put in the prompt. A linked
  LoRA without presets gets them once per version as LoRA presets
  (`lora_presets.start_with`). Generate lists the picked preset's words under
  the LoRA; a **struck** one is left out of the batch, the preset untouched.
- **Model name**: what a checkpoint, LoRA or embedding is called on screen: the
  user's own name (`model_labels`, the pencil on its page), else CivitAI's for
  a file its node pack saved, else the file's. Only shown, through
  `useModelName`; every key, query and graph holds the file's, and search
  finds it by either.
- **Renamed model file**: the file itself under another name in ComfyUI
  (`model_renames.moved`). What Moiré keeps under the old name moves along, and
  the old name stays an alias (`model_aliases`) for the images whose files
  still say it: `gen` always has the name of today. Once ComfyUI lists another
  file under the old name, images made from then on are that file's (`until`).
- **Rename workflow**: a ComfyUI graph of the user's that renames a model file
  (`services/generate/file_renames.py`). With one, their name for a model
  becomes its file's too, between two images; a CivitAI file keeps its
  `civitai_<id>_`. Without one that name is only shown.
- **Pick**: a CivitAI version put into Generate before it is installed. The
  draft holds the name its file will have once the node pack saves it, and its
  link is kept from then on, so its name and base model are known at once.
- **Download**: a pick ComfyUI fetches from CivitAI when a batch that needs it
  comes up, after the user agreed to it and said what to save it as
  (`model_downloads`, `services/generate/downloads.py`; a batch lists its own in
  `inputs.downloads`). Batches share one, and wait for all of theirs. Or one asked for
  on its CivitAI page alone (`alone`), which goes next, before any batch.
- **Download workflow**: the ComfyUI graph that does it
  (`services/civitai/workflow.py`): the built-in one on CivitAI's node pack,
  which names the file itself, so the user's name for it is only shown; or the
  user's own, which saves it under that name when it takes `{file_name}`. With `{link}` it
  gets the file's temporary address: the **API key** stays in Moiré.
- **Catalogue**: CivitAI's models browsed in Moiré (`/models?from=civitai`).
  CivitAI is off until the user turns it on; while it is off nothing is asked
  of it. What it may show follows the sensitivity filter, never a level of
  its own.
- **Models page** (`/models`): every checkpoint, LoRA, embedding and workflow
  as a picture. A **cover** is the best image it made: highest Score, newest
  among equals, a landscape one only where there is no other, never a quarantined one or one the sensitivity filter hides
  (`services/images/covers.py`).
- **Workflows tab** (`/models?tab=workflows`): workflows as rows, not pictures,
  as most have no name: what each does, when it was used, what is unmapped.
  Those that start from an image are listed apart from text to image.
  Images with no workflow id share the page `/models/workflows/other`.
- **Model page** (`/models/{checkpoints,loras,embeddings,workflows}/…`,
  `services/generate/model_pages.py`): one checkpoint's, LoRA's, embedding's or
  workflow's settings and what the library made with it. A workflow is one of
  Generate's or one found in the images, by the same address, with its versions'
  extraction rules in a Rules tab (`?view=rules&sig=`, `rulesHref`). **Used for** lists the tags that set its
  prompts apart: more common than in the rest of the library, counted by
  prompt (a batch counts once), boilerplate left out.
  Its settings are read until Edit; what isn't saved is a draft kept while
  the app is open (`features/generate/lib/profileDrafts.ts`).
- **ComfyUI connection**: the one ComfyUI server Moiré queues on. Its
  installed LoRAs are matched to an image's LoRA names by file name, folders
  and extension ignored, so a recipe can say when a LoRA isn't installed.
  Assumed to run on the same machine: its output folder is a Library, so
  generated images arrive by the ordinary scan.
- **Generation batch**: one press of Queue: N jobs from one Generator with
  one set of slot values, plus the character, outfit and recipe picked.
  Kept permanently and re-queueable. Its images join the library like any
  other; reviewing them is keep (the default), reject (quarantine) or score.
  Records what was *asked*, which an image's own metadata can't (the picked
  character, outfit, recipe). Named "Character, Outfit" (or "Generator, first
  Extra tags" without a character) until the user names it.
- **Conversation**: a thread of Generate's Conversation view under a random
  key: turns, branches with their briefs, comparisons and the recipe worked on
  (its **desk**). Kept on the server as **parts**, each with an id every device
  agrees on, so two devices adding at once merge by id; deleting one leaves its
  key taken, so an old copy can't bring it back. The browser keeps a copy to
  work from. (`services/llm/conversations.py`, `api/llm_conversations.py`,
  `features/generate/lib/threadSession.ts`; the design is in
  `docs/dev/llm-integration-plan.md`, "Conversations on every device")
- **Private turn**: a turn whose content stays in the browser that wrote it,
  with everything made from it once it is applied. The server and other devices
  get only its **place** (that there is one, and where). A Generation batch
  made from it carries only a mark (`inputs.private`), which outlives the
  conversation and goes on to Queue again, More seeds and remixes.
  (`features/generate/lib/threadShare.ts` decides, the server refuses the rest)
- **Attachment**: the image the user added to a message by hand: one of the
  library's, or a **picture** of their own, which is in no library and never in
  the gallery. The server keeps a picture only while a saved turn names it, and
  never a private turn's. (`services/llm/pictures.py`,
  `features/generate/lib/pictures.ts`)
- **More seeds**: a Generation batch made from one image Moiré queued: its
  batch's inputs again on random seeds, four images unless asked otherwise.
  `inputs.seeds` names the image (`of`) and the batch a chain of them began
  with (`batch`). Queue again of it is a plain batch.
- **Starting image**: the library image a batch is drawn over instead of
  noise, at a **strength** (ComfyUI's denoise). `inputs.start` names it (`of`,
  `denoise`). Only its pixels are sent, and one with no Rating or an adult one
  only once the user confirms. It goes in the Generator's `image` slot, or,
  where the workflow has none, Moiré rewires its base sampler and drops the
  rest (`Generator.starts`: "needs" / "can"). Manual only.
  (`services/generate/start_image.py`, `redraw.py`)
- **Hires**: Generate opened on a library image as its starting image, larger
  (1.5x) at a low denoise, on the image's own recipe and seed: its batch's when
  Moiré queued it, else what its file says, else its AI tags. Nothing is queued
  until the user does. **Image to image** is the same at the image's shape on a
  new seed. The Generator it opens on **suits** the image: of its base model and
  taking its LoRAs, for Hires one set up to take an image before the image's
  own. Where none does, one that can, and the user is told. LoRAs ComfyUI lacks
  come along, marked. What is made links back to the image it was drawn over
  (`remix.start`, `DrawnFrom.tsx`). (`features/generate/lib/startImage.ts`)
- **Generate's modes**: Manual (from text), Image to image, Conversation. One
  draft goes through them; its workflow, size, sampling and starting image are
  Manual's or Image to image's own, put aside on leaving and back on return.
  The draft says which it is for (`overImage`, a starting image, a workflow
  that needs one); the address (`?mode=`) follows it.
  (`features/generate/lib/generateModes.ts`)
- **Source stage**: the head of Generate's composer while it starts from an
  image: the image, the size it is drawn at and the denoise, then the new image
  or its place, and the earlier tries of the same image by their denoise. It
  stands in for the output column, which is not shown then.
  (`features/generate/components/StartImage.tsx`)
- **Trial**: a Generation batch queued in Conversation on a branch that
  builds from a baseline image. Its snapshot copies, as values, the recipe the
  baseline actually ran with (its batch, else its file's metadata) and the
  trial's recipe at queue time; the **diff** between them is computed on the
  server from the snapshots, never from the model's proposal, and marks the
  user's own edits. Not the "trials" of `services/llm/strengths.py` (each
  prompted tag of a generated image the tagger read).
  (`services/generate/recipe_diff.py` snapshots and diff,
  `services/llm/trials.py` what they teach,
  `services/llm/trial_store.py` storage, `api/llm_trials.py`,
  `features/generate/lib/trials.ts`)
- **Run**: one approved piece of automatic work on the server: a **sweep**
  (calibration: the app tries settings, the user picks) or an **experiment**
  (one prompt change at a time towards a goal, or, given **references**,
  images to match, whatever of the prompt, checkpoint, settings and seed was
  allowed; Supervised holds each for approval, Auto doesn't). What an image
  must have to match the references are the run's **traits**, which the user can
  edit; its first step is a whole prompt written from them, a **draft**. It has
  a budget of images and seconds, and one that isn't ended is the only one. (`services/generate/runs/`,
  `api/generate/runs.py`; the design is in `docs/dev/llm-memory.md`, M5)
- **Step**: one image a run made, or proposes, with its recipe and how that
  differs from the run's **baseline** (step 0). A step has its own Generation
  batch, which announces nothing and doesn't count in what the user usually
  uses.
- **Finding**: what the user picked in a calibration for one setting, on one
  checkpoint and workflow, prompt and seed. Not trial history, and never a
  default by itself. (`services/generate/runs/calibration.py`)
- **Checkpoint advice**: the current prompt's tags compared across the
  checkpoints ComfyUI lists: how often each draws them, with the user's Scores
  and trial results beside, never added up. It names no better checkpoint
  while `advice.RECOMMEND` is off. Checkpoints are told apart by
  `model_names.ckpt_key`; each version is its own. (`services/llm/advice.py`,
  `api/llm_advice.py`)
- **Comparison**: the user's judgment of two images: a preference (first,
  second, both, neither, or split by aspect) kept apart from the trial's
  intended effect (better, worse, unchanged, mixed). A preferred image can
  still fail its trial. The model never judges one.
- **Outcome**: one recorded comparison, with a client-made event id so a
  resend is kept once. Only an explicit comparison is an outcome: applying,
  queueing again, deleting, silence and the model's own reading never are.
  Kept on the server only while trial history is on (Settings → LLM → Memory,
  **Remember comparisons**, off by default), never for a private turn, and keyed by the thread's random key so
  deleting the thread deletes them; otherwise it lives in the browser thread.
- **Observation**: what outcomes teach, derived on every read
  (`trials.observations`) and never stored: counts per trial ("helped in 2 of
  3 on this checkpoint"), siblings of one batch counted once, supporting and
  contradicting trials side by side, scoped to one checkpoint and workflow.
  One change with the same seed and output is a change-level **lead**; several
  changes teach only about the recipe; a different seed, output or missing
  metadata lowers confidence, with the reason.
- **Statement**: one thing the user said in a conversation's brief (feel, keep,
  change, avoid) or a verdict with its reason, read from the conversations the
  server holds, so never from a private turn. (`services/llm/pattern_store.py`)
- **Suggested note**: a lasting taste stated in two independent conversations
  or more, offered as a memory and never saved by itself. It links to its
  statements and is checked against them on every read. Once saved, dismissed
  or forgotten, those statements count for no other. (`services/llm/patterns.py`)

## Frontend

- **Image filter**: the criteria selecting which Images the gallery shows:
  the search query (`q`), library, and the panel's filters (`no_tags`/
  `no_ai_tags`, score, size, ...). Its URL round-trip is pure: `parseFilters`
  / `serializeFilters` (`features/images/lib/imageFilter.ts`) are the single
  source of truth, so the URL and the query never drift.
- **Search query**: the Image filter's typed half, one boolean expression
  carried in `q` exactly as written, like a log search. Terms side by side
  are ANDed; `or`, `-term` (NOT) and brackets group them, NOT binding
  tightest, then AND, then OR. A term is a tag of any source (bare), `ai:`,
  `manual:` or `prompt:` one source's tag, `drawn:` (a tag in the picture:
  the AI tag, or a prompted tag an LLM check found there though the tagger
  didn't see it; framing verdicts aside), a pattern (`sakura*`; "every tag
  holding" a text is `*text*`), or `character:`, `lora:`, `embedding:`,
  `outfit:`, `file:` (the path inside the library, matched as the Ctrl/Cmd+K
  image search matches it), `in-prompt:` (text the positive prompt holds)
  and `level:` (the image's sensitivity level, the one the Global
  Sensitivity Filter reads: `general` .. `explicit`, or `unknown` for none
  yet; the filter still caps what shows, and the filter panel's Level
  buttons write one top-level `level:` group) terms; a quoted value is
  literal (a name, never a prefixed tag id).
  Untagged (`no_tags`) with an `ai:` or `manual:` term every match needs
  is refused: it could match nothing. A character term matches any of the
  character's names (the backend resolves its aliases), and an outfit term
  the images that wear it (see Outfit). `library:`, `model:`
  and `workflow:` are no query terms: the box sets the filter's one library,
  checkpoint or workflow family from them (a character's or tag's workflow
  chip can also set one Generator, `generator`: the images Moiré queued with
  it). The grammar is parsed twice, kept
  in step by a shared fixture: `services/images/query.py` (the feed's SQL)
  and `features/images/lib/query.ts` (the box). Link builders write a query
  with `term`/`termText`/`allOf`, never by hand.
- **Gallery search box** (`features/images/components/QueryInput.tsx`): the
  query typed, its terms shown as chips and its operators and brackets as
  marks. A space ends a term, except in a file name or prompt words only
  file or prompt rows match (`filler 04`), which commit as one quoted term;
  a chip clicked opens as text with completion.
  A query that doesn't parse stays in the box, marked, while the last one
  that did stays applied. Suggestions say which kind each row is
  (`features/images/lib/gallerySearch.ts`); typed names resolve through
  `features/tags/lib/searchTerms.ts` (`resolveTerm`).
- **Tag kinds (frontend)**: the `manual:` / `prompt:` / `any:` prefixes and the
  predicates over them live once in `features/tags/lib/tags.ts` (`isManual`, `isPrompt`,
  `isAiTag`, `partitionTags`, `formatTag`, `formatSearchTag`), mirroring the
  backend's `image_tags` helpers. They were hardcoded in five components.
- **Per-image mutations**: every write the UI can make to one Image (rating,
  score, quarantine, purge, apply/remove tags, tag thumbnail) goes through
  `features/images/lib/imageMutations.ts` over the shared `lib/api` client, the client-side
  mirror of `services/tags/image_tags.py`. Their feed-cache consequences live in
  `features/images/lib/feedCache.ts`, which patches *every* cached feed rather than one exact
  key, since an Image can be cached under several filters.
- **Triage history**: the scores and quarantines made by hand in the gallery and
  the image view, one list for both (`features/images/lib/triageHistory.ts`),
  which Ctrl+Z takes back a step at a time (a bulk quarantine is one step).
  Every such write goes through `recordTriage`. The write's answer says the
  value it replaced (`previous`), and the undo writes that back only over the
  value the step set (`expected`, else 409), so a newer change stays.
  Generate's own reject keeps its own history.
- **Load slot**: a thumbnail's permission to fetch. `features/images/hooks/useImageLoadSlot.ts`
  owns the global concurrency limit and the per-tile lifecycle (enqueue-once,
  token-matched release, unmount/stale-src guards). Leaked slots silently stop
  every later thumbnail from loading, so the invariants are code, not comments.
- **Tags page**: one entry per tag name (sources merged; the Source filter
  narrows to one), characters in their own section, grid or list. Clicking a
  tag opens its panel (`features/tags/components/TagPanel.tsx`): its images (each opens in
  the viewer over the page; a pin sets the cover), use over time, the loras
  and workflows it was made with, and related tags. Characters show as one
  picture, other tags as a 2x2 mosaic. The
  page's sorting, sectioning and gallery links are pure (`features/tags/lib/tagBrowse.ts`).
- **Ruleset edit session**: the loaded-vs-edited state of one signature's
  extraction Ruleset: one definition of dirty, and the load/save/delete
  transitions that reset the baseline (`features/metadata/hooks/useRulesetSession.ts`). The exits
  a page can't intercept itself (tab close, in-app navigation) are guarded off
  the same flag by `hooks/useUnsavedChangesGuard.ts`.
- **Image feed**: the cursor-paged stream of Images matching an Image filter.
  One shared query (`features/images/hooks/useImageFeed.ts`, TanStack `useInfiniteQuery` keyed
  by the filter); the gallery (`AllImagesPage`) and `ImageView` read the same
  cache, so paging done in one is visible to the other (with Group batches on, both
  walk the grouped view's cache instead). A batch whose cover is quarantined
  keeps its tile's place there, on its next image (the page is marked `held`),
  and the next visit reads the server's order. Ordered newest first
  by file mtime (the generation-time proxy; a copy or move can reset it), or
  oldest first / top rated / shuffled by the filter's `sort`; `_id` breaks ties.
- **Shuffle**: the `shuffle` order walks each Image's random `shuffle_key`
  (set when it is first indexed, kept by rescans), so it pages like any other
  order on its own index. Reshuffle re-rolls every key at once
  (`services/images/shuffle.py`). Random image ("I'm feeling lucky", R in
  the gallery) reads a run of that order from a random point
  (`feed.random_run`) and opens the first with the rest as its step list, as
  a random Image sits anywhere in the feed.
- **Discover**: a page of random picks (`pages/DiscoverPage.tsx`) under a
  banner featuring one character (their avatar image, framed on the
  detected face): more of that character, Images not seen in a while (not
  opened in 30 days, favorites first), top rated and unscored Images, rare
  AI tags, one workflow family, one model. One Shuffle deals them all again;
  a shelf with fewer than four Images hides. Each shelf opens with its own
  step list; "View all" is the gallery with the same filter, shuffled (not
  seen in a while: favorites first).
- **Pinned image**: one Image kept on screen while others are made or looked
  through (`features/compare/lib/pin.ts`), on this device and over a reload.
  It floats over every page, dragged anywhere and sized by its grip, or sits
  docked at the head of Generate's output column until detached or dragged out
  of it.
  Pinned by hand (P), or by a Remix of it: that one is the remix's
  **original**, which goes when the remix is cleared and never takes the place
  of one pinned by hand.
- **Compare view**: two to eight Images held against each other
  (`pages/ComparePage.tsx`, `/compare?image=..&image=..`), the first being what
  the others are held against (A). Side by side, under a line to slide, or
  flipped in place, at one zoom; beside them, where their **recipes** differ:
  what made each as far as its file, then its batch, says
  (`services/generate/image_recipe.py`, `GET /images/compare`). Opened with C
  or Compare, against the pinned image when there is one. Its arrows walk the
  last Image through the list it was opened from.
- **Session**: Images made one after another, by file mtime, with no pause
  longer than 45 minutes; cut client-side from the newest 400 Images of the
  feed (`features/overview/lib/sessions.ts`), whatever prompts or batches
  they held. Overview (`pages/OverviewPage.tsx`) leads with the latest day's
  sessions as one banner (its best scored Image, named for the character most
  of its Images show, `GET /tags/characters/made`, else the day), shows the
  days before as one stack per session, who the last 30 days went on, then a
  calendar of a year's activity (a day opens the gallery filtered to it,
  `made_from` / `made_to`, epoch seconds by mtime) and the library's state
  (AI-tagged share, quarantined, scanning). Each opens with its own step list.
- **Last viewed**: when the image view last showed an Image
  (`images.last_viewed_at`, stamped once it has been on screen a moment, so
  stepping past doesn't count). Null until first opened after views began
  being recorded. The gallery filter `unviewed_days` keeps Images not opened
  in that many days, or never.

## Persistence

- Embedded SQLite (via SQLAlchemy Core), one file, no external database server.
  The schema (tables + indexes) is defined once as a `MetaData` in
  `database/schema.py`; `database/db.py` owns the async (app) and sync (scanner)
  engines and creates the schema on startup. `tags` is an ordered JSON array on
  `images`; `image_tags` / `image_gen_terms` are derived join tables rebuilt
  transactionally to serve grouped/`$in`/`$all` queries.
