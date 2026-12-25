# LLM integration plan

Status: POC built on `feat/llm-poc` (2026-12-19), feedback tab, character tools and remix by description added the same day. Evaluated and given per-checkpoint learning on `feature/llm` (2026-12-20, see Evaluation and Checkpoint strengths). Measured against a real library and a self-hosted Gemma 4 vision model (see Evaluation). Decisions marked **open** wait for the user. The rest is decided by the POC numbers below.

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

## Evaluation (2026-12-20)

Three bench scripts grade the LLM's answers on a snapshot of the library (`bench/llm/`, usage in `bench/README.md`). All three call the app's own code, so they measure what the app asks. Raw results hold tag and checkpoint names and stay under `local-setup/`. Numbers below are from one local vision model. Checkpoints are named by size rank only.

**Which model.** Every number below is from Gemma 4 reading images through its own vision encoder, self-hosted. It is free and local, so it is the floor for what Moiré can expect, not a measure of what current hosted models do with images. The weak spots below (framing, pose and scene verdicts, decoys called present) are this model's, and the scripts are there to measure a stronger one the same way: point the connection at it and rerun them.

### Feedback verdicts (`feedback_eval.py`)

Each check plants 8 tags in the "missed" list with a known answer:
- 4 the tagger scores at least 0.85 (present);
- 2 sibling decoys sharing a suffix with a present tag (`red_hair` beside `blonde_hair`);
- 2 plausible decoys common in the library's prompts.

Both kinds of decoy score at most 0.01. All 8 are appended to the prompt, as a prompted tag would be. 114 images were checked across the 6 biggest checkpoints.

Ablations ran on the first 40 images and repeats on the first 25, so each is set against the app's own run on the same images:

| Images | Condition | Present tags recognised | Absent tags called there | Accuracy |
|---|---|---|---|---|
| All 114 | As the app asks | 96% | 20% | 88% |
| First 40 | As the app asks | 97% | 18.5% | 89% |
| First 40 | No image (`blind`) | 94% | 32.5% | 81% |
| First 40 | No TAGGER SAW list (`noseen`) | 96% | 17% | 89% |
| First 25 | As the app asks | 99% | 14% | 92% |
| First 25 | Same check again (`repeat`) | 99% | 15% | 92%, with 95.5% of verdicts identical |

Shares are of the tags given a verdict. On 8.6% of planted present tags (39 of 456) the model gave no verdict at all. The feedback result lists those as unchecked.

- **"Not drawn" is trustworthy:** only 3.5% of present tags got it.
- **"There after all" leans on the prompt.** On the same 40 images, the image cuts false "there" from 32.5% to 18.5%, so vision does the work only in part.
- **The TAGGER SAW list doesn't help here:** without it, false "there" was 17%, against 18.5% with it. The earlier POC result (0 of 60 decoys called present) used absurd decoys that weren't in the prompt; plausible prompted decoys are the real case.
- **By facet** (absent tags called there): clothing 6%, looks 21%, poses 23%, settings 28%, framing 54%. Framing (`close-up`, `upper_body`) and shades of hair or age are judgment calls where the tagger's 0.01 is debatable as truth, so part of the 20% is the yardstick. Clothing and objects are where verdicts can be taken at their word.
- **A stricter wording** ("the prompt is not evidence; use partial for matters of degree") made it worse on the same 60 images: 23% against 18%. The shipped wording stays.
- **Prompt fixes:** 99.5% of the suggested fix tags are grounded.
- **Latency:** 3.5 s median per check, 4.6 s at the 95th percentile.

### Characters (`character_eval.py`)

A character's name in the prompt used to be one more missed tag: the model often took it for an artist's style and called it there. Now the request says it names a character and lists their usual look. 20 images of 20 characters, 2026-12:

| Asked about | Without the look | With it |
|---|---|---|
| The right character: there | 19 of 20 | 19 of 20 |
| Another character's name, nothing else said of them: absent | 16 of 20 | 20 of 20 |
| A usual look the prompt changes on purpose (hair colour): there | not asked | 18 of 20, 1 partial |

The other missed tags kept their verdict in 345 of 373 cases, against 359 when the old request was simply asked again; the changes went both ways about equally, mostly on style words. An image without a character the tagger missed is asked about exactly as before.

### Adherence and looks (`look_eval.py`)

The user's rule: a good-looking image that misses a couple of prompted tags or adds some arbitrary ones beats a faithful, mediocre one. Their ratings (1 to 5 stars) are the only ground truth for "better", so both judges were measured against them.

- **Adherence barely follows the ratings.** On 190 rated images, the share of prompted tags the tagger saw (tags it knows, weights and quality words left out) has a rank correlation of 0.18 with the rating. The mean share climbs from about 0.5 at 1 to 2 stars to 0.62 at 4 stars and is no higher at 5 (19 images). The bar stays as a measure of the prompt, not of the picture.
- **Gemma can't pick the better image.** 80 pairs from the same checkpoint, ratings at least 2 stars apart, shown side by side with no prompt, each asked in both orders. It agreed with the ratings 54% of the time (57% on the 7 pairs sharing a prompt), said "first" 81% of the time, and gave the same pick in both orders only 38% of the time. Its reasons are the same stock praise ("better composition, more natural lighting") whichever image it picks. For comparison, the image with the higher adherence was the higher rated one 59% of the time.
- **So nothing grades the look.** No score, no pick, and the summary describes the picture without praising it. A stronger model should be measured the same way (`look_eval.py`) before any quality judgment ships.
- **The feedback prompt was reframed to the rule** (2026-12-20). It says a good picture matters more than the letter of the prompt. Fixes cover only misses that matter to the subject (who, outfit, action, place) or what hurts the image. Unasked extras are flagged only when they hurt it. The summary describes the picture and leaves out quality words. The verdict wording is unchanged apart from "give a verdict for every missed tag": the first draft without it left 10% of planted tags unanswered (mostly present ones, which then read as style words), against 6% before. On the same 40 images as the previous wording:

