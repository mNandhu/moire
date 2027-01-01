"""Single source of truth for the SQLite schema: table + index definitions.

Both the async (:mod:`database.db`) and sync (scanner) engines import the shared
:data:`metadata` from here, so the schema is defined exactly once and created via
``metadata.create_all`` on startup.

Design notes:

- ``images.tags`` stays a JSON array (ordered, the authoritative tag list that the
  API returns). The derived ``image_tags`` and ``image_gen_terms`` tables are
  *rebuilt transactionally* from that array on every tag write (see
  :mod:`services.tags.image_tags`); they exist only to serve ``GROUP BY`` / ``$in`` /
  ``$all`` style queries the JSON array can't index.
- ``gen.*`` scalars filtered in the feed (model / workflow_sig / group_id / prompt)
  are promoted to indexed columns; the full ``gen`` subdoc is kept as JSON for the
  workflow endpoint and reprojection.
- ``_id`` columns are ``COLLATE BINARY`` (SQLite's default, made explicit): cursor
  pagination is ``_id < :cursor`` over ``{library_id}:{relpath}`` strings and must
  stay in SQLite's byte order. ``NOCASE`` would silently diverge pagination.
"""

from __future__ import annotations

import sqlalchemy as sa

metadata = sa.MetaData()

# COLLATE BINARY is the SQLite default; declaring it documents the pagination
# invariant and guards against an accidental NOCASE change.
_BINARY = sa.Text(collation="BINARY")


images = sa.Table(
    "images",
    metadata,
    sa.Column("_id", _BINARY, primary_key=True),
    sa.Column("library_id", sa.Text, nullable=False),
    sa.Column("path", sa.Text),
    sa.Column("size", sa.Integer),
    sa.Column("width", sa.Integer),
    sa.Column("height", sa.Integer),
    sa.Column("ctime", sa.Float),
    sa.Column("mtime", sa.Float),
    sa.Column("thumb_key", sa.Text),
    sa.Column("blurhash", sa.Text),
    sa.Column("score", sa.Float, server_default="0"),
    sa.Column("rating", sa.Text),
    # The rating was picked by hand: AI tagging leaves it alone, and it wins
    # over the tag-derived level (services/tags/sensitivity.py).
    sa.Column("rating_manual", sa.Boolean, server_default=sa.text("0")),
    sa.Column("quarantined", sa.Boolean, server_default=sa.text("0")),
    # Tag-state summary flags (derived from `tags`, recomputed on every tag write).
    sa.Column("has_tags", sa.Boolean, server_default=sa.text("0")),
    sa.Column("has_ai_tags", sa.Boolean, server_default=sa.text("0")),
    sa.Column("has_prompt_tags", sa.Boolean, server_default=sa.text("0")),
    # Highest sensitivity level among the tags (0 general .. 3 explicit), NULL
    # when the image has no tags at all. Derived like the flags above.
    sa.Column("tag_level", sa.Integer),
    # Authoritative, ordered tag list (AI unprefixed, manual:, prompt:).
    sa.Column("tags", sa.JSON, server_default="[]"),
    # AI tagger metadata subdoc (model, thresholds, raw tag scores).
    sa.Column("ai", sa.JSON),
    # Full structured generation subdoc (reprojection-owned).
    sa.Column("gen", sa.JSON),
    # Promoted gen.* scalars for indexed feed filters.
    sa.Column("gen_model", sa.Text),
    sa.Column("gen_workflow_sig", sa.Text),
    sa.Column("gen_group_id", sa.Text),
    sa.Column("gen_prompt", sa.Text),
    # A random key in [0, 1), set when the image is first indexed: the
    # "shuffle" feed order and the random picks walk it. Re-rolled for every
    # image at once by a reshuffle (services/images/shuffle.py). Nullable, as
    # SQLite won't add a column with a random default; NULL sorts as 0.
    sa.Column("shuffle_key", sa.Float),
    # When the image view last showed it (epoch seconds); null: not since
    # views were recorded. Read by the "not opened lately" filter.
    sa.Column("last_viewed_at", sa.Float),
)

# Derived from images.tags. `base` is the prefix-stripped form used by the
# cross-source `any:<base>` merged counts.
image_tags = sa.Table(
    "image_tags",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("base", sa.Text, nullable=False),
)

# Derived from images.gen.prompt_terms, each with its gen.prompt_weights
# weight (1.0 when none is written).
image_gen_terms = sa.Table(
    "image_gen_terms",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("term", sa.Text, primary_key=True),
    sa.Column("weight", sa.Float, nullable=False, server_default="1.0"),
)

libraries = sa.Table(
    "libraries",
    metadata,
    sa.Column("_id", _BINARY, primary_key=True),  # uuid4().hex (was ObjectId)
    sa.Column("path", sa.Text),
    sa.Column("name", sa.Text),
    sa.Column("indexed_count", sa.Integer, server_default="0"),
    # ISO-8601 string (the shape the API has always returned).
    sa.Column("last_scanned", sa.Text),
    sa.Column("scanning", sa.Boolean, server_default=sa.text("0")),
    sa.Column("scan_total", sa.Integer, server_default="0"),
    sa.Column("scan_done", sa.Integer, server_default="0"),
    sa.Column("scan_error", sa.Text),
    sa.Column("scan_failed_count", sa.Integer, server_default="0"),
    sa.Column("scan_failed_samples", sa.JSON, server_default="[]"),
    # Filesystem watcher: on by default per library. `last_event_at` bumps on
    # every watcher-driven add/modify/delete so pollers (the gallery feed poll)
    # can detect out-of-band changes without a dedicated push channel.
    sa.Column("watch_enabled", sa.Boolean, server_default=sa.text("1")),
    sa.Column("last_event_at", sa.Text),
)

# Cold collection: raw embedded generation metadata captured at scan time. The
# variable per-source payload (`source`, `prompt`, ...) lives in the `raw` JSON.
image_gen_raw = sa.Table(
    "image_gen_raw",
    metadata,
    sa.Column("_id", _BINARY, primary_key=True),
    sa.Column("library_id", sa.Text, nullable=False),
    sa.Column("workflow_sig", sa.Text),
    sa.Column("raw", sa.JSON),
)

