# LLM integration plan

Status: POC built on `feat/llm-poc` (2026-12-19), feedback tab, character tools and remix by description added the same day. Measured against a real library and a local OpenAI-compatible server running a vision model. Decisions marked **open** wait for the user. The rest is decided by the POC numbers below.

## Goal

1. **Feedback on a generated image.** Three readings of one image side by side: what the picture shows (the LLM looks at it), what the prompt asked for, and what the tagger saw.
2. **Writing prompts.** A plain description becomes a prompt in the user's style, using tags the image model actually knows. Images are still made by ComfyUI through Generate.

## What the POC measured

| Question | Result |
|---|---|
| Vision check | A 64 px red square with a blue circle; the answer must name both colours. Answered correctly in 0.6 s. |
| Feedback latency | 4 to 6 s per image. 16 requests at once were fine. An image costs about 280 prompt tokens whatever its size, so the 768 px thumbnail is enough. |
| "Prompted, not seen" verdicts | Every "there after all" verdict checked by eye was right (props, clothing, settings). 28 of 39 were tags the tagger knows but scored under its threshold: real tagger misses. |
| Yes-bias check | 4 certainly-absent decoy tags (biplane, piano, aquarium...) were slipped into each of the 15 images' missed lists. None of the 60 came back as present: 58 were skipped, 2 were marked "Not drawn". |
| Tagger reach | Across the library, 68% of "Prompted, not seen" tags are not in the tagger's word list at all, so it could never see them (counted after leaving out boilerplate, artists and year tags). |
| Defects (hands, anatomy) | Not reliable. Given a defects field, the model fills it on every image, usually "left hand garbled", and most hands it flagged look fine. Asked alone and told a false alarm is worse than a miss, it calls 14 of 15 images clean, and the 15th flips between runs. |
| 1 to 5 score | Doesn't follow the user's ratings: images the user rated 1 got 2 or 3, images rated 5 got 2 to 4. |
| Text-only feedback | Without the image, verdicts are guesses. |
| Prompt writing | 93 to 98% of the terms written are tags the model knows or that the library already uses. About 4 s per prompt. Abstract moods still slip in (dreamlike, ethereal, cozy). |
| Taste leakage | A taste profile built from liked images pulls the favourite character and adult tags into unrelated requests, unless it is split by facet and sensitivity (below). |
| Repair by "closest" tag | Letting the LLM pick a replacement from lookalike candidates flips the meaning: `highly_detailed_background` became `blurry_background`. Dropped. |
| JSON output | A strict JSON schema on its own made the model pad with whitespace until it hit the token limit, on 7 of 15 images. With the reply's shape also written out in the prompt, using placeholders only, 12 of 12 parsed. Plain `json_object` mode also worked, 12 of 12. |

Side finding, unrelated to the LLM: 785 images from Moiré's own runs carry prompt text like `\(shallow depth of field:1.4\)`. The composer escaped a weighted term, so ComfyUI read the brackets as literal text instead of a weight.

## Decisions

### Provider-agnostic connection

- **OpenAI-compatible only.** That covers vLLM, llama.cpp's server, Ollama's `/v1`, LM Studio, and hosted gateways. A server is just a base URL, an optional key, an optional model id, and an optional CA bundle for a self-signed certificate.
- **Picking the model.** Use `GET /models`. With no model set, take the first entry, which is the usual case for a single-model local server. With several, Settings offers a Picker.
- **What the model can do is measured, not looked up.** `/models` has no standard capability field. OpenRouter adds `architecture.input_modalities`, Ollama has `/api/show` capabilities, and LM Studio has a `vlm` type, but none of these is portable. So Moiré sends the tiny test image on save and records `vision: true/false`, keyed by server and model.
- **JSON recipe** (`services/llm/client.py` `chat_json`):
  1. Send a strict `json_schema` and also write the shape out in the prompt, with placeholder values only. Real-looking example values get copied: a hand-defect example produced hand defects on every image.
  2. If the reply is cut off or won't parse, retry with `json_object`.
  3. Then retry with no format constraint.
  4. Parse tolerantly: strip code fences, cut the outer `{...}`.
  5. Never use server-specific knobs.

### Vision or text only (answers question 4)

Features follow the measured capability, and nothing pretends.

- **Vision model:** feedback and prompt writing.
- **Text-only model:** prompt writing only. Feedback stays hidden, because its verdicts would be guesses.
- **Settings** shows which one applies ("Reads images" or "Text only").

### Feedback shape