| Wording | Present tags recognised | Absent tags called there | Accuracy | Unanswered | Fixes |
|---|---|---|---|---|---|
| Previous | 96.5% | 19.1% | 88.3% | 6.2% | 135 |
| Reframed, summary line without "no quality words" | 96.9% | 18.1% | 89.4% | 0% | 113 |
| Reframed, with the defect slot | 96.1% | 20.6% | 87.5% | 2.2% | 117 |
| Reframed, defect slot dropped (shipped) | 95.5% | 16.4% | 89.5% | 1.6% | 138 |

The first two reframed runs differ only in the summary line, so their gap (about 3 of 160 absent tags) is run-to-run noise: the verdicts hold, fewer go unanswered, and fixes drop by about an eighth. The planted decoys are absent by design, so most fixes here are for them. The planted tags are all words the tagger knows, so "every missed tag" was also checked on 8 real rated images: it added 41 verdicts. Every new "not drawn" was a concrete tag (clothing, pose, place), all on one image where the old wording had answered 12 of 46. The style words it newly judged were all called there, so none counts against the image.

Dropping the defect slot (the "Worth a look" field) left the verdicts where they were: fewer absent tags called there (16.4% against 20.6%, about 7 of 160, within run-to-run noise) and about a sixth more fixes, which go mostly to the planted decoys.

Spot checks on rated images: the previous wording called a 2-star image "beautifully rendered", praised all four 5-star ones ("high quality", "excellent composition") and faulted hands or anatomy in three of them. The reframed one describes subject and style on both. Checks saved before the change keep their old summaries until the image is checked again.

### Checkpoint strengths (`strengths_eval.py`, no LLM)

Each checkpoint's images were split into thirds by time. Every checkpoint with at least 60 images is reported.
- **Choosing the shrinkage prior:** train on the first third, score on the second. The grid was 2 to 20 trials, toward the tag's library-wide rate or toward halfway between it and 0.5.
- **Everything below:** train on the first two thirds, score on the last. The choice never saw it.
- **Score:** log loss on whether the tagger sees each prompted tag. Lower is better.

| Checkpoint (images) | One rate | Tag's rate everywhere | Checkpoint's raw rate | App (`Strengths.rate`) | Rank order kept (Spearman, tags) |
|---|---|---|---|---|---|
| 1, anime (952) | 0.746 | 0.337 | 0.334 | 0.339 | 0.87 (143) |
| 2, anime (321) | 0.571 | 0.433 | 0.431 | 0.419 | 0.27 (125) |
| 3, older anime base (317) | 0.777 | 0.820 | 0.732 | **0.674** | 0.74 (76) |
| 4, photo (173) | 0.657 | 0.463 | 0.386 | 0.386 | 0.74 (34) |
| 5, anime (172) | 0.591 | 0.533 | 0.556 | **0.515** | 0.08 (60) |
| 6, anime (109) | 0.582 | 0.462 | 0.483 | 0.470 | 0.62 (36) |
| 7, anime (66) | 1.023 | 0.317 | 0.306 | 0.304 | (8 tags) |
| **All, per trial** | 0.687 | 0.465 | 0.448 | **0.434** | |

- **Which prior:**
  - The validation split picked 5 trials toward the halfway point.
  - The app uses 10 trials toward the halfway point, which was chosen earlier on an older two-way split.
  - On the unseen last third they differ by 0.003 (0.434 for the app, 0.437 for the pick), so `PRIOR` stays at 10.
  - Pulling all the way to the tag's library-wide rate was worse on validation at every strength. That rate is mostly the biggest checkpoint's.
- **Where per-checkpoint learning pays:** checkpoints unlike the rest, an older base (0.67 against 0.82 for the tag-only rate) and a photo model (0.39 against 0.46). For anime checkpoints like the biggest one, the tag's library-wide rate is about as good. Most of what the counts know is which tags show at all.
- **Rank order doesn't always hold:** two smaller anime checkpoints keep almost none of their tag order from one period to the next (Spearman 0.27 and 0.08). Their prompts changed over time, so their lists are the least trustworthy.
- **How the profile's lists held up on the last third:**
  - **Reliable tags:** seen in 74 to 93% of their trials on checkpoints 1 to 6, over 10 to 68 tested tags each. On checkpoint 7, its one tested reliable tag was seen in 1 of 22.
  - **Often-left-out tags:** seen in 25% (5 tags, 65 trials), 35% (4 tags, 46), 7% (2 tags, 62) and 21% (3 tags, 19) where they were tested.
  - On checkpoint 2 they were seen in 60% (4 tags, 25 trials): the list there is wrong as often as right.

### Writer A/B (`writer_eval.py`)

10 neutral requests, 3 checkpoints, 3 runs each, with and without the checkpoint's note (180 prompts). What this measures: whether the LLM follows the note, judged by the same counts the note is made from. No images were generated, by design. It shows that Moiré's learning reaches the prompt. It does not show better pictures.