# Reprojection's skip stamp for each raw row, kept narrow beside it so a run
# can tell which raws to decode without reading them (a column added to
# `image_gen_raw` would sit after the big `raw` value in the record).
# `raw_rev` names the scanner's last write of the raw (a missing row is 0): a
# value of `gen_raw_revision`, so it differs from every earlier one, across a
# row deleted and written again too; `derive_key` is the fingerprint of the
# inputs the stored `gen` was derived with (services/metadata/reproject.py
# `_fingerprint`), cleared by every write.
image_gen_derived = sa.Table(
    "image_gen_derived",
    metadata,
    sa.Column(
        "_id",
        _BINARY,
        sa.ForeignKey("image_gen_raw._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("raw_rev", sa.Integer, nullable=False, server_default="0"),
    sa.Column("derive_key", sa.Text),
)

# One row (`id` 1): the last raw revision handed out. Only ever grows (a per-row
# count would restart when a deleted image's raw is written again, and a run
# that read the old raw could stamp the new one). Seeded at startup above any
# `raw_rev` already stored (database/db.py `_create_all`); bumped once per
# `scanner.write_gen_raws` call.
gen_raw_revision = sa.Table(
    "gen_raw_revision",
    metadata,
    sa.Column("id", sa.Integer, primary_key=True),
    sa.Column("rev", sa.Integer, nullable=False),
)

# Per-tag display overrides (pinned mosaic thumbnail). Keyed by the tag id.
tag_meta = sa.Table(
    "tag_meta",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("thumb_image_id", sa.Text),
    sa.Column("updated_at", sa.Float),
)

# Where a non-character tag's cover is centred (0..1 from the left / top),
# keyed like tag_meta, for one cover image: it applies only while that image is
# the cover. Characters keep theirs on `characters`.
tag_focus = sa.Table(
    "tag_focus",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("focus_x", sa.Float, nullable=False),
    sa.Column("focus_y", sa.Float, nullable=False),
    sa.Column("image_id", _BINARY, nullable=False),
    sa.Column("updated_at", sa.Float),
)

# What the user set on a character page, keyed like tag_meta (the tag's base
# name). Every column is an override; NULL keeps what Moiré works out. The
# avatar image itself is the tag_meta cover pin; this only holds its framing.
characters = sa.Table(
    "characters",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("name", sa.Text),
    sa.Column("series", sa.Text),
    # "character" or "general": overrides the tagger's word list.
    sa.Column("kind", sa.Text),
    sa.Column("color", sa.Text),  # "#rrggbb"
    # The avatar's focus point, 0..1 from the left / top, and its side in
    # image heights (the crop editor's zoom; NULL lets a found face set it).
    # Framing for the pinned avatar image: a new pin sets or clears them.
    sa.Column("focus_x", sa.Float),
    sa.Column("focus_y", sa.Float),
    sa.Column("focus_size", sa.Float),
    # The picture they were made from, their avatar while they have no image:
    # {id, aspect, level, face} (services/characters/picture.py).
    sa.Column("picture", sa.JSON(none_as_null=True)),
    sa.Column("updated_at", sa.Float),
)

# A character page merged into another (services/characters/merge.py): read
# where pages are grouped (pages.groups), so ``from_tag``'s names count as
# ``into_tag``'s aliases. Both are page keys. ``outfit_ids`` are the outfits
# the merge moved over, which an unmerge moves back.
character_folds = sa.Table(
    "character_folds",
    metadata,
    sa.Column("from_tag", sa.Text, primary_key=True),
    sa.Column("into_tag", sa.Text, nullable=False),
    sa.Column("outfit_ids", sa.JSON, nullable=False, server_default="[]"),
    sa.Column("created_at", sa.Float),
)

# The face found in an image's thumbnail by the face detector, as fractions
# of the image (centre x / y, width / height), for centring character
# avatars. A row with a NULL conf means the model ran and found no face; no
# row means it hasn't run. `model` names the detector that wrote it; `mtime`
# is the image's file time it looked at, so a re-rendered file is looked at
# again (the scanner rewrites rows in place, so no cascade fires).
image_faces = sa.Table(
    "image_faces",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("cx", sa.Float),
    sa.Column("cy", sa.Float),
    sa.Column("w", sa.Float),
    sa.Column("h", sa.Float),
    sa.Column("conf", sa.Float),
    sa.Column("model", sa.Text, nullable=False),
    sa.Column("mtime", sa.Float),
)

# The outlines of what an AI check found (services/llm/outlines.py): a list of
# {box, bounds, mask}, one per region, the mask a small PNG or null when the
# model found no clean outline. ``at`` is the check's, so a new check's
# regions are traced afresh.
image_outlines = sa.Table(
    "image_outlines",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("at", sa.Float, nullable=False),
    sa.Column("model", sa.Text, nullable=False),
    sa.Column("outlines", sa.JSON, nullable=False),
)

# Derived from images.gen.loras: one row per lora an image used, for the LoRA
# feed filter and its counts. Rebuilt with the gen subdoc on reprojection.
image_loras = sa.Table(
    "image_loras",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("name", sa.Text, primary_key=True),
    sa.Column("strength", sa.Float),
)

# Derived from images.gen.embeddings: one row per embedding (textual
# inversion) per prompt side an image used, for the embedding feed filter and
# its counts. Rebuilt with the gen subdoc on reprojection.
image_embeddings = sa.Table(
    "image_embeddings",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("name", sa.Text, primary_key=True),
    sa.Column("negative", sa.Boolean, primary_key=True),
)

# Prompt-tag rules (services/tags/rename.py): reprojection reads ``from_name``
# as ``to_names``. One target is a merge (``blonde`` -> ``blonde_hair``),
# several a split (``long_white_hair`` -> ``long_hair``, ``white_hair``).
tag_rules = sa.Table(
    "tag_rules",
    metadata,
    sa.Column("from_name", sa.Text, primary_key=True),
    sa.Column("to_names", sa.JSON, nullable=False),
    sa.Column("created_at", sa.Float),
)

# Per-library sensitivity levels for tags (services/tags/sensitivity.py), over
# the shipped data/tag_sensitivity.json. ``source`` is "user" (set by hand) or
# "suggested" (imported, not yet checked); a user row is never overwritten by
# a suggestion.
tag_levels = sa.Table(
    "tag_levels",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("level", sa.Text, nullable=False),
    sa.Column("source", sa.Text, nullable=False),
    sa.Column("updated_at", sa.Float),
)

# User prompt-extraction rulesets, keyed by workflow signature.
gen_rulesets = sa.Table(
    "gen_rulesets",
    metadata,
    sa.Column("sig", sa.Text, primary_key=True),
    sa.Column("doc", sa.JSON),
)

# Names for ComfyUI workflow families. A family is every image whose embedded
# editor graph carries the same top-level `id`; ComfyUI keeps that id when a
# file is copied or saved under a new name, so one id spans many versions.
workflow_names = sa.Table(
    "workflow_names",
    metadata,
    sa.Column("workflow_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("updated_at", sa.Float),
)

# Saved ComfyUI workflow files the user imported (only their id, filename and
# editor node types; the file itself stays on the user's machine). Used to put
# a real filename on each workflow version by matching node types.
workflow_files = sa.Table(
    "workflow_files",
    metadata,
    sa.Column("workflow_id", sa.Text, primary_key=True),
    sa.Column("filename", sa.Text, primary_key=True),
    sa.Column("node_types", sa.JSON, nullable=False),
    sa.Column("imported_at", sa.Float),
)

# Key/value store for app settings: one JSON row per named section ("ai",
# onboarding, migrations, tag and ComfyUI settings, prompt presets, ...).
app_settings = sa.Table(
    "app_settings",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("doc", sa.JSON),
)

# --- Generation (ComfyUI) -----------------------------------------------------
# All new state lives in new tables: `ensure_schema` is `create_all` only, so
# columns added to existing tables would never reach old databases.

# Models installed in ComfyUI, refreshed from /object_info and /embeddings on
# connect and Refresh. `name` is ComfyUI's own value (folder + file, sent back
# as-is); `stem` is the file name without folder or extension, the key that
# matches `image_loras.name` / `gen.loras`.
comfy_models = sa.Table(
    "comfy_models",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),  # checkpoint / lora / embedding
    sa.Column("name", sa.Text, primary_key=True),
    sa.Column("stem", sa.Text, nullable=False),
)

# The file the user picked when two installed LoRAs share a stem.
lora_choices = sa.Table(
    "lora_choices",
    metadata,
    sa.Column("stem", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
)

# What an installed model's file says of itself (`base_models.META_KEYS` of
# its safetensors metadata; {} when it says nothing), read once per name.
model_files = sa.Table(
    "model_files",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),  # checkpoint / lora
    sa.Column("name", sa.Text, primary_key=True),
    sa.Column("meta", sa.JSON, nullable=False),
    sa.Column("read_at", sa.Float),
)

# Which CivitAI version an installed model is (services/civitai/links.py).
# `key` as in `model_profiles`. `by`: what told (name / hash / guess / user);
# `version_id` NULL: not one of CivitAI's, as far as that says.
civitai_links = sa.Table(
    "civitai_links",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),  # checkpoint / lora / embedding
    sa.Column("key", sa.Text, primary_key=True),
    sa.Column("version_id", sa.Integer),
    sa.Column("model_id", sa.Integer),
    sa.Column("model_name", sa.Text),
    sa.Column("version_name", sa.Text),
    sa.Column("base", sa.Text),  # `base_models` name, or CivitAI's own
    # A LoRA's trigger words, as its maker lists them; NULL: not asked yet.
    sa.Column("words", sa.JSON(none_as_null=True)),
    sa.Column("by", sa.Text, nullable=False),
    sa.Column("checked_at", sa.Float, nullable=False),
)

# Models ComfyUI downloads from CivitAI for the batches that need them
# (services/generate/downloads.py); a batch lists its own in `inputs.downloads`.
# state: as a request's. `alone`: asked for on its own, batch or no batch.
model_downloads = sa.Table(
    "model_downloads",
    metadata,
    sa.Column("_id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("kind", sa.Text, nullable=False),  # checkpoint / lora / embedding
    sa.Column("version_id", sa.Integer, nullable=False),
    sa.Column("name", sa.Text, nullable=False),  # the file it is saved as
    sa.Column("fills", sa.JSON, nullable=False),  # what the workflow asks for
    sa.Column("size", sa.Integer),  # bytes, by CivitAI
    sa.Column("alone", sa.Boolean, server_default=sa.text("0")),
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("prompt_id", sa.Text),
    sa.Column("error", sa.JSON),
    sa.Column("created_at", sa.Float),
    sa.Column("finished_at", sa.Float),
)

# The user's own names for models, shown in place of the file's
# (services/generate/model_renames.py). `key`: `model_names.key_of`.
model_labels = sa.Table(
    "model_labels",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),  # checkpoint / lora / embedding
    sa.Column("key", sa.Text, primary_key=True),
    sa.Column("label", sa.Text, nullable=False),
    sa.Column("updated_at", sa.Float),
)

# Model files being renamed to the user's name for them, by a workflow of
# theirs (services/generate/file_renames.py). Done ones stay as the record.
model_file_renames = sa.Table(
    "model_file_renames",
    metadata,
    sa.Column("_id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("kind", sa.Text, nullable=False),  # checkpoint / lora / embedding
    sa.Column("folder", sa.Text, nullable=False),  # ComfyUI's, for that kind
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("new_name", sa.Text, nullable=False),
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("prompt_id", sa.Text),
    sa.Column("error", sa.Text),
    sa.Column("created_at", sa.Float),
    sa.Column("finished_at", sa.Float),
)

# Model files renamed since: the key one had, and the stem it has now. Images
# made before the rename still name the old one in their files, so deriving
# `gen` reads this (`model_names.name_now`). `until`: when another file was
# first seen under the old name; images since then were made with that one.
model_aliases = sa.Table(
    "model_aliases",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),
    sa.Column("key", sa.Text, primary_key=True),
    sa.Column("stem", sa.Text, nullable=False),
    sa.Column("until", sa.Float),
)

# What the user set for a model: the base models a checkpoint is (one) or a
# LoRA works on, and the defaults Generate starts a checkpoint on. `key`:
# `ckpt_key`, the LoRA's stem, or for kind "base" the base model's name, whose
# defaults its checkpoints fall back on. NULL: not set. `prefix` and
# `negative` are prompt presets' ids.
model_profiles = sa.Table(
    "model_profiles",
    metadata,
    sa.Column("kind", sa.Text, primary_key=True),  # base / checkpoint / lora
    sa.Column("key", sa.Text, primary_key=True),
    sa.Column("bases", sa.JSON),
    sa.Column("prefix", sa.Text),
    sa.Column("negative", sa.Text),
    sa.Column("sampler", sa.Text),
    sa.Column("scheduler", sa.Text),
    sa.Column("steps", sa.Integer),
    sa.Column("cfg", sa.Float),
    sa.Column("clip_skip", sa.Integer),
    sa.Column("updated_at", sa.Float),
)

# What the user changed in a character's computed recipe, keyed by the
# character's page key. `dropped` is a JSON list of identity tags left out;
# `loras` holds their LoRA for each base model the user chose one for,
# {base model: {"lora": stem, "" for none, "strength": number or null}}; "" as
# the base model is any other. A base model not in it keeps the computed pick.
recipe_edits = sa.Table(
    "recipe_edits",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("dropped", sa.JSON),
    sa.Column("loras", sa.JSON),
    sa.Column("updated_at", sa.Float),
)

# Identity tags the user added to a character's recipe (a JSON list), keyed
# like recipe_edits. Its own table because recipe_edits already exists on
# databases that ran phase 2 (create_all adds tables, not columns).
recipe_additions = sa.Table(
    "recipe_additions",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("tags", sa.JSON),
    sa.Column("updated_at", sa.Float),
)

# A character's gender as the user set it (girl / boy / other), keyed like
# recipe_edits; it wins over the one read from their images' count tags. Its
# own table for the same reason as recipe_additions.
recipe_genders = sa.Table(
    "recipe_genders",
    metadata,
    sa.Column("tag", sa.Text, primary_key=True),
    sa.Column("gender", sa.Text, nullable=False),
    sa.Column("updated_at", sa.Float),
)

# Saved prompt snippets for the composer's Prefix (kind "positive") and
# Negative (kind "negative") layers. String ids; a batch records the text it
# sent, so editing or deleting a preset never changes an old batch.
prompt_presets = sa.Table(
    "prompt_presets",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("kind", sa.Text, nullable=False),
    sa.Column("text", sa.Text, nullable=False, server_default=""),
    sa.Column("updated_at", sa.Float),
    # A checkpoint's own (its key), one of each kind, written on its page.
    sa.Column("model", sa.Text),
)

# Activation presets for a style LoRA, by stem: the words a LoRA wants in the
# prompt, and a default strength (null: keep the one the user set).
lora_presets = sa.Table(
    "lora_presets",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("stem", sa.Text, nullable=False, index=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("text", sa.Text, nullable=False, server_default=""),
    sa.Column("strength", sa.Float),
    sa.Column("updated_at", sa.Float),
)

# Styles (services/generate/styles.py): a checkpoint, LoRAs ([{name,
# strength}]), prompt words, negative and sampling kept under a name. A null
# negative or sampling is one it leaves alone. `cover`: the image it was saved
# from; `workflow`: the Generator it ran on, for a draft whose own can't.
styles = sa.Table(
    "styles",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("checkpoint", sa.Text, nullable=False),
    sa.Column("loras", sa.JSON, nullable=False),
    sa.Column("words", sa.Text, nullable=False, server_default=""),
    sa.Column("negative", sa.Text),
    sa.Column("sampling", sa.JSON(none_as_null=True)),
    sa.Column("cover", sa.Text),
    sa.Column("workflow", sa.Text),
    sa.Column("updated_at", sa.Float),
)

# Saved outfits: attire tags (a JSON list, canonical names) made from an image
# in the viewer, which is the thumbnail. `character` is the page key it was
# made for; `shared` lists it for every character. A batch records the tags
# it sent, so editing or deleting an outfit never changes an old batch.
outfits = sa.Table(
    "outfits",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("character", sa.Text, nullable=False, index=True),
    sa.Column("shared", sa.Boolean, server_default=sa.text("0")),
    sa.Column("tags", sa.JSON, nullable=False),
    sa.Column("image_id", _BINARY),
    sa.Column("created_at", sa.Float),
    sa.Column("updated_at", sa.Float),
)

# The user's edits to a character's computed Default outfit: a name (NULL:
# "Default"), computed tags struck (`dropped`) and their own (`added`), JSON
# lists, and a picked cover (NULL: the best-scored image wearing most of it).
outfit_defaults = sa.Table(
    "outfit_defaults",
    metadata,
    sa.Column("character", sa.Text, primary_key=True),
    sa.Column("name", sa.Text),
    sa.Column("dropped", sa.JSON),
    sa.Column("added", sa.JSON),
    sa.Column("image_id", _BINARY),
    sa.Column("updated_at", sa.Float),
)

# Shared outfits a character's list leaves out.
outfit_hidden = sa.Table(
    "outfit_hidden",
    metadata,
    sa.Column("character", sa.Text, primary_key=True),
    sa.Column("outfit_id", sa.Text, primary_key=True),
)

# A ComfyUI API-format graph plus slots (slot -> path into the graph). `ready`
# flips once a test run's image is found in the library.
generators = sa.Table(
    "generators",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("kind", sa.Text, nullable=False),  # builtin / custom
    sa.Column("source", sa.JSON),
    sa.Column("graph", sa.JSON, nullable=False),
    sa.Column("slots", sa.JSON, nullable=False),
    sa.Column("ready", sa.Boolean, server_default=sa.text("0")),
    sa.Column("test", sa.JSON),  # last test run: request state, error, image id
    # Base models it runs, as the user set them: NULL not set, [] any.
    sa.Column("bases", sa.JSON),
    sa.Column("created_at", sa.Float),
    sa.Column("updated_at", sa.Float),
)

# One press of Queue. `inputs` keeps everything needed to re-queue it (blocks,
# checkpoint, style LoRAs, size, seed mode, count, per request).
generation_batches = sa.Table(
    "generation_batches",
    metadata,
    sa.Column("_id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("name", sa.Text, nullable=False),
    sa.Column("auto_name", sa.Boolean, server_default=sa.text("1")),
    sa.Column("generator_id", sa.Text, nullable=False),
    sa.Column("inputs", sa.JSON, nullable=False),
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("created_at", sa.Float),
)

# One ComfyUI prompt. state: pending / queued / running / done / failed /
# cancelled / lost.
generation_requests = sa.Table(
    "generation_requests",
    metadata,
    sa.Column("_id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column(
        "batch_id",
        sa.Integer,
        sa.ForeignKey("generation_batches._id", ondelete="CASCADE"),
        nullable=False,
    ),
    sa.Column("idx", sa.Integer, nullable=False),
    sa.Column("prompt_id", sa.Text),
    sa.Column("seed", sa.Integer),
    sa.Column("images", sa.Integer),  # asked for; None when batch_size unknown
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("error", sa.JSON),
    sa.Column("progress", sa.JSON),
    # When ComfyUI answered it has it. NULL on a sent one: it never answered,
    # so whether it has it isn't known (only a run's step is kept like that).
    sa.Column("queued_at", sa.Float),
    sa.Column("finished_at", sa.Float),
    # recipe_diff.graph_hash of the workflow as sent; NULL on older rows.
    sa.Column("graph", sa.Text),
)

# How long ComfyUI spent on a request, from its history's execution
# timestamps (waiting in its queue not counted).
generation_run_times = sa.Table(
    "generation_run_times",
    metadata,
    sa.Column(
        "request_id",
        sa.Integer,
        sa.ForeignKey("generation_requests._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("seconds", sa.Float, nullable=False),
)

# Whether ComfyUI loaded the checkpoint for a request (cold) or reused the one
# already in memory (warm), from its history's `execution_cached` nodes. No
# row: not known (an older run, or a Generator without a checkpoint slot).
generation_run_loads = sa.Table(
    "generation_run_loads",
    metadata,
    sa.Column(
        "request_id",
        sa.Integer,
        sa.ForeignKey("generation_requests._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("cold", sa.Boolean, nullable=False),
)

# Images a request returned, from /history. `image_id` is the expected
# `{output_library_id}:{subfolder/filename}`; it is joined to `images` on read,
# so "waiting for scan" is just "no row yet".
generation_outputs = sa.Table(
    "generation_outputs",
    metadata,
    sa.Column(
        "request_id",
        sa.Integer,
        sa.ForeignKey("generation_requests._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("idx", sa.Integer, primary_key=True),
    sa.Column("filename", sa.Text, nullable=False),
    sa.Column("subfolder", sa.Text, nullable=False, server_default=""),
    sa.Column("image_id", _BINARY, nullable=False),
)

# The LLM's last check of an image (services/llm/feedback.py): the result as the
# API returns it. Its per-tag verdicts also teach services/llm/strengths.py
# what a checkpoint draws that the tagger can't see.
llm_feedback = sa.Table(
    "llm_feedback",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("model", sa.Text, nullable=False),
    sa.Column("at", sa.Float, nullable=False),
    sa.Column("result", sa.JSON, nullable=False),
)

# Prompted tags an LLM check found drawn though the tagger didn't see them
# ("there after all"), per image: rebuilt with each check (feedback._save),
# for the search's `drawn:` term. Framing verdicts are left out (strengths.py
# UNJUDGED).
llm_seen = sa.Table(
    "llm_seen",
    metadata,
    sa.Column(
        "image_id",
        _BINARY,
        sa.ForeignKey("images._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("tag", sa.Text, primary_key=True),
)

# Background LLM checks (services/llm/auto.py): an image waiting for its
# check, or why its last one failed. Kept across restarts. No foreign key:
# Generate queues an output's id before the scan creates its row.
llm_checks = sa.Table(
    "llm_checks",
    metadata,
    sa.Column("image_id", _BINARY, primary_key=True),
    # "waiting" or "failed".
    sa.Column("state", sa.Text, nullable=False, server_default="waiting"),
    sa.Column("reason", sa.Text, nullable=True),
    # Order of work.
    sa.Column("queued_at", sa.Float, nullable=False),
    # Start of the current wait (queued, or resumed at startup): the wait
    # for the image's row counts from here.
    sa.Column("since", sa.Float, nullable=False),
    # Waiting past this fails the check.
    sa.Column("until", sa.Float, nullable=False),
    # When the image was first seen with its thumbnail and no AI tags: the
    # wait for its tags counts from here.
    sa.Column("thumb_at", sa.Float, nullable=True),
    # Backoff after the server was unreachable or busy: not tried before.
    sa.Column("next_at", sa.Float, nullable=False, server_default="0"),
    sa.Column("tries", sa.Integer, nullable=False, server_default="0"),
    # When it failed, for pruning.
    sa.Column("ended_at", sa.Float, nullable=True),
)

# LLM memory (services/llm/memory.py): notes and visual examples the user
# saved on purpose, kept apart from any chat. A note is text; an example
# links one library image (never a copy of its pixels), its reason optional.
# No foreign key on `image_id`: a deleted or hidden image is dropped when
# memory is read, and the record keeps where it came from.
llm_memories = sa.Table(
    "llm_memories",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    # "note" or "example".
    sa.Column("kind", sa.Text, nullable=False),
    # "global", "style", "checkpoint" or "character"; `scope_key` names the
    # style, checkpoint or character ("" for global), lowercased.
    sa.Column("scope", sa.Text, nullable=False),
    sa.Column("scope_key", sa.Text, nullable=False, server_default=""),
    # "" for any, else one aspect (light, framing, ...).
    sa.Column("facet", sa.Text, nullable=False, server_default=""),
    sa.Column("text", sa.Text, nullable=False, server_default=""),
    sa.Column("image_id", _BINARY, nullable=True),
    # Where it came from: {"kind": "settings" | "chat" | ..., thread, ...}.
    sa.Column("source", sa.JSON, nullable=False),
    sa.Column("revision", sa.Integer, nullable=False, server_default="1"),
    sa.Column("created_at", sa.Float, nullable=False),
    sa.Column("updated_at", sa.Float, nullable=False),
)

# What the user said in several conversations, offered as a memory
# (services/llm/patterns.py, M6). `state`: "open" (offered), "dismissed" (kept
# with its text, so the same isn't offered again) or "spent" (saved or
# forgotten: no text). `evidence`: links to the statements ([conversation key,
# part id, a hash of the words]), never their words; no statement of any row
# counts for another suggestion. Conversations come and go, hence no foreign
# key; what is gone doesn't count when the row is read.
llm_patterns = sa.Table(
    "llm_patterns",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("text", sa.Text, nullable=False, server_default=""),
    sa.Column("scope", sa.Text, nullable=False, server_default="global"),
    sa.Column("scope_key", sa.Text, nullable=False, server_default=""),
    # The saved note it goes against, which saving it replaces.
    sa.Column("replaces", sa.Text, nullable=True),
    sa.Column("evidence", sa.JSON, nullable=False),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Trials (services/llm/trials.py, M3): a batch queued on a Conversation branch
# that builds from a baseline image, kept only while trial history is on
# (a memory setting, off by default) and never for a private turn. The
# snapshots copy values, so deleting a batch or image changes nothing here;
# hence no foreign keys to them. `thread_key` is the browser thread's random
# key: deleting the thread deletes its rows.
llm_trials = sa.Table(
    "llm_trials",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("thread_key", sa.Text, nullable=False),
    sa.Column("branch", sa.Integer, nullable=True),
    sa.Column("batch_id", sa.Integer, nullable=False),
    sa.Column("batch_created", sa.Float, nullable=True),
    sa.Column("baseline_image", _BINARY, nullable=False),
    # recipe_diff.from_batch / from_metadata: the recipes as values.
    sa.Column("baseline", sa.JSON, nullable=False),
    sa.Column("trial", sa.JSON, nullable=False),
    # The applied proposal's changes at queue time (None: unknown), for
    # telling the user's own edits apart in the diff.
    sa.Column("proposed", sa.JSON, nullable=True),
    sa.Column("diff", sa.JSON, nullable=False),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Outcome events: one explicit judgment of two images each, `_id` the
# client's own unique id, so a resend stores once. What they teach
# (observations) is derived on read and never stored.
llm_outcomes = sa.Table(
    "llm_outcomes",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("thread_key", sa.Text, nullable=False),
    sa.Column(
        "trial_id",
        sa.Text,
        sa.ForeignKey("llm_trials._id", ondelete="CASCADE"),
        nullable=True,
    ),
    # The thread's branch it was judged on (None: kept before it was sent).
    sa.Column("branch", sa.Integer, nullable=True),
    # Each image: {image, role, batch, seed, index}, as resolved when judged.
    sa.Column("first", sa.JSON, nullable=False),
    sa.Column("second", sa.JSON, nullable=False),
    # first / second / both / neither / split; None for an effect alone.
    sa.Column("preference", sa.Text, nullable=True),
    # For a split: {aspect: first | second | both | neither}.
    sa.Column("aspects", sa.JSON, nullable=True),
    # better / worse / unchanged / mixed; None for a preference alone.
    sa.Column("effect", sa.Text, nullable=True),
    # The aspect the trial meant to change (light, framing, ...), "" for none.
    sa.Column("aspect", sa.Text, nullable=False, server_default=""),
    sa.Column("note", sa.Text, nullable=False, server_default=""),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Generate's conversations (services/llm/conversations.py): a header, and the
# conversation split into parts the browsers merge by id. `rev` counts a
# conversation's writes; a part carries the rev that last wrote it, so a
# browser asks for what changed since the one it has. A deleted conversation
# keeps its header (`deleted_at`), so a device that was away can't bring it
# back. Private turns are never here, only their place.
conversations = sa.Table(
    "conversations",
    metadata,
    # The thread's random key, the same one llm_trials goes by.
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("name", sa.Text, nullable=False, server_default=""),
    # When its latest turn was added (ms, the browser's clock).
    sa.Column("last", sa.Float, nullable=False, server_default="0"),
    sa.Column("rev", sa.Integer, nullable=False, server_default="0"),
    sa.Column("deleted_at", sa.Float, nullable=True),
)

conversation_parts = sa.Table(
    "conversation_parts",
    metadata,
    sa.Column(
        "conversation_id",
        sa.Text,
        sa.ForeignKey("conversations._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("part", sa.Text, primary_key=True),
    # None: the part was deleted.
    sa.Column("data", sa.JSON(none_as_null=True), nullable=True),
    sa.Column("rev", sa.Integer, nullable=False),
    # The page that wrote it, so one whose answer got lost knows its own.
    sa.Column("by", sa.Text, nullable=False, server_default=""),
)

# Runs (services/generate/runs): approved work the server queues by itself, a
# calibration sweep or an experiment, inside a budget. `_id` is the browser's,
# so a Start sent twice is one run. What it may do is copied in at Start:
# nothing here points at a batch or an image, which the user may delete.
runs = sa.Table(
    "runs",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    # "sweep" or "experiment".
    sa.Column("kind", sa.Text, nullable=False),
    # An experiment's: "supervised" (each step waits for approval) or "auto".
    sa.Column("mode", sa.Text, nullable=True),
    # The conversation it was started in, if any: deleting that deletes it.
    sa.Column("thread_key", sa.Text, nullable=True),
    # running / waiting / paused / stopping / ended, and why (runs/model.py).
    sa.Column("state", sa.Text, nullable=False),
    sa.Column("reason", sa.Text, nullable=True),
    sa.Column("detail", sa.Text, nullable=False, server_default=""),
    # Counts the changes of state: what was decided on an older one is void.
    sa.Column("rev", sa.Integer, nullable=False, server_default="0"),
    sa.Column("goal", sa.Text, nullable=False, server_default=""),
    # As approved: never changed after Start.
    sa.Column("plan", sa.JSON, nullable=False),
    sa.Column("allowed", sa.JSON, nullable=False),
    sa.Column("locks", sa.JSON, nullable=False),
    # {generator_id, graph, inputs, seed, image}.
    sa.Column("baseline", sa.JSON, nullable=False),
    sa.Column("max_images", sa.Integer, nullable=False),
    sa.Column("max_seconds", sa.Float, nullable=False),
    # Where the planner is (a sweep's stages and picks).
    sa.Column("progress", sa.JSON, nullable=False),
    # Seconds spent running up to `clock_at`, which is this process's
    # monotonic clock: NULL when the run isn't running, and after a restart.
    sa.Column("seconds_used", sa.Float, nullable=False, server_default="0"),
    sa.Column("clock_at", sa.Float, nullable=True),
    # Failures up to this step were seen by the user, who resumed.
    sa.Column("retry_from", sa.Integer, nullable=False, server_default="-1"),
    sa.Column("created_at", sa.Float, nullable=False),
    sa.Column("ended_at", sa.Float, nullable=True),
    # Its conversation was deleted with a job still in ComfyUI: emptied, and
    # kept only until that job is settled.
    sa.Column("deleted_at", sa.Float, nullable=True),
)

# One image a run made or tried to. It outlives its batch, so all that is
# shown of it is copied; the batch holds the run id and step number.
run_steps = sa.Table(
    "run_steps",
    metadata,
    sa.Column(
        "run_id",
        sa.Text,
        sa.ForeignKey("runs._id", ondelete="CASCADE"),
        primary_key=True,
    ),
    sa.Column("n", sa.Integer, primary_key=True),
    # proposed (waits for approval) / approved / skipped, queued / made (not
    # in the library yet) / done / hidden / missing / failed / cancelled.
    sa.Column("state", sa.Text, nullable=False),
    # The step whose recipe it changes; NULL for the baseline.
    sa.Column("parent", sa.Integer, nullable=True),
    # NULL for the output the run started from.
    sa.Column("batch_id", sa.Integer, nullable=True),
    sa.Column("inputs", sa.JSON, nullable=False),
    # The checkpoint, size and settings those came to, with what they leave
    # to the workflow filled in as it was then.
    sa.Column("recipe", sa.JSON, nullable=False, server_default="{}"),
    # recipe_diff.diff from the run's baseline, and from its parent.
    sa.Column("changes", sa.JSON, nullable=False),
    sa.Column("change", sa.JSON, nullable=False),
    # The planner's own: a sweep's stage and value.
    sa.Column("data", sa.JSON, nullable=False),
    # What it counts against the budget: 0 until it is queued, 1 from then
    # on, then the images really made, 0 again when ComfyUI never took it.
    sa.Column("images", sa.Integer, nullable=False),
    sa.Column("image_id", _BINARY, nullable=True),
    # As generation_run_times / generation_run_loads have them.
    sa.Column("seconds", sa.Float, nullable=True),
    sa.Column("cold", sa.Boolean, nullable=True),
    sa.Column("error", sa.Text, nullable=False, server_default=""),
    sa.Column("created_at", sa.Float, nullable=False),
    sa.Column("settled_at", sa.Float, nullable=True),
)

# Every image a run made, kept when its run and batch are both gone: such
# images are off-setting on purpose and never count as the user's habits or
# as what a checkpoint draws.
run_images = sa.Table(
    "run_images",
    metadata,
    sa.Column("image_id", _BINARY, primary_key=True),
    # When it was made: a file much newer than that at the same path is
    # another image (image_marks.not_run_image).
    sa.Column("at", sa.Float, nullable=False, server_default="0"),
)

# Every image a private batch made (its inputs' `private`), kept when the
# batch no longer lists it. Only that it is, none of what was said.
private_images = sa.Table(
    "private_images",
    metadata,
    sa.Column("image_id", _BINARY, primary_key=True),
    # As run_images.at (batches.private_image).
    sa.Column("at", sa.Float, nullable=False),
)

# What the user picked in a calibration (services/generate/runs/
# calibration.py): one row per setting tested in a run. Values, not links, so
# it outlives the run. Evidence of one prompt and one seed.
calibration_findings = sa.Table(
    "calibration_findings",
    metadata,
    sa.Column("_id", sa.Text, primary_key=True),
    sa.Column("run_id", sa.Text, nullable=False),
    # model_names.ckpt_key, and the file name as it was sent.
    sa.Column("checkpoint", sa.Text, nullable=False),
    sa.Column("checkpoint_name", sa.Text, nullable=True),
    sa.Column("workflow", sa.Text, nullable=False),
    # recipe_diff.graph_hash of the workflow as tested.
    sa.Column("graph", sa.Text, nullable=False),
    sa.Column("setting", sa.Text, nullable=False),
    # {prompt, negative, seed, width, height}, and the other settings.
    sa.Column("conditions", sa.JSON, nullable=False),
    # [{value, seconds, loading, image}], the starting value among them.
    sa.Column("tried", sa.JSON, nullable=False),
    # {value}: wrapped, so a NULL is never a pick.
    sa.Column("pick", sa.JSON, nullable=False),
    sa.Column("created_at", sa.Float, nullable=False),
)

# Offers to calibrate the user turned down.
calibration_dismissals = sa.Table(
    "calibration_dismissals",
    metadata,
    sa.Column("checkpoint", sa.Text, primary_key=True),
    sa.Column("workflow", sa.Text, primary_key=True),
    sa.Column("at", sa.Float, nullable=False),
)


# --- Indexes ------------------------------------------------------------------
sa.Index("ix_runs_state", runs.c.state)
sa.Index("ix_runs_thread", runs.c.thread_key)
sa.Index("ix_run_steps_state", run_steps.c.state)
sa.Index(
    "ix_calibration_findings_model",
    calibration_findings.c.checkpoint,
    calibration_findings.c.workflow,
)
sa.Index(
    "ix_conversation_parts_rev",
    conversation_parts.c.conversation_id,
    conversation_parts.c.rev,
)
# A batch id can come back after its batch is deleted: its creation time
# tells the two apart.
sa.Index(
    "ux_llm_trials_thread_batch",
    llm_trials.c.thread_key,
    llm_trials.c.batch_id,
    llm_trials.c.batch_created,
    unique=True,
)
sa.Index("ix_llm_outcomes_thread", llm_outcomes.c.thread_key)
sa.Index("ix_llm_outcomes_trial", llm_outcomes.c.trial_id)
sa.Index("ix_llm_memories_scope", llm_memories.c.scope, llm_memories.c.scope_key)
# The search's `drawn:` term looks a tag up.
sa.Index("ix_llm_seen_tag", llm_seen.c.tag)

# Feed orders (services/images/feed.SORTS). Each expression must match the
# feed's sort keys exactly for SQLite to use it (image_feed imports these, and
# test_image_feed checks the plan), and every index a
# feed filter can lead with ends in the same keys, so a filtered or scoped page
# walks one index in order instead of sorting all matches. "Oldest" walks the
# newest-first indexes backwards.
SORT_RECENT = sa.func.coalesce(images.c.mtime, sa.literal_column("0"))
SORT_SCORE = sa.func.coalesce(images.c.score, sa.literal_column("0"))
SORT_SHUFFLE = sa.func.coalesce(images.c.shuffle_key, sa.literal_column("0"))
_newest = (SORT_RECENT.desc(), images.c._id.desc())
_top = (SORT_SCORE.desc(), *_newest)
_shuffle = (SORT_SHUFFLE, images.c._id)

sa.Index("ix_images_recent", *_newest)
sa.Index("ix_images_top", *_top)
sa.Index("ix_images_lib_recent", images.c.library_id, *_newest)
sa.Index("ix_images_lib_top", images.c.library_id, *_top)
sa.Index("ix_images_shuffle", *_shuffle)
sa.Index("ix_images_lib_shuffle", images.c.library_id, *_shuffle)
sa.Index("ix_images_has_tags_recent", images.c.has_tags, *_newest)
sa.Index("ix_images_has_ai_tags_recent", images.c.has_ai_tags, *_newest)
sa.Index(
    "ix_images_lib_has_tags_recent", images.c.library_id, images.c.has_tags, *_newest
)
sa.Index(
    "ix_images_lib_has_ai_tags_recent",
    images.c.library_id,
    images.c.has_ai_tags,
    *_newest,
)
sa.Index("ix_images_model_recent", images.c.gen_model, *_newest)
# The quarantine count on Overview (and the quarantined view's lookup).
sa.Index("ix_images_quarantined", images.c.quarantined)
# AI-tag coverage (services/ai/coverage.py, polled while a job runs): its
# per-library counts read this narrow index instead of the wide rows. The last
# three are what the sensitivity filter reads (visibility.image_level).
sa.Index(
    "ix_images_coverage_level",
    images.c.library_id,
    images.c.quarantined,
    images.c.has_ai_tags,
    images.c.has_tags,
    images.c.rating,
    images.c.rating_manual,
    images.c.tag_level,
)
# Also serves the Rules page's per-signature GROUP BY.
sa.Index("ix_images_sig_recent", images.c.gen_workflow_sig, *_newest)

# Superseded by the indexes above (they ended in `_id`, the old feed order).
# ensure_schema drops them from existing databases.
RETIRED_INDEXES = (
    "ix_images_lib_id",
    "ix_images_lib_has_tags",
    "ix_images_lib_has_ai_tags",
    "ix_images_gen_model",
    "ix_images_gen_workflow_sig",
    "ix_image_tags_tag",
    "ix_image_tags_base",
    # Superseded by ix_images_group_recent (same leading column).
    "ix_images_gen_group_id",
    # Superseded by ix_images_coverage_level (the same columns and more).
    "ix_images_coverage",
)

# The grouped view's probe (feed.list_groups): a batch's members in feed
# order, so "does a member sort before this row" seeks to the row's own key.
# The leading column alone serves every other lookup by batch.
sa.Index("ix_images_group_recent", images.c.gen_group_id, *_newest)
sa.Index("ix_images_group_top", images.c.gen_group_id, *_top)
sa.Index("ix_images_group_shuffle", images.c.gen_group_id, *_shuffle)
# Covering (x, image_id): tag counts and `$in` lookups read the index alone.
sa.Index("ix_image_tags_tag_img", image_tags.c.tag, image_tags.c.image_id)
sa.Index("ix_image_tags_base_img", image_tags.c.base, image_tags.c.image_id)
sa.Index("ix_image_gen_terms_term", image_gen_terms.c.term)
sa.Index("ix_image_loras_name", image_loras.c.name)
sa.Index("ix_image_embeddings_name", image_embeddings.c.name)
sa.Index("ix_gen_raw_lib", image_gen_raw.c.library_id)
sa.Index("ix_gen_raw_lib_sig", image_gen_raw.c.library_id, image_gen_raw.c.workflow_sig)
sa.Index("ix_gen_raw_sig", image_gen_raw.c.workflow_sig)
sa.Index(
    "ix_generation_requests_batch",
    generation_requests.c.batch_id,
    generation_requests.c.idx,
)
sa.Index("ix_generation_requests_state", generation_requests.c.state)
# An image's Generation batch (the viewer's strip, Remix).
sa.Index("ix_generation_outputs_image", generation_outputs.c.image_id)