- **The diff stays deterministic.** The backend computes "Prompted, not seen" (a backend port of `adherenceGroups`, kept in step by a mirrored fixture). The port reads the AI tags from `tags[]`, as the frontend does. The POC reads the `ai` blob instead, which skips renames and merges. It leaves out boilerplate, artists, embeddings, year tags and literal-bracket leftovers. The LLM only rules on those missed tags.
- **Each verdict is one of three:** *There after all*, *Partly there*, *Not drawn*, each with a short note. Every missed tag also carries `taggable`, whether it's in the tagger's word list.
- **Also returned:**
  - **Unasked:** unwanted extras in the image.
  - **Prompt fixes:** add, remove, weight up or weight down, in the positive or negative prompt. They are grounded as below, and unknown terms are dropped.
  - **Summary:** one or two sentences.
- **No score.** It doesn't follow the user's ratings.
- **Defects:** show as a quiet "Worth a look" with a caveat tooltip, or drop them. **Open**, decide from the mock.
- **Pure win, no LLM needed:** mark "Prompted, not seen" tags that aren't in the tagger's word list as ones the tagger can't see. That's 68% of the group, and it ships on its own.

### Grounding written tags

A term's status is one of four:

- **Known:** it's in the tagger's word list, or it's a Danbooru tag or alias with at least 200 posts. Both come from the Danbooru captions these checkpoints were trained on.
- **Library:** only the library's own prompts use it. Those were partly written by LLMs too, so it shows in amber.
- **Fixed:** the existing suggested-merge resolver (`tags/canon.py`: alias, respell, colour, split, strip) read it as a real tag.
- **Unknown:** shown struck through and left out of the prompt. It is never swapped for a lookalike.

Boilerplate is stripped, because the Generator's base text adds it.

**The Sensitivity filter applies to prompt writing.** A written term above the filter's level is dropped and counted, never shown, so the Describe box can't put a hidden name in front of the user or send it to ComfyUI. The taste profile reads only images inside the filter, so the hidden tags never reach the LLM either.

### Taste profile

The profile is built from images rated 4 to 5. Each tag is weighed by how much more often it shows up there than in the whole library, so habits like `1girl` don't count. Then it's split up:

- **How images are shot** (framing and scene facets, sensitivity level 0): applied lightly to any request.
- **Subjects** (look, outfit, pose): only to fill in what the request leaves open.
- **Adult themes** (sensitivity level 2 or more): only when the request is adult, and left out entirely while the filter hides them.
- **Characters and artists:** characters only when the request names one or asks for a favourite.

The split is still loose:

- A tag with no level in the sensitivity list can land among the subjects, or among the shot tags (`pov`, `1boy`).
- A favourite character's look (hair colour, ponytail) still reaches requests that don't name her.

Productionizing tightens it: shot tags come only from framing and scene facets with a known level 0, and character identity tags (`character_names`) are left out of the subject tags.

### When feedback runs (decided 2026-12-19: by hand, plus an opt-in for Generate)

Measured cost: about 5 s per image on a local model.

- **By hand:** the tab is the button. On an image with no result it reads "Check" with a scan icon; clicking it opens the tab and starts the check, with placeholders while it runs, then it reads AI Insights, with Check again in the tab bar. A Feedback tab picked on an earlier image doesn't open on an unchecked one (it falls back to Generation). Rejected along the way: a faint tab-bar icon over a blank tab (missed), a "Does this image match its prompt?" card (reads as a sales pitch), a lone button, a tagger-only preview of the unseen tags (repeats the Tags tab), and running on tab open (unasked LLM work).
- **Generate outputs:** Settings > LLM > "Check images from Generate as they arrive", off by default. `services/llm/auto.py` takes the ids from `jobs._finalize`, waits until each image has a thumbnail and AI tags (15 min at most), then checks them one at a time. The tab refetches an empty result every 15 s, so a background result shows up.
- A library-wide job (accepting "tagger missed" verdicts as tags) stays out: it writes Tag-state.

### Where feedback shows (decided 2026-12-19: own tab)

Feedback has its own tab in the image view, beside Generation and Tags. The user rejected the other two variants: marks on tags were unclear ("There after all" meant nothing), and the panel above the tags was crowded.

- **Check:** the tab itself ("Check" until there is a result), then Check again in the tab bar's actions. A skeleton shows while it runs.
- **Headline:** "N of M prompted tags made it in". A bar splits the count into seen by the tagger, found by the LLM (the tagger missed them), partly there and missing.
  - Style and mood words the model can't judge (cinematic, chiaroscuro) stay out of the count; a "+N style words" note lists them in its tooltip.
- **Below the headline**, each as rows of tag and note:
  - Missing
  - Partly there
  - Not asked for
  - Try in the prompt (add, remove, stronger or weaker, marked when it belongs in the negative prompt)
  - Tagger missed (a dotted underline marks tags the tagger can never see)
  - Worth a look

### Characters as tools (decided 2026-12-19)