| | Without note | With note |
|---|---|---|
| Mean learned rate of the tags written (how often the tagger found them in past images) | 0.63 to 0.74 | 0.68 to 0.77 (+0.036 to +0.050) |
| Share from the reliable list | 13 to 24% | 19 to 31% |
| Grounded terms | 90 to 92% | 93 to 95% |
| Requested concepts kept | 95 to 97% | 97% |

- Paired by request and run, the note won 65 of 90.
- Every run's mean with the note beat every run's mean without, on all three checkpoints.
- The tags listed as often left out barely appear either way (1 to 3%): they show up only where a request asks for them, and the note says to keep those.

## Decisions

### Provider-agnostic connection (LangChain, 2026-12-20)

The POC spoke the OpenAI API to everything. That made a hosted provider a workaround (OpenAI-compatible gateways, hand-typed base URLs) and left Settings with nothing to offer but an address box. The connection now goes through LangChain (`services/llm/client.py`):

- **Providers** (`client.PROVIDERS`): OpenAI, Anthropic, Ollama and an OpenAI-compatible server (vLLM, llama.cpp, LM Studio) ship with Moiré. Google Gemini is listed but needs `langchain-google-genai` installed by hand (Settings shows it as not installed): its dependency chain (`cryptography` → `cffi`) carries a Python ≥ 3.15 marker, which forks the uv lock at 3.15, where `onnxruntime-gpu` has no Windows wheels. Limiting the lock's environments to Python < 3.15 would let it ship; left for later (2026-12-20).
- **The chat model** comes from `init_chat_model(model, model_provider=...)`, kept per connection. A self-signed certificate goes in as the HTTP client's `verify`.
- **The connection** is an `app_settings` row `llm_connection` (`services/llm/connection.py`): provider, model, address, key, certificate. The key is never sent back: the API returns a mask, and the mask sent back keeps the stored key. Saved, it replaces the `LLM_*` env settings, which stay as the fallback for scripts and the bench (`LLM_PROVIDER`, default `openai_compatible` when `LLM_BASE_URL` is set).
- **Picking the model.** Settings lists what the provider offers the form's key or server (`POST /llm/models`, before saving): each SDK's model list, Ollama's `/api/tags`. A local server keeps its own order and offers "Server's default" (its first model, the usual single-model case).
- **What the model can do.** LangChain's model profile answers `image_inputs` for known hosted models. A self-hosted model has no profile, so Moiré sends the tiny test image, as before, and records `vision: true/false` per connection.
- **JSON recipe** (`chat_json`): `with_structured_output(..., include_raw=True)`, trying the methods each provider takes best first (`json_schema`, then `json_mode`, then none for OpenAI-style servers; tool calling for Anthropic). The shape is still also written out in the prompt with placeholder values only: real-looking example values get copied (a hand-defect example produced hand defects on every image). A cut-off or unparsable reply moves to the next method; the plain reply is parsed tolerantly (code fences stripped, outer `{...}` cut). A bad key, a missing model or no server stops at once.
- **Tools** (`run_tools`): `bind_tools` with the OpenAI-style specs; a server that refuses tools (400 on the first round) gets the conversation back to go on without.
- Checked against the POC's server after the move: the feedback eval on 40 images gave the same numbers (false-present 19%, accuracy 88%, no errors), and the writer and character tools ran unchanged.

### Vision or text only (answers question 4)

Features follow the measured capability, and nothing pretends.

- **Vision model:** feedback and prompt writing.
- **Text-only model:** prompt writing only. Feedback stays hidden, because its verdicts would be guesses.
- **Settings** shows which one applies ("Reads images" or "Text only").

### Feedback shape

- **The diff stays deterministic.** The backend computes "Prompted, not seen" (a backend port of `adherenceGroups`, kept in step by a mirrored fixture). The port reads the AI tags from `tags[]`, as the frontend does. The POC reads the `ai` blob instead, which skips renames and merges. It leaves out boilerplate, artists, embeddings, year tags and literal-bracket leftovers. The LLM only rules on those missed tags.
- **Each verdict is one of three:** *There after all*, *Partly there*, *Not drawn*, each with a short note. Every missed tag also carries `taggable`, whether it's in the tagger's word list.
- **Also returned:**
  - **Unasked:** extras in the image that hurt it. Harmless ones aren't listed.
  - **Prompt fixes:** add, remove, weight up or weight down, in the positive or negative prompt, only for misses that matter or what hurts the image. They are grounded as below, and unknown terms are dropped.
  - **Summary:** one or two sentences describing the picture, then how far it follows the prompt. No praise.
- **No score, no look verdict.** Neither the score nor a side-by-side pick follows the user's ratings (Adherence and looks).
- **The prompted tags the tagger saw** are listed in a fold after the other tag groups, so every prompted tag shows somewhere.
- **No defects** (decided 2026-12-20: dropped). Given a slot, the model fills it: it faulted hands on most images, three of four 5-star ones included. The "Worth a look" section and its field are gone.
- **Pure win, no LLM needed:** mark "Prompted, not seen" tags that aren't in the tagger's word list as ones the tagger can't see. That's 68% of the group, and it ships on its own.

### Grounding written tags

A term's status is one of four:

- **Known:** it's in the tagger's word list, or it's a Danbooru tag or alias with at least 200 posts. Both come from the Danbooru captions these checkpoints were trained on.
- **Library:** only the library's own prompts use it. Those were partly written by LLMs too, so it shows in amber.
- **Fixed:** the existing suggested-merge resolver (`tags/canon.py`: alias, respell, colour, split, strip) read it as a real tag.
- **Unknown:** shown struck through and left out of the prompt. It is never swapped for a lookalike.

Boilerplate is stripped, because the Generator's base text adds it.

**The Sensitivity filter applies to prompt writing.** A written term above the filter's level is dropped and counted, never shown, so the Describe box can't put a hidden name in front of the user or send it to ComfyUI. The taste profile reads only images inside the filter, so the hidden tags never reach the LLM either.

### Scenes, taste and variety (2026-12-20, scratch scripts, not kept)

A conversation turned "get creative" into the user's favourite accessories on a street, and "something more adult" into the same street with adult tags added. Tests, all on the in-use local model:

- **Scene first, then tags, then a blind read-back** (the model pictures one moment in words, tags it, another call reads the tags back without the scene): on 12 of the user's 5-star images, recreated from a short request, it scored below the plain writer every run (judge 2.9 to 4.4 against 5.2 to 6.0). Rendered on the originals' seeds, it tied (like 5.4 against 4.9; the originals 9.5). It drops detail the request implies and adds its own. Dropped.
- **A style facet in taste** (`film_grain`, `limited_palette`, `graphite_(medium)`...): those belong to one series, and pushed everywhere they turned a bright cherry-blossom picture into a dark one. The Generator's base text carries the look: every render looked like the user's whatever the writer wrote. Dropped.
- **"At least one action tag"**: the user's lowest-rated images have the most (85% against 64% for 5 stars). Not a rule.
- **Replay of the conversation**: the bolt-on came back (16 of 20 street tags kept, adult tags added). A rule to rethink the picture when a request changes what it is about cut that to 1 to 5 kept. Taste capped as a tie-breaker stopped the accessory pile.
- **Vague requests collapse**: 4 of 5 "get creative" runs gave the same white-haired girl in a glowing forest. Three random common settings offered with the request ("use one, or ignore them") lifted diversity within one request from 0.59 to 0.93 (Jaccard distance), quality unchanged. The look still repeats (white hair in 4 of 5).
- **A specificity rule** (exact garments, props, setting things; no filler): filler 18-21% to 11-16%, judge within noise. The specific tags in the user's best prompts are their intent; no rule invents them.