The prompt writer calls tools through the standard OpenAI `tools` / `tool_calls` API. The user's vLLM supports it with `tool_choice: auto`. There are three tools (`services/llm/tools.py`):

- **`search_characters(query)`** searches the library's characters by any part of a name or series, most images first. It also finds names the tagger knows that have no images in the library; those can't be selected.
- **`character_look(tag)`** returns the character's recipe: identity tags (the palette) and usual outfit.
- **`select_characters(tags, role)`** is optional. With `role: drawn_in_image` it puts the characters in Generate's Character layer; their name and identity tags then come out of the written prompt, because the recipe adds them. `colour_or_style_reference` is refused, and the model is told to write the colours as scene tags instead.
  - Without the `role` argument, the model selected Nahida for "in Nahida's palette" in 6 of 6 runs. With it, 0 of 6, while "make it Nahida instead" still selected her in 3 of 3.
- **In the Describe box,** each picked character shows as a chip that can be switched off before Use.
- **A server that rejects `tools` (400)** gets the request without them: the writer carries on without the tools, so it can't look up or pick characters.

### Remix by description (decided 2026-12-19)

While Generate is remixing an image, the Describe line starts from it:

- **It sends the image's thumbnail** (when the model reads images) and the current prompt. The remixed image shows beside the input.
- **The model keeps** the image's characters (by name), outfit, pose, framing, style and artist tags, and changes only what was asked.
- **Example:** "similar to this image, but change the background so it fits Nahida's palette" kept the aviator outfit and character. It looked up Nahida's look and added `green_theme, green_background, white_flower, green_light`, without selecting Nahida.
- **Entry point:** the existing Remix button, then the Describe line. A "Remix with a change" field in the image view's Feedback tab could skip that step later.

### Untested idea: prompts for images without one

About 1,900 images have no prompt. With vision and the same grounding, the model could draft one for each, as known tags only. Remix would then have something better to start from than the AI tags. Try it after the feedback work.

### Where prompt writing shows

A Describe line at the top of Generate's Prompt card.

- **Write** (Enter) gives one proposal; **3 ideas** (Shift+Enter) gives three.
- **Edit mode** sends the current prompt along with the instruction.
- Each proposal shows its terms coloured by status, with **Use** (replace the prompt) and **Add** (append to it).
- Nothing is queued: the user presses Queue as before. The connected ComfyUI may be public, so a person reads every prompt before it leaves.

## Productionizing

0. **Settings** (`services/llm/settings.py`, an `app_settings` row `llm`):
   - Fields: URL, key (masked by `public()`), model, CA bundle path, concurrency.
   - The env vars stay as a fallback for scripts.
   - Routes: `GET/PATCH /llm/settings` and `POST /llm/test`.
   - An LLM section in the Settings registry, shaped like the ComfyUI one: Test button, model Picker, "Reads images" or "Text only".
   - Move `scripts/build_tag_descriptions.py` onto the shared client.
1. **Tests:**
   - `tests/fake_llm.py`, an OpenAI-compatible fake. It gives canned replies by schema name, can switch vision off, and can return a whitespace runaway (`finish_reason: length`) and errors.
   - Unit tests for `parse_json`, the `chat_json` fallback chain, `Grounding.status` and the taste split.
   - Router integration tests on the `client`/`seed` fixtures.
2. **Feedback storage:**
   - Table `llm_feedback(image_id COLLATE BINARY, input_key, model, created_at, result JSON)`.
   - `input_key` hashes the thumbnail version, the prompt, the AI tags and `feedback.VERSION`. A changed input shows the old result as outdated, with "Ask again".
   - Deleting an image deletes its rows.
   - The in-memory cache goes.
3. **Adherence port and the "tagger can't see" mark:** the pure win above, with a mirrored fixture.
4. **Feedback UI** in the chosen variant; drop the other variants and the chip. e2e tests against the fake (`packages/e2e`, `docs/dev/e2e-scenarios.md`).
5. **Fixes into Generate:** "Remix with fixes" applies the add, remove and weight edits to the remix document (`promptEdit.bumpWeight` for weights) and lists them in the "Remixing an image" strip.
6. **Describe box:**
   - Use `Input` from the design system.
   - Keep the last proposals per draft.
   - Add a shortcut entry and e2e tests.
7. **Auto-check of Generate outputs** (in the POC): move its waiting list into the `llm_feedback` table so a restart doesn't drop it; the LLM settings row also takes the connection (step 0).

Constraints that hold throughout:

- Off when unconfigured: nothing renders and nothing connects.
- No endpoint, model name or certificate in tracked files.
- The sensitivity filter applies, because feedback reads through `find_image`'s default filter.
- Neutral tags in tests and fixtures.