Built: the rethink and specificity rules, taste as a tie-breaker (at most two), settings offered for a fresh write (no current prompt, no attached image), and a clash check after every write and edit (blind read-back of the tags; on a contradiction, which side doesn't fit the request is removed, shown in the chat as a looked-up step). It fired once in 12 recreated prompts, correctly.

### Taste profile

The profile is built from images rated 4 to 5. Each tag is weighed by how much more often it shows up there than in the whole library, so habits like `1girl` don't count. Then it's split up:

- **How images are shot** (framing and scene facets, sensitivity level 0).
- **Subjects** (look, outfit, pose).

All of it is a tie-breaker: the writer decides the picture from the request, then uses at most two where they fit. Told to fill what a request leaves open, it filled a vague one with the whole list.
- **Adult themes** (sensitivity level 2 or more): only when the request is adult, and left out entirely while the filter hides them.
- **Characters and artists:** characters only when the request names one or asks for a favourite.

The split is still loose:

- A tag with no level in the sensitivity list can land among the subjects, or among the shot tags (`pov`, `1boy`).
- A favourite character's look (hair colour, ponytail) still reaches requests that don't name her.

Productionizing tightens it: shot tags come only from framing and scene facets with a known level 0, and character identity tags (`character_names`) are left out of the subject tags.

### Checkpoint strengths (learned, 2026-12-20)

The LLM keeps nothing between calls, so it can't learn an image model's strengths. Moiré counts them and puts them in the prompt (`services/llm/strengths.py`):

- **Trials:** every generated image the tagger has read, per checkpoint (`gen_model`, keyed without folder or extension). A prompted tag the tagger knows either shows up in the AI tags or doesn't.
  - Weighted occurrences (`(tag:1.3)`) are left out.
  - The counts are a tag view (`tag_index.cached`), rebuilt behind tag writes. Building them takes about 0.6 s on the author's library.
- **Rate:** the checkpoint's share, shrunk 10 trials toward halfway between the tag's rate on every checkpoint and 0.5 (Evaluation).
- **The LLM's checks feed it:** feedback results are kept (`llm_feedback`). Once a tag has 3 checks on a checkpoint, "there after all" verdicts turn tagger misses into draws (partly there counts half), giving `drawn`.
  - Framing verdicts are skipped: about half of absent ones were called there.
  - Also skipped: verdicts on weighted occurrences, and verdicts on tags the tagger has since seen (after a re-tag), to match the trials.
- **Profile:**
  - **Reliable:** drawn at least 80% of the time, over at least 8 trials. Tags every checkpoint always draws (`1girl`, `solo`) are left off.
  - **Often left out:** at most 35%, and only when the checkpoint is to blame. Either other checkpoints draw the tag at least 30 points more often, or the LLM's checks confirm it.
- **Where it goes:**
  - Write and Edit take the draft's checkpoint, else its Generator's default, and add a note to the system prompt.
  - Written terms carry `render` (rate and trials). The UI doesn't show it yet.
  - `GET /llm/advice/profile?checkpoint=` returns the profile (it was `/llm/strengths`).
- **Gap:** most ComfyUI images loaded through `LoadDiskWorkflowJSON` (about 1,900 in the author's library) record no checkpoint, so they teach nothing. Reading the loaded file's checkpoint needs an extraction change and a reprojection.

### When feedback runs (decided 2026-12-19: by hand, plus an opt-in for Generate)

Measured cost: about 5 s per image on a local model.

- **By hand:** the AI Insights tab is always there and always reads so (changed 2026-12-22, by the user: before, the tab itself was the button and read "Check" until there was a result). Opening it asks nothing: on an image with no result it shows a **Check image** button, then placeholders while the check runs, then the result with Check again in the tab bar, or why it failed with Try again.
- **When there is no tab:** no connection saved, a model that can't see images, or an image without generation data. A connection that can't be reached keeps the tab: a result made before stays readable, and without one it says the model isn't answering, with Retry.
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
  - Seen by the tagger (folded)

### Characters as tools (decided 2026-12-19)

The prompt writer calls tools through the standard OpenAI `tools` / `tool_calls` API. The user's vLLM supports it with `tool_choice: auto`. There are three tools (`services/llm/tools.py`):

- **`search_characters(query)`** searches the library's characters by any part of a name or series, most images first. It also finds names the tagger knows that have no images in the library; those can't be selected.
- **`character_look(tag)`** returns the character's recipe: identity tags (the palette) and usual outfit.
- **`select_characters(tags, role)`** is optional. With `role: drawn_in_image` it puts the characters in Generate's Character layer; their name and identity tags then come out of the written prompt, because the recipe adds them. `colour_or_style_reference` is refused, and the model is told to write the colours as scene tags instead.
  - Without the `role` argument, the model selected Nahida for "in Nahida's palette" in 6 of 6 runs. With it, 0 of 6, while "make it Nahida instead" still selected her in 3 of 3.
- **In the prompt assistant,** each picked character shows as a chip that can be switched off before Use.
- **A server that rejects `tools` (400)** gets the request without them: the writer carries on without the tools, so it can't look up or pick characters.

### Remix by description (decided 2026-12-19)

While Generate is remixing an image, the prompt assistant starts from it:

- **It sends the image's thumbnail** (when the model reads images) and the current prompt. The remixed image shows beside the input.
- **The model keeps** the image's characters (by name), outfit, pose, framing, style and artist tags, and changes only what was asked.
- **Example:** "similar to this image, but change the background so it fits Nahida's palette" kept the aviator outfit and character. It looked up Nahida's look and added `green_theme, green_background, white_flower, green_light`, without selecting Nahida.
- **Entry point:** the existing Remix button, then the prompt assistant. A "Remix with a change" field in the image view's Feedback tab could skip that step later.

### Untested idea: prompts for images without one

About 1,900 images have no prompt. With vision and the same grounding, the model could draft one for each, as known tags only. Remix would then have something better to start from than the AI tags. Try it after the feedback work.

### Where prompt writing shows

The prompt assistant at the top of Generate's Prompt card (Manual): one composer with the mode (Write new or Edit prompt, once the prompt, the cast or the editable negative has something to edit), the attached or remixed image, the draft count, the same connection and model switch as Conversation, and Send.

- **Enter** sends; **Shift+Enter** asks for three drafts, shown as options.
- **The suggestion** opens over the message line, a chip per tag or change as in Conversation's proposals; each can be left out, and **Apply** (an edit), **Use prompt** (**Replace prompt** when one is there) or **Add** (what isn't there yet, after it) takes the rest, on the draft as it is then. Written tags are coloured by status. Only a change the draft no longer fits is held back: a prefix, preset, style or setting changed meanwhile never stops one, and a tag the user added a second time meanwhile is theirs. The free character slots go to the characters left on, in order (`conversationLocks.misfits`): the chips, Apply and what a turn records all read that one answer.
- **A message sent while one is open refines it.** It is not a chat (no memory, brief or replies). An open edit goes as data (see [A message over an open suggestion](#a-message-over-an-open-suggestion)). A written prompt is sent back as `current`, only what is still on, with `open_suggestion` and, as `conversation`, the rounds so far with what was turned off. An answer with nothing to change leaves the open one.
- **It folds to a line** (remembered on the device) that shows an answer on its way and a suggestion waiting. What is typed and what waits stay with their draft for the browser session.
- Nothing is queued: the user presses Queue as before. The connected ComfyUI may be public, so a person reads every prompt before it leaves.

### A message over an open suggestion

Conversation, and Manual's Edit prompt, send it to Edit the same way (`features/generate/lib/openSuggestion.ts`, `services/llm/open_suggestion.py`):

- **The prompt as the suggestion would make it** is what the model edits (`current`, the tags, the negative prompt, the characters), fitted to the draft as it is now, so an edit made by hand meanwhile stays.
- **The open changes go beside it as data** (`open_suggestion`): `on`, what is still ticked, and `off`, what was turned down and stays out unless the message names it. `draft` is the user's own recipe without them. The prompt may then be longer than one alone may be.
- **The model returns only what the message asks for.** The server puts that together with the open changes into one suggestion for the user's own draft, so nothing depends on the model repeating the rest. Taking that suggestion gives the prompt the model edited, with its edit: every tag at its weight, the cast in its order (`tests/fixtures/mirrored/open_suggestion.json` holds both sides to it). One exception: a tag or character of the user's own that the suggestion took out and the message wants again comes back as they had it: a tag at its weight, a character in its place in the cast.
- **Something new instead** is the answer's own `start_over`: the suggestion is dropped and the edits are read against `draft`, its negative prompt and character slots too. It is ignored when the edits still change a tag of the suggestion.
- **Each answer says what it made of the suggestion** (`outcome`). `reply`: nothing, it stays open, to apply or refine after any number of questions. `refined` or `restarted`: it is settled, also when nothing is left to propose ("no hat" over +hat alone).
- **The clash check** may drop a tag here only for one of its own kind that this edit added: it also calls unrelated tags contradictory. A contradiction counts when it speaks of both, in any form (nighttime for `night`).
- **Asked again**, a message goes over the suggestion it was sent over (Retry, and Retry of an interrupted one, which keeps its turn's id), while that one is still open and never over another.
- In Conversation the suggestion of a turn with an image goes along too, though the history leaves that turn out: only its changes, which Apply would put in the prompt, never its message or reply. That of a private turn, or one that used memories, never does.
- The chat shows the suggestion before the message sent over it, and before a question's answer.

### Conversation (decided 2026-12-20)

Generate's second mode (`?mode=conversation`): a chat that refines one recipe, image by image. It is a conversation, not an edit tool.

- **The model talks.** Write and Edit take `chat: true`, and then the model also returns `reply`: plain sentences that answer a question, or say what it changed and why and what it left out. A question can come back with no changes: it is just answered, with no Apply. The reply stays in the thread whether its changes were applied or dismissed (a dismissed one reads "Suggested · not applied").
- **It reads the Insights.** The conversation context carries the selected image's full check (missed tags with verdicts and notes, unexpected things, suggested fixes), and the image itself when attached.
- **It takes a turn on its own.** When the output the user picked for review has its Insights, the model says how it came out and suggests what to change next, as a proposal to apply or dismiss. Once per batch, and only while the batch is the last thing in the thread.
- **The user queues.** Generate (on the turn that changed the recipe) and Queue are the user's clicks: the model never queues, for the same reason as above.
- **Outputs feed back in.** Use image takes an output's settings and seed, or its prompt as well, into the draft. Conversation checks every output of a batch of up to 16 images; a bigger one falls back to the user's own setting.
- **Connections.** Settings > LLM keeps several named connections (profiles), each with a default model and an optional CA certificate (pasted PEM, a file, or a path). The composer picks provider, then model, for now: the row's `model` overrides the active profile's default until Settings saves it again. A model that refuses `temperature` is asked again without one.
- Not done: streaming the reply.

### Conversations on every device (2026-12-22)

Conversations are saved by the backend, so every browser on the same Moiré shows the same list. The browser keeps a copy to work from (offline, before a save lands) and everything private.

**Parts.** A thread is split into small parts, each with an id that means the same thing on every device (`lib/threadParts.ts`): `turn:<id>`, `branch:<id>`, `left:<branch>` (the draft a branch was left with), `feel`/`item`/`verdict`/`gone`/`removed` of a branch's brief, `compare` and `card` by branch and pair, `number:<n>`, `top` (the highest number given, private outputs included), `name`, and `desk` (the draft recipe with what the model last knew of it, the locks, the selected images and the branch in use). An open proposal is on its turn. Every feel and verdict said is a part of its own, by the turn that said it (the user's by its own id), and the one that stands is read from them: the user's, else the latest turn's. So two devices saying one each lose neither, taking a turn back brings the one before it up again, and one held back leaves other devices the one it replaced. New ids are the time and a random part, so two devices adding at once don't collide; a branch's id comes from its baseline image, so both building from one image build one branch. Turns have an `order` (one past the highest seen, ties by id), never a clock.

**Server** (`services/llm/conversations.py`, `/api/v1/llm/conversations`): `conversations` (key, name, last, rev, deleted_at) and `conversation_parts` (key, part, data, rev, by). It merges nothing. The list is key, name, last and rev. `GET /{key}?since=` answers the parts changed since a rev. `POST /{key}` takes changed parts with the rev they were made on: behind, nothing is written and the missed parts come back; the browser merges and sends again. A malformed or private part is refused by id, the rest kept, and a refusal never repeats what was sent.

**Merge** (`lib/threadSync.ts`, pure). What is compared is always what a thread *shares*, against its hash when last in sync, so private content is never mistaken for a change. A part changed on one side is taken. Changed on both: an edit beats a delete; an applied proposal beats a dismissed one, which beats an open one; a batch's outputs, trial and review add up; else the later write stands. Two images given one number at once: the server's keeps it, the other gets the next, and the app's own notes naming it are corrected. A private placeholder always wins over an old public copy. The desk of the conversation in use is never replaced: a recipe changed elsewhere is offered with **Use it**. Two exceptions, both with nothing of this device's changed: opening a conversation takes the latest, and so does a page nobody has touched since it was brought up (a phone picked up again). What the page fills in by itself is not a change. A conversation with no recipe on the server (none was shared) opens on an empty one, never the one on screen, and saves none until someone makes one. An answer settles the proposal its message was sent over and no other: one another device opened meanwhile waits on its turn while the answer's is worked on.

**Never sent**: the message box, its image and its options, an interrupted message, the brief's Undo, unticked changes, and an output picked for a comment that hasn't come (two devices would both ask).

**Private** (`lib/threadShare.ts`, on the rule in `lib/trials.ts`). A private turn goes as a placeholder: its id and order. A private change *applied*, a private batch, or a recipe edited while Private turn was on is a **cause**: from the first one on, everything this device adds to the conversation is a placeholder too, since the recipe, the history and the brief all go on from it. With a cause, or while Private turn is on, the desk stays at its last shared state. Held back as well: a name taken from a private turn; brief entries a private turn added, their superseded copies and the user's rewordings of them; verdicts, comparisons, cards, numbers and branches of private outputs, and any verdict or comparison given on a private turn, or over one that was. Where an old conversation doesn't say where something came from and holds anything private, it is held back. Should a turn already saved turn private, it and what followed from it are taken off the server. Parts written by another device are never held back while they are as it wrote them (`Sync.foreign` keeps a hash of each): they can't carry this one's private turns. Rewritten here, they are judged like any other.

Every change to a thread goes through `threadSession.marked`, which marks what these rules need, and a recipe carries its own mark in the browser's store (`Desk.privateRecipe`, never sent), so a tab taking it from another takes it as private: the first turn after a recipe edited under Private turn, sent or not (`Turn.kept`; the mark goes back to the recipe when Retry or Edit removes that turn), edits logged beside a private turn, and a name taken from one.

Other devices show **Private turn** for a placeholder (a run of them as one row). Batches queued privately are part of it: the chat doesn't name them there, though they and their images are in Generations and the library as always. Their numbers are left as a gap.

**Browser copy** (`lib/threadStore.ts`): a localStorage entry per part, so a tab writes only what it changed and two tabs never overwrite each other's private turns. The header, written last, counts each change of the parts (`step`): a private change alters nothing else in it, and other tabs are told only of a value that differs. The message box and a message on its way are each tab's own (`box:<tab>`, `sending:<tab>`): a reload finds them again, what a closed tab left (or one silent for a day: an open one says hourly that it is here) goes to the next one opened, and nobody back for it in 30 days, it goes. A tab duplicated, or opened by a script, starts with the original's name (the browser copies session storage), and so does one brought back after a crash. Unless its name is noted as left (a reload), a page starts under a new one and asks the others over a BroadcastChannel (`lib/tabs.ts`; Web Locks need https): answered, it is a copy and keeps the new name; with no answer in a second, the message left under the old one is its own. When storage is full, conversations that are saved whole on the server, hold nothing only this device has (`threadShare.holdsPrivate`: anything held back, a private verdict as much as a private turn) and have no message half written in another tab leave the browser (never the server); the 50 conversation limit is gone.

**Move-over.** The old single entry (`moire.generate.conversations.v1`) is read on first open. Each thread gets a key derived from its content where it had none, is uploaded, and leaves the old entry only once the server confirmed it and anything private is in the new store. Interrupted, it goes on at the next load; the entry goes when it is empty.

**Deletes** leave a tombstone: the parts, trials and outcomes go at once, a late upload or trial under the key is refused, and the delete waits in the browser until the server has it. A conversation deleted elsewhere goes here too, unless this device holds something private, unsent or on its way: then it stays, on this device only, with **Delete here** and **Keep** (as a new conversation).

**In step** (`lib/threadSession.ts`, `useThreads` its hook): a change is stored after 500 ms and sent after 800 ms, or at once when the page hides. The list is read every 5 s while Conversation shows and on focus; any conversation this browser has whose rev differs is brought in step, and a save that failed is tried again with each list. A name given to a conversation only listed so far is kept, and shown, until the rest of it is here to take it. Two tabs count as two devices, but share one browser store, so each has the other's private turns whole. Storage trouble is only said when something is nowhere else, and when the server refuses a part.

The list isn't filtered by the sensitivity filter, as it wasn't in the browser; what the model is sent still is.

An untouched new conversation isn't uploaded, and goes when it is left. A new browser starts on one, with the list beside it.

### Images of your own (2026-12-22)

A message can carry up to six images added by hand: pasted, dropped on the conversation, or picked with **Add images**, several at once. They take the place of the output **Attach image** would send, and stay with their message through Retry, Edit, a failed send and an interrupted one (`Turn.attachments`, `Thread.staged` while it is typed). A library image, known by its address in the app, is attached as the library's (`{library}`). Any other is `{picture: id}`, never in a library or the gallery.

- **Made ready first** (`POST /llm/conversations/images/prepare`, `services/llm/pictures.py`). The file's own bytes say what it is, not its name. Upright, at the thumbnails' size, on white, one frame, a WebP with nothing but pixels, and its id is a hash of that. At most 25 MB and 64 million pixels. The body is read in memory and nothing is kept; the nginx configs pass `/api/v1/llm/` through unbuffered, so it isn't written there either.
- **Held in the browser** (IndexedDB, by conversation: `lib/pictures.ts`), and sent inline with each request that shows it to the model. So a private turn's image goes through to the model and is written nowhere else.
- **Kept on the server only while a saved turn names it** (`<THUMB_ROOT>/_conversations/<key>/<id>.webp`, `GET`/`HEAD /llm/conversations/{key}/images/{id}`). The turn is written first and the image after, and the server refuses one no turn there names: a private turn is a place there, so its image can't be kept. `threadShare` gives the browser the same answer before it sends (`Shared.pictures`). The image goes at once when its last turn does, when its turn turns private, and with the conversation. Startup clears what a stop left behind.
- **One that didn't arrive** is named in the conversation's next answer (`missing`), and any browser that has it sends it. Another device keeps a copy of what it shows, and has it before Edit takes the turn away: until it arrives, the turn stays.
- **A library image hidden, rejected or deleted since** is said, and nothing is sent, on Send and any Retry: the request marks it as added by hand (`attachment`) and the server refuses the turn. One the app attaches by itself (**Attach image**) is still left out. On a private turn the browser asks before it reads the pixels, as a thumbnail's address answers for a hidden image too.
- **What the model can't be shown is said by the image**, and Send waits: the model can't see, or images aren't shared with that kind of provider (Memory's **Example images**, which holds for these too; pausing memory doesn't).
- On a private turn a library image goes inline as well, from its thumbnail.
- Later messages go without the image; the history only says there was one. Such a turn, its reply included, stays in the history, unlike one that showed a library image (`reference`), which is left out: following up on the image needs it. So what a reply said of the image does go to another provider picked later, even one images aren't shared with. A private turn stays out of it as ever.
- Text pasted along with a file is taken as words unless it only names the file, as file managers do (`pastedImage`).
- The browser's own copies that no conversation uses go on a later load, once a day old.

### Conversation todo (2026-12-20)

In order. Tick when done.

- [x] Temperature refused (reasoning models behind an OpenAI-style API): retried without.
- [x] Connection profiles, CA certificate field, provider + model pickers in the composer.
- [x] Answer every part of a message (a character pick keeps the reply to the rest).
- [x] Sent message shows at once, skeleton reply, spinner on Send.
- [x] Batch clock counts on as "+0:12" past its estimate.
- [x] Library tools: `find_images` (tags, character, min score, best/newest/oldest/random) on the write path as a tool and on the edit path as a schema field; found images shown as thumbnails in the reply, Use image through Remix, ids carried in the context.
- [x] User's recipe edits between model turns: one grouped "You changed …" note, logged once at the next model turn and given to the model.
- [x] Tool calls shown in the chat (what the model looked up: characters, looks, library searches, tag lookups).
- [x] Retry on each model turn (ask the same message again: the latest reply is replaced in place, an older one gets the new reply appended after the thread).
- [x] A finished batch in the conversation shows the time it took (as Manual does).
- [x] Batch page's "← Generate" back link returns to Conversation, not Manual.
- [x] A library image opened from the chat: leaving the image view returns to the conversation.
- [x] Edit the last message (drops the model's turn after it); Retry under the response.
- [x] Library search takes a query in the gallery's search language (levels, exclusions, prompt words, characters).
- [x] The image up for review gets its check started when the background queue won't (setting off), so "Waiting for the check" is never a wait on nothing; a failed check offers Check again.
- [x] Full `pnpm e2e` + backend suite, then separable commits.

## Productionizing

0. **Settings** (connection done 2026-12-20, see Provider-agnostic connection):
   - Settings > LLM: provider, address, key, certificate, a model Picker fed by the provider, Save and test, "Sees images" or "Text only".
   - Done (2026-12-21): a per-connection limit (`max_parallel`, 1 local, 4 hosted by default, Calls at once in Settings up to 32), foreground calls ahead of background ones; `packages/backend/scripts/build_tag_descriptions.py` runs on the shared client.
1. **Tests:**
   - Done (2026-12-20): `packages/e2e/servers/fake_llm_server.py`, an OpenAI-compatible fake the e2e suite starts on :8192. It gives canned replies by schema name, can switch vision off, and can return a cut-off reply (`finish_reason: length`) and errors (`POST /fake/mode`). `llm-feedback.spec.ts` drives the Feedback tab with it, and the same fake's specs drive Conversation.
   - Unit tests for `parse_json`, the `chat_json` fallback chain, `Grounding.status` and the taste split.
   - Router integration tests on the `client`/`seed` fixtures.
2. **Feedback storage** (done 2026-12-20):
   - Table `llm_feedback(image_id, model, at, result JSON)`, deleted with its image. A check of an image deleted mid-run is dropped.
   - `result.input` hashes the thumbnail version, the prompt and the AI tags. A check that no longer matches reads as none.
   - Done: such a stale result shows as outdated, with "Check now".
3. **Adherence port and the "tagger can't see" mark:** the pure win above, with a mirrored fixture.
4. **Feedback UI** in the chosen variant; drop the other variants and the chip. e2e tests against the fake (`packages/e2e`, `docs/dev/e2e-scenarios.md`).
5. **Fixes into Generate** (done 2026-12-20; the user decides at each step, nothing generates on its own):
   - The Feedback tab's "Try in the prompt" rows each get a tick; **Remix with N fixes** opens Generate on the image's own workflow (else the built-in), on the same seed where that repeats the image, so the fixes are the only change. A fix on a tag the editable prompt doesn't hold (a preset's, a block's) is left out with a toast.
   - The remix strip lists the fixes tried. They ride in the batch's composer (`remix.fixes`), so each output knows them.
   - Each output then says per fix "Took", "Didn't take" or "Not known yet": an add or a stronger weight by the output's AI tags and its LLM check; a removal, a weaker weight or a negative tag by its AI tags alone (once unprompted, the check isn't asked about it). The user picks what to keep.
6. **`drawn:` search** (done 2026-12-20): a tag in the picture, the AI tag or a prompted tag an LLM check called there after all (not "partly", not framing: `strengths.UNJUDGED`). Kept in `llm_seen`, rebuilt in the same transaction as the check it comes from; the `llm_seen` migration fills it from checks kept before. A bare search already finds a prompted tag through its prompt tag; `drawn:` narrows that to where it was drawn. Clothing and objects are where "there after all" is right about 94% of the time; poses and settings less (Evaluation). A redrawn file keeps its rows until it is checked again.
7. **Describe box** (done 2026-12-21): the design system's `Input`, the last proposals kept per draft (a Conversation thread is a draft), Enter and Shift+Enter in the shortcut list, `llm-describe.spec.ts`.
8. **Auto-check of Generate outputs** (done 2026-12-21): the waiting list is the `llm_checks` table (waiting/failed, retries with backoff), so a restart resumes it; "check the last image" queues a batch's last output even when the batch ends on a cancel.

Constraints that hold throughout:

- Off when unconfigured: nothing renders and nothing connects.
- No endpoint, model name or certificate in tracked files.
- The sensitivity filter applies, because feedback reads through `find_image`'s default filter.
- Neutral tags in tests and fixtures.
