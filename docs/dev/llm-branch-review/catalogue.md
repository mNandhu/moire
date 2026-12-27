# feature/llm review catalogue

Every finding of the 2026-12-26 review, by unit. IDs (`B1.3` = unit B1, finding 3) are used in README.md, bugs.md and TRACKER.md. Tags: kind, severity, size, leverage 1-5, confidence, test coverage. **Checked** means the coordinator read the code (or looked at the screenshot) and agrees; the rest are the reviewer's claims, with how they checked under *Verified*. Screenshots (`shots/...`) are not in the repo: they are in `local-setup/llm-branch-review/`.

## Q1. Backend code quality

*The branch is well layered at the edges: routers are mostly thin, DB access in what I read goes through async_conn/async_tx, I saw no tag write outside image_tags, and tables are defined in schema.py. The weak spots are inside: a few very large modules (writer, experiment, brief, jobs, runs/engine) and the same rule written more than once (checkpoint naming, prompt reading and editing, score summaries, trial grouping, LLM failure classification, picture-sharing permission). The second pass read in full the llm modules matching, baseline, weights, patterns, pattern_store, strengths, evidence, results, advice, feedback and client, brief from line 90, and generate jobs, batches, recipes, recipe_diff, prompt_edit, prompt_weights, usual, model_profiles and model_pages. Not covered or only partly: brief.py lines 1-89, memory.py beyond retrieval, conversations.py, trial_store.py, experiment.py and runs/ beyond the first pass, vocab, outlines, pictures beyond attach, and generate remix, lora_words, comfy_client, generator_setup and discovery; nothing was run against the app or the test suite.*

### Q1.1 Picture sharing is decided by two rules that disagree while memory is paused

`drift | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** memory.sharing() treats paused as 'nothing is shared', but pictures.attach re-implements the check as settings['pixels_<side>'] and ignores paused. With memory paused and pixel sharing on: a picture from disk is sent; one library image in a chat fails with 'Sending images to this provider is off' (writer._turn_memory, through memory.sharing); two library images fail with 'An attached image is no longer here' (memory.attachable returns [] because paused). Both messages are untrue.

**Proposal.** Decide once whether Pause covers pictures the user adds by hand, and give one function for 'may this user-picked picture go' that attach, attachable and _turn_memory all use.

**Verified.** Read all four paths and followed api/llm.py _attached to see which shape goes through which; not run.

**Evidence.** `packages/backend/src/moire/services/llm/pictures.py:164-181`, `packages/backend/src/moire/services/llm/memory.py:204-214`, `packages/backend/src/moire/services/llm/memory.py:600-613`, `packages/backend/src/moire/services/llm/writer.py:808-820`

### Q1.2 write() and edit() each assemble a chat turn (memory, advice, pictures, send check, brief capture) on their own

`dedupe | med | M | L4 | conf high | tests partial | risk med`

**Problem.** The two entry points take about 20 mostly identical parameters and repeat: config check, run_words shortcut, _turn_memory, advice.turn with the same eight arguments, joining turn.text into memories, pictures.attach, before_send set/reset, Capture create/cancel, used_memories and turn.add_to. api/llm.py declares the matching WriteBody and EditBody field by field twice. Every privacy or evidence rule added to a turn has to be added in both.

**Proposal.** One TurnRequest dataclass (the shared fields, also the base of the two request bodies) and one 'open_turn' context manager that returns memories, visuals, the send check and capture, and resets the guard on exit.

**Verified.** Read both functions and both request models.

**Evidence.** `packages/backend/src/moire/services/llm/writer.py:848-1047`, `packages/backend/src/moire/services/llm/writer.py:2748-2993`, `packages/backend/src/moire/api/llm.py:286-448`

### Q1.3 writer.py holds four modules; the split pays

`split | med | M | L4 | conf high | tests yes | risk low`

**Problem.** 3281 lines mix: fresh writing (rules, taste, sparks, clash check, _one, write), the edit prompts and schemas, ~300 lines of reply wording and claim regexes (reconciled, suggested, _DONE, _CLAIM, _WEIGHED), the _Edit tool loop (~850 lines), and pure change/cast validation. Changing one rule means finding it among unrelated regexes and prompts; the reply-wording part has no dependency on the model call at all.

**Proposal.** Cut into llm/write.py (64-1122), llm/reply.py (1495-1805 plus _by_app; pure), llm/edit_loop.py (_Edit plus prompts and schemas 1262-1492), llm/changes.py (tag_options, _recovery_options, _same_kind, unknown_tags, validated_changes, resolve_cast; pure), keeping edit()/write() as the thin entry. No behaviour change.

**Verified.** Read the line ranges; checked outside users of writer (edit, write, RunStep, TURNED_DOWN).

**Evidence.** `packages/backend/src/moire/services/llm/writer.py:64-1122`, `packages/backend/src/moire/services/llm/writer.py:1264-1440`, `packages/backend/src/moire/services/llm/writer.py:1495-1805`, `packages/backend/src/moire/services/llm/writer.py:1827-2677`, `packages/backend/src/moire/services/llm/writer.py:3139-3281`

### Q1.4 Whether an LLM failure is the server's is decided four ways, two of them by matching message text

`dedupe | med | S | L4 | conf high | tests partial | risk low`

**Problem.** experiment._down compares client.plain(e) with the literal sentences 'The LLM took too long to answer' and "Couldn't reach the LLM server" and also regexes '\d{3}:'; auto has its own _BUSY regex identical to client.failing's and calls the private client._status; client has failing() and busy(). Rewording a user message in client._category silently changes whether a run pauses or asks again, and auto and experiment already differ on 4xx.

**Proposal.** Give LlmError a status and a category set once in client._fail, and have one client.transient()/unreachable() that auto, runs and the status route read.

**Verified.** Read all four; grep for _BUSY, failing, plain.

**Evidence.** `packages/backend/src/moire/services/llm/experiment.py:98-105`, `packages/backend/src/moire/services/llm/auto.py:248-261`, `packages/backend/src/moire/services/llm/client.py:567-576`, `packages/backend/src/moire/services/llm/client.py:522-563`

### Q1.5 _Edit.proposal and _Edit.finish are two very long state machines driven by loose flags

`simplify | med | M | L3 | conf medium | tests partial | risk med`

**Problem.** proposal() keeps direct, read_only, repaired, corrected, restarted, closer, looked, first, first_negative and show, and picks one retry through a five-branch elif chain; finish() (complexity 38) mixes validation, weights, reason text, reply reconciliation and step bookkeeping with three nested closures. edit() (38) repeats 'if chat and not step' guards. The interactions between retries cannot be seen or tested one at a time.

**Proposal.** Make each retry a small function (answer, state) -> note or None tried in order, and split finish into validate (changes, negative, weights, held) and word (reply, reason). Do it together with the writer.py split.

**Verified.** Read both methods; complexity.txt numbers.

**Evidence.** `packages/backend/src/moire/services/llm/writer.py:1974-2170`, `packages/backend/src/moire/services/llm/writer.py:2445-2676`, `packages/backend/src/moire/services/llm/writer.py:2748-2993`

### Q1.6 The three optional ONNX models are three copies of one module, and api/ai.py three copies of its routes

`dedupe | med | M | L3 | conf high | tests partial | risk low`

**Problem.** model_cache_dir, downloaded, ready, start_download, cancel_download, download_state, status, activity_items, the locked session cache, unload, and (likeness, outline) the idle-unload timer with _keep are repeated; jscpd and an AST compare find identical bodies. A fix to unloading or download state has to be made three times, and a fourth model means a fourth copy.

**Proposal.** An OptionalModel class in services/ai (repo, files(), setting key, download kind, session loader, idle seconds) with those methods; the three modules keep only inference, and one router factory serves status/download/cancel.

**Verified.** Compared the three files; identical-body scan.

**Evidence.** `packages/backend/src/moire/services/ai/likeness_model.py:58-130`, `packages/backend/src/moire/services/ai/likeness_model.py:136-222`, `packages/backend/src/moire/services/ai/outline_model.py:59-124`, `packages/backend/src/moire/services/ai/outline_model.py:195-321`, `packages/backend/src/moire/services/ai/face_detect.py:52-205`, `packages/backend/src/moire/api/ai.py:140-208`

### Q1.7 experiment.py is a judge, a change model, a search and a run planner in one file

`split | med | M | L3 | conf high | tests yes | risk low`

**Problem.** 1566 lines: image comparison prompts and verdict logic (independent of runs), Change/_Search/_Match (pure step selection), and ExperimentPlanner. The planner repeats guard=before_send.set(_guard(...)); try; finally reset five times and 'except ContextChanged: raise / except LlmError: if _down(e): raise' four times.

**Proposal.** Move comparison to llm/compare_images.py, Change/_Search/_Match to llm/search_steps.py, keep the planner; add a 'guarded(cfg, ids)' context manager and one 'ask or give up' helper.

**Verified.** Read the ranges and grepped before_send uses.

**Evidence.** `packages/backend/src/moire/services/llm/experiment.py:86-285`, `packages/backend/src/moire/services/llm/experiment.py:289-830`, `packages/backend/src/moire/services/llm/experiment.py:934-1541`

### Q1.8 Models tiles count images the sensitivity filter hides; the model's own page does not

`drift | med | S | L3 | conf high | tests no | risk low`

**Problem.** resource_covers.view counts with not_quarantined(), model_pages._page counts with visible(). With the sensitivity filter on, a /models tile says e.g. '40 images' (ModelsPage.tsx:195) and the page it opens counts only the visible ones, which also tells how many are hidden. visibility.py says not_quarantined alone is only for counts that must see past the filter (AI tagging).

**Proposal.** Count with image_visibility.visible() in resource_covers.view (and decide whether model_pages._names should too).

**Verified.** Read both queries, visibility.py and the frontend use of cover.images; not run.

**Evidence.** `packages/backend/src/moire/services/generate/resource_covers.py:42-76`, `packages/backend/src/moire/services/generate/model_pages.py:341-357`, `packages/backend/src/moire/services/images/visibility.py:29-34`, `packages/backend/src/moire/services/images/visibility.py:73-77`

### Q1.9 usual.py names checkpoints by its own rule, which cuts a version off a name without a file extension

`bug | low | S | L4 | conf high | tests no | risk low`

**Problem.** usual.stem is PurePath(name).stem, so it strips whatever follows the last dot: 'foo_v1.5.safetensors' gives 'foo_v1.5' but 'foo_v1.5' (how file metadata names a checkpoint) gives 'foo_v1', and so does 'foo_v1.0'. The usual negative for foo_v1.5 therefore misses the library images made with it, and foo_v1.0 and foo_v1.5 count as one habit for a file named foo_v1. Every other new reader uses model_names.ckpt_key, which keeps the version.

**Proposal.** Delete usual.stem and use ckpt_key for both the library match and the composer match.

**Verified.** Ran usual.stem and ckpt_key on the three names in the backend venv.

**Evidence.** `packages/backend/src/moire/services/generate/usual.py:32-35`, `packages/backend/src/moire/services/generate/usual.py:121-144`, `packages/backend/src/moire/services/metadata/model_names.py:22-31`, `packages/backend/src/moire/services/metadata/gen_metadata.py:580-590`

### Q1.10 The Models page and the checkpoint list disagree on when a mean Score is shown

`drift | low | S | L3 | conf high | tests partial | risk low`

**Problem.** model_pages._scored gives an average only from SCORED_ENOUGH (5) scored images. advice._scores gives a mean from one, and the list, the comparison card and the chat show it, so one checkpoint can read 'mean 5 of 5' beside Queue and have no average on its own page.

**Proposal.** One score summary (count, average or None under SCORED_ENOUGH, optional stars) used by characters, model pages and advice.

**Verified.** Read both functions and MeanScore, which hides only a null mean.

**Evidence.** `packages/backend/src/moire/services/generate/model_pages.py:94-99`, `packages/backend/src/moire/services/llm/advice.py:221-228`, `packages/frontend/src/features/generate/components/CheckpointList.tsx:25-38`

### Q1.11 prompt_edit rebuilds prompt_parse's piece cleaning from a dozen of its private names

`boundary | low | M | L3 | conf high | tests yes | risk med`

**Problem.** prompt_edit imports _scan, _NEG_MARKER, _EMOTICONS, _SETTINGS_KEY, _WEIGHT_TAIL, _DECIMAL_WEIGHT_TAIL, _EDGE_PUNCT, _SEPARATORS, _keyword_at, _OPEN, _CLOSE and _WEIGHT_AHEAD, and _read repeats prompt_parse._clean step by step to keep offsets. A change to how the parser cleans a piece must be made twice, and nothing in prompt_parse says so.

**Proposal.** Have prompt_parse return each piece with its offsets (one cleaner that tracks positions) and export what the editor needs under public names.

**Verified.** Read prompt_edit in full; _clean itself only by name from the docstring and the imports.

**Evidence.** `packages/backend/src/moire/services/generate/prompt_edit.py:117-156`, `packages/backend/src/moire/services/generate/prompt_edit.py:197-255`, `packages/backend/src/moire/services/metadata/prompt_parse.py:1-60`

### Q1.12 A change of a prompt is applied three ways

`dedupe | low | S | L3 | conf medium | tests partial | risk med`

**Problem.** prompt_edit.apply_changes is the mirrored edit of a prompt as written. baseline.Way.text applies the same before/after pairs by re-joining parsed pieces with commas, losing lines, BREAK and groups in the prompt then sent to the model; open_suggestion composes them a third way with its own weighted-side regex and '(tag:w)' writer (prompt_edit has _WEIGHTED and _piece).

**Proposal.** Way.text should return prompt_edit.apply_changes(current, changes); move the weighted-side reader and writer to one place.

**Verified.** Read all three; did not check that apply_changes handles a many-copies change of Way exactly as the current join does.

**Evidence.** `packages/backend/src/moire/services/generate/prompt_edit.py:431-449`, `packages/backend/src/moire/services/llm/baseline.py:322-333`, `packages/backend/src/moire/services/llm/open_suggestion.py:269-336`, `packages/backend/src/moire/services/llm/open_suggestion.py:120-133`, `packages/backend/src/moire/services/generate/prompt_edit.py:333-360`

### Q1.13 brief.py is five modules in one

`split | low | M | L3 | conf high | tests yes | risk low`

**Problem.** About 990 lines hold the pydantic models, the word and clause matching that baseline, weights, patterns, pattern_store, results and writer import, the grounding and capture call, rendering of the brief, rendering of comparisons, and the Rules check. Pure text helpers can only be had by importing a module that also calls the model, and it has its own second clause splitter (938-940 beside _clauses).

**Proposal.** Move text matching to llm/words.py (with writer's _stem/_words) and comparison rendering to llm/brief_trials.py.

**Verified.** Read lines 90 to 993.

**Evidence.** `packages/backend/src/moire/services/llm/brief.py:190-365`, `packages/backend/src/moire/services/llm/brief.py:363-587`, `packages/backend/src/moire/services/llm/brief.py:590-646`, `packages/backend/src/moire/services/llm/brief.py:648-891`, `packages/backend/src/moire/services/llm/brief.py:893-993`

### Q1.14 Uncalled routes, and a memory revision history nothing shows

`dead | low | S | L2 | conf medium | tests yes | risk low`

**Problem.** No frontend or e2e code calls GET /llm/memory/{id}/revisions, GET /llm/memory/settings (the list carries them), DELETE /llm/trials, DELETE /llm/trials/all or DELETE /generate/runs/findings; only backend tests do. The llm_memory_revisions table is written on edits and read only by the uncalled route.

**Proposal.** Delete the routes and the functions only they use (and the revisions table with its writes), or wire the clear-all ones into Settings if that was intended. Ask the owner first about revisions: it may be kept on purpose as history.

**Verified.** Grepped frontend/src, e2e/tests, bench and backend tests for each path, including BASE-template calls.

**Evidence.** `packages/backend/src/moire/api/llm_memory.py:105-108`, `packages/backend/src/moire/api/llm_memory.py:256-261`, `packages/backend/src/moire/api/llm_trials.py:144-154`, `packages/backend/src/moire/api/generate/runs.py:185-188`, `packages/backend/src/moire/database/schema.py:722-744`, `packages/backend/src/moire/services/llm/memory.py:385-400`

### Q1.15 A backfill for llm_seen serves only databases that ran earlier commits of this branch

`dead | low | S | L2 | conf high | tests partial | risk low`

**Problem.** llm_feedback and llm_seen both do not exist on main, so no released database has checks without their found tags. The migration and feedback.fill_seen (and the import from services/tags into services/llm it needs) are leftovers, against the 'no backwards compatibility' decision. (_loras_by_base beside it is needed: main has recipe_edits.lora.)

**Proposal.** Remove the llm_seen entry, _fill_llm_seen and feedback.fill_seen with its test.

**Verified.** git show main:schema.py has no llm_feedback; git diff main of migrations.py.

**Evidence.** `packages/backend/src/moire/services/tags/migrations.py:38-41`, `packages/backend/src/moire/services/tags/migrations.py:64`, `packages/backend/src/moire/services/llm/feedback.py:334-345`

### Q1.16 How words are matched between a message and a tag is written three times

`dedupe | low | S | L2 | conf medium | tests partial | risk med`

**Problem.** brief has _stem/content/tag_words, writer has a second, different _stem used by _named_in and a third singular-adding _words for tag_options. brief._stem keeps 'ss/us/is' endings and handles 'ies'; writer._stem strips any s, y or e, so the same word can count as named for the clash and held-slot checks and not for the brief and reply checks.

**Proposal.** A small llm/words.py with one stemmer and the two or three match predicates, with their tests.

**Verified.** Read all; did not measure which outputs differ on real messages.

**Evidence.** `packages/backend/src/moire/services/llm/brief.py:222-253`, `packages/backend/src/moire/services/llm/writer.py:657-679`, `packages/backend/src/moire/services/llm/writer.py:1205-1214`, `packages/backend/src/moire/services/llm/writer.py:1688-1690`

### Q1.17 generate.jobs calls into llm.auto, closing a seven-module import cycle

`boundary | low | S | L2 | conf high | tests partial | risk med`

**Problem.** The queue manager decides which outputs get an LLM check (llm_auto.EVERY_OUTPUT_MAX, batch_last, queue). With feedback -> generate and strengths' function-level import of generate, this gives a cycle batches, generator_test, jobs, llm.auto, llm.feedback, llm.outlines, llm.strengths.

**Proposal.** Let jobs publish 'these outputs finished' through a listener registered at startup (as runs does with register()), so services/generate no longer imports services/llm.

**Verified.** Tarjan over relative imports.

**Evidence.** `packages/backend/src/moire/services/generate/jobs.py:82`, `packages/backend/src/moire/services/generate/jobs.py:560-620`, `packages/backend/src/moire/services/generate/jobs.py:1391-1402`, `packages/backend/src/moire/services/llm/strengths.py:345`

### Q1.18 runs/engine.py mixes the tick loop with every user action and pure recipe helpers

`split | low | M | L2 | conf medium | tests yes | risk low`

**Problem.** 1179 lines: the loop that settles and advances steps, ~430 lines of start/pause/verdict/pick handling (pick has complexity 19 and encodes sweep stage rules that otherwise live in sweeps.py), and module helpers.

**Proposal.** Move pick's stage logic to sweeps.py, traits/verdict/make_best to experiments.py's side or runs/actions.py, and the recipe helpers to runs/recipe.py. A full split of the engine class is not worth more than that.

**Verified.** Read 619-1179 and the method list.

**Evidence.** `packages/backend/src/moire/services/generate/runs/engine.py:77-610`, `packages/backend/src/moire/services/generate/runs/engine.py:619-1046`, `packages/backend/src/moire/services/generate/runs/engine.py:1049-1168`

### Q1.19 A prompt's terms and weights are read by four normalisers

`dedupe | low | S | L2 | conf medium | tests partial | risk med`

**Problem.** Each parses with parse_prompt(.., 'comfyui') and then spells a name its own way: vocab keeps case (canonical_name), permit lowercases canonical_name, recipe_diff lowercases and replaces whitespace itself, baseline groups vocab's pieces. So the check of what a run changed, the recorded diff and the chat's way back can disagree on whether two spellings (case only) are one term.

**Proposal.** One pieces() next to prompt_parse with an explicit fold-case flag, used by all four.

**Verified.** Read the four functions; did not construct a user-visible mismatch.

**Evidence.** `packages/backend/src/moire/services/llm/vocab.py:97-111`, `packages/backend/src/moire/services/generate/runs/permit.py:186-205`, `packages/backend/src/moire/services/generate/recipe_diff.py:64-82`, `packages/backend/src/moire/services/llm/baseline.py:216-228`

### Q1.20 The usual negative is read from images the sensitivity filter hides and quarantined ones

`invariant | low | S | L2 | conf medium | tests no | risk low`

**Problem.** The library query for negatives filters only by checkpoint and not_run_image. Advice, strengths, Models pages and resource covers all count visible() images only, so here alone text from hidden or quarantined images can be offered back as the user's habit.

**Proposal.** Add visibility.visible() to the negatives query (and to the gen_model spelling query).

**Verified.** Read the query; the wrong offer needs three hidden or rejected images that agree on a negative.

**Evidence.** `packages/backend/src/moire/services/generate/usual.py:121-138`, `packages/backend/src/moire/services/llm/advice.py:187-201`, `packages/backend/src/moire/services/generate/model_pages.py:338-348`

### Q1.21 results.py groups and counts trials again, not as trials.observations does

`dedupe | low | M | L2 | conf medium | tests partial | risk med`

**Problem.** The brief block the model reads is grouped by trials.observations; the app's own reply to 'what did we learn' regroups the same comparisons with _key and _per_trial. They already differ: observations never merges trials of an unknown checkpoint and keys by ckpt_key, _key uses the raw value, so two trials with checkpoint None can be reported as 'the same result 2 times: a stronger lead'.

**Proposal.** Word results.several from trials.observations(comparison_outcomes(...)), adding the level split where the wording needs it.

**Verified.** Read both groupings; did not trace when a trial's checkpoint is stored as None.

**Evidence.** `packages/backend/src/moire/services/llm/results.py:183-207`, `packages/backend/src/moire/services/llm/results.py:239-268`, `packages/backend/src/moire/services/llm/trials.py:142-235`, `packages/backend/src/moire/services/llm/brief.py:754-772`

### Q1.22 weights.Strength and strengths.Strengths are unrelated things with one name

`naming | low | S | L2 | conf high | tests yes | risk low`

**Problem.** Strength is a message about how much a tag is weighted; Strengths is how often each checkpoint draws each tag; 'strength' also means a LoRA's strength in recipes and model pages. writer.py imports both modules, so the names read as singular and plural of one type.

**Proposal.** Rename weights.Strength to WeightAsk and strengths.Strengths to DrawRates (or the module to draws.py).

**Verified.** Read both modules.

**Evidence.** `packages/backend/src/moire/services/llm/weights.py:204-224`, `packages/backend/src/moire/services/llm/strengths.py:122-131`

### Q1.23 jobs.py mixes the connection, output recording, the run-step send protocol and batch actions

`split | low | M | L2 | conf medium | tests yes | risk med`

**Problem.** 1418 lines in one class. The branch added the sent/never-answered/halt protocol of run steps and two identical delete-then-insert blocks for run_images and private_images in _finalize, whose matching read rules live apart in image_batch and batches.

**Proposal.** Move the step protocol (_claim, _unclaim, _look_for, halt, withdraw) to generate/runs/sending.py, and give image marks one module with mark(conn, table, ids, on) beside both readers.

**Verified.** Read jobs.py in full.

**Evidence.** `packages/backend/src/moire/services/generate/jobs.py:463-573`, `packages/backend/src/moire/services/generate/jobs.py:506-524`, `packages/backend/src/moire/services/generate/jobs.py:751-861`, `packages/backend/src/moire/services/generate/jobs.py:1029-1100`

### Q1.24 Vocabulary constants defined and never read

`dead | low | S | L1 | conf high | tests no | risk low`

**Problem.** model.REASONS and trials.ROLES list the allowed values but nothing validates against them or imports them, so they can drift from the strings actually written.

**Proposal.** Delete them, or assert against them where reason/role is set.

**Verified.** grep over packages/backend src and tests found only the definitions.

**Evidence.** `packages/backend/src/moire/services/generate/runs/model.py:27-45`, `packages/backend/src/moire/services/llm/trials.py:37`

**Leads left by this reviewer** (unproven unless a finding covers them)

- Privacy/bug: no UI action calls DELETE /llm/trials/all, and Settings 'clear memory' (memory.clear) does not touch llm_trials/llm_outcomes: check whether kept trial history can be cleared other than by deleting each conversation or turning it off.
- Bug: pictures.attach ignores paused memory; see first finding.
- Frontend reviewer: GET /llm/memory/{id}/revisions has no caller; confirm no history view was planned.

## Q2. Frontend code quality

*Pure logic is mostly in lib with tests; zoom sharing, triage and undo, batch member queries, thread storage and the gallery query box are sound. The weak part is Conversation.tsx and the types living in components/, then small UI parts built several times: zoom box, drawers, gone-image fallback, radio groups, disclosures, swipe. No new correctness problem stood out in the second pass beyond the hints. Not covered in full: CheckpointList and CheckpointFindings, the board/ components, most llm components beyond the first pass, pages other than ImageView, ModelsPage and ModelPage, settings sections the branch did not change (About, Appearance, Prompts, Model, Sensitivity), and small branch-added hooks and ui parts seen only in part (DropdownMenu, Toasts, AutoTextarea, useFilterOptions, useBatchPlacement, useDensity, useSelectionMode).*

### Q2.1 Conversation types and rules live in components/, imported by the lib layer, with a runtime import cycle

`boundary | med | M | L4 | conf high | tests yes | risk low`

**Problem.** conversationState.ts, conversationTurns.ts and conversationLocks.ts are pure logic but sit in components/. About ten lib files and several hooks import upward from them, and conversationState.ts and lib/runs.ts import each other (restore one way, readRuns the other). The same 553 line file also mixes thread types and reading, the text built for the model's context, and recipe diffing.

**Proposal.** Move the three files to lib/. While moving, split conversationState into thread types plus reading, conversationContext (insightsText, turnText, historyText, conversationContext) and recipeEdits. Put restore next to the form code so runs.ts no longer needs the thread file. The split pays: it removes the cycle and the upward imports with no behaviour change.

**Verified.** grepped the imports; a cycle script over features/ found this cycle and one in images/library

**Evidence.** `packages/frontend/src/features/generate/components/conversationState.ts:1-553`, `packages/frontend/src/features/generate/lib/runs.ts:11`, `packages/frontend/src/features/generate/lib/threadStore.ts:6`, `packages/frontend/src/features/generate/lib/threadSync.ts:8`, `packages/frontend/src/features/generate/lib/threadSession.ts:6`, `packages/frontend/src/features/generate/lib/threadParts.ts:7-8`, `packages/frontend/src/features/generate/lib/openSuggestion.ts:7-8`, `packages/frontend/src/features/generate/lib/threadShare.ts:7-8`

### Q2.2 Every keystroke in the conversation composer updates thread state and re-renders all of Conversation

`perf | med | M | L4 | conf med | tests partial | risk med`

**Problem.** The composer's text is a field of the thread, so typing goes through update({text}) and re-renders the whole 1018 line component: up to 40 unmemoised turns, recipeEdits(restore(...)), the privacy check that runs restore (JSON.stringify and loadDraft) several times, the run maps and a JSON.stringify for the memory preview key. Cost grows with thread length and matters most on a phone. Not measured.

**Proposal.** Keep the text in the composer and sync it to the thread debounced (and on blur, send and switch), or move the timeline into a memoised component and memoise the derivations on the thread fields they read, not on the thread object. Measure with the React profiler on a long thread first.

**Verified.** read the setText path and the render body; no profile taken

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:157`, `packages/frontend/src/features/generate/components/Conversation.tsx:575-585`, `packages/frontend/src/features/generate/components/Conversation.tsx:995-1003`, `packages/frontend/src/features/generate/hooks/useThreads.ts:1-60`

### Q2.3 Conversation.tsx is 1018 lines with about 19 state variables and 11 effects

`split | med | L | L3 | conf med | tests partial | risk med`

**Problem.** Thread delete and switch, run opening and scrolling, recipe taking and branching, comparison cards, swipe handling and the whole timeline JSX share one scope, so any change has to be read against all of it and nothing can be memoised.

**Proposal.** Split where the state is already separate: useRecipeTaking (281-482), useShownRun (?run= and scroll, 526-569), a ConversationTimeline component (timelineTurn and the log, 767-970) taking the compare card code with it, and useThreadRemoval (203-253). Do it together with the composer finding; the timeline split is the part that pays twice.

**Verified.** read the file in full

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:203-253`, `packages/frontend/src/features/generate/components/Conversation.tsx:281-482`, `packages/frontend/src/features/generate/components/Conversation.tsx:526-569`, `packages/frontend/src/features/generate/components/Conversation.tsx:767-970`

### Q2.4 llm and generate features depend on each other in both directions

`boundary | low | M | L3 | conf med | tests yes | risk low`

**Problem.** features/llm has 41 import lines from features/generate, including generate components (conversationLocks, conversationState, ConversationReply, ProposalChips, fields, Remix), while generate imports llm throughout. DescribeBox and DescribeSuggestion are Generate's assistant UI living in the other feature, so neither folder can be understood alone.

**Proposal.** Move the Generate assistant pieces (DescribeBox, DescribeSuggestion, describe.ts) into features/generate, leaving llm with connection, memory, insights and advice. Move NumberStepper (also used by settings) to components/ui, and TURN_DEADLINE to a lib file.

**Verified.** grep count of generate imports in features/llm and read the import headers

**Evidence.** `packages/frontend/src/features/llm/components/DescribeBox.tsx:1-30`, `packages/frontend/src/features/llm/lib/describe.ts:9-10`, `packages/frontend/src/features/llm/components/AssistantProvider.tsx:5`, `packages/frontend/src/features/llm/components/LlmSection.tsx:1-20`

### Q2.5 Second thumbnail URL hook with its own cache key beside useThumbUrl

`dedupe | low | S | L3 | conf high | tests partial | risk low`

**Problem.** useThumb fetches imageUrl(id,'thumb-url') under ['conversation-thumb', id] while useThumbUrl does the same under ['thumb-url', id], so the two never share a result and invalidating one misses the other. useOutputUrl is a third such hook, exported from a component file and imported by ZoomImage.

**Proposal.** Let useThumbUrl expose the error state and drop useThumb. Move useOutputUrl (original file URL) next to it in images/lib/queries.ts.

**Verified.** read all three hooks and grepped the query keys

**Evidence.** `packages/frontend/src/features/generate/components/CompareImage.tsx:8-17`, `packages/frontend/src/features/generate/components/ConversationOutput.tsx:139-146`, `packages/frontend/src/features/images/lib/queries.ts:14-28`

### Q2.6 Base model 'fits' rule is written in Python and TypeScript with no shared fixture

`drift | low | S | L3 | conf high | tests partial | risk low`

**Problem.** lineage and fits decide which checkpoints and LoRAs go together on both sides; the TS header says it mirrors the backend. tests/fixtures/mirrored has no case file for it, so a change to the parent walk or the empty-list rule on one side passes both test suites. The two agree today.

**Proposal.** Add mirrored/base_fits.json (profiles, supported, base, expected) read by one pytest and one vitest.

**Verified.** compared both implementations and listed the fixture folder

**Evidence.** `packages/frontend/src/features/generate/lib/baseModels.ts:11-24`, `packages/backend/src/moire/services/metadata/base_models.py:87-104`, `packages/backend/tests/fixtures/mirrored`

### Q2.7 Memory facet vocabulary is spelled three times and mirrored by nothing

`drift | low | S | L3 | conf high | tests no | risk low`

**Problem.** The eight facets are a literal in memory.py and again in FACET_OPTIONS; brief.ts holds the first six for verdicts. A facet added on the server is silently missing from the picker. Request limits are also copied by hand (brief.ts MAX_ITEMS, MAX_VERDICTS, MESSAGE_MAX; memory.ts MAX_TEXT; adviceApi.ts MAX_PROMPT; CONTEXT_MAX) with no test tying them to the Pydantic bounds. 'Facet' also names a different tag grouping in tagColour.ts.

**Proposal.** Put the facets and the request limits in one mirrored JSON fixture asserted from both sides, and derive FACET_OPTIONS and FACETS from one TS list.

**Verified.** compared the literals and limits; they agree today

**Evidence.** `packages/backend/src/moire/services/llm/memory.py:46-55`, `packages/frontend/src/features/llm/lib/memory.ts:14-23`, `packages/frontend/src/features/generate/lib/brief.ts:21`, `packages/frontend/src/features/tags/lib/tagColour.ts:99-100`

### Q2.8 Segmented radio controls are written many times

`dedupe | low | M | L3 | conf med | tests partial | risk low`

**Problem.** A bordered row of role=radio buttons is hand built in at least nine places (also GenerationsPage, OutfitsPage, OutfitCover, some older than the branch), with differing keyboard behaviour: some handle arrow keys, some do not. The second pass found two more with their own roving arrow keys or hidden inputs: RunTiles' PickCaption and CalibrationPicker's Small.

**Proposal.** Move one Segmented (radio semantics, arrow keys, touch size) to components/ui and use it for the branch's new copies first.

**Verified.** grepped role=radiogroup and read LlmSection's, Segments and ExperimentStart's; did not read every one for keyboard handling

**Evidence.** `packages/frontend/src/features/generate/components/Segments.tsx:1-60`, `packages/frontend/src/features/llm/components/LlmSection.tsx:437-461`, `packages/frontend/src/features/generate/components/Remix.tsx:137`, `packages/frontend/src/features/generate/components/RecipeEditor.tsx:164`, `packages/frontend/src/features/generate/components/ExperimentStart.tsx:141`, `packages/frontend/src/features/images/components/SortControl.tsx:61`, `packages/frontend/src/features/generate/components/RunTiles.tsx:89-112`, `packages/frontend/src/features/generate/components/CalibrationPicker.tsx:203-226`

### Q2.9 The zoomable image box is built twice, with the same full-screen dialog classes

`dedupe | low | M | L3 | conf high | tests partial | risk med`

**Problem.** CalibrationPicker.box() repeats ImageFrame's box: scroll container, zoom-sized inner div, press tracking with TAP_SLOP and drag-to-pan, sharing useSharedZoom. Both also carry the same hand-written Dialog className that turns it into a near full-screen (phone: full-screen) viewer. A pan or tap fix has to be made twice.

**Proposal.** Export one ZoomBox from ImageFrame.tsx (with optional swipe callback) and give Dialog a fullscreen placement.

**Verified.** Read both files in full.

**Evidence.** `packages/frontend/src/features/generate/components/CalibrationPicker.tsx:94-123`, `packages/frontend/src/features/generate/components/CalibrationPicker.tsx:147-148`, `packages/frontend/src/features/generate/components/ImageFrame.tsx:51-65`, `packages/frontend/src/features/generate/components/ImageFrame.tsx:97-98`

### Q2.10 Two side drawers are hand-built from the same parts as Dialog

`dedupe | low | M | L3 | conf high | tests partial | risk low`

**Problem.** ModelPanel and ConversationSheet each write createPortal, useModalKeys, onModalKeyDown, the focus-on-open and restore effect, role=dialog and backdrop closing, all of which Dialog already does. They have drifted: Dialog and ModelPanel close on backdrop mousedown, ConversationSheet on backdrop click, so a text selection in the sheet released over the backdrop closes it.

**Proposal.** A Drawer (side, sheet on phone) in components/ui, or Dialog placements for it.

**Verified.** Read ModelPanel, ConversationSheet and Dialog; searched createPortal.

**Evidence.** `packages/frontend/src/features/generate/components/models/ModelPanel.tsx:18-39`, `packages/frontend/src/features/generate/components/ConversationThreads.tsx:130-165`, `packages/frontend/src/components/ui/Dialog.tsx:61-133`

### Q2.11 A library image with a gone or broken fallback is written four ways

`dedupe | low | S | L3 | conf high | tests partial | risk low`

**Problem.** Each place pairs a thumbnail lookup with its own broken flag and Gone placeholder. ComparePick's option handles only a failed lookup, not an img that fails to load, so it shows a broken image where the other three show the placeholder.

**Proposal.** One LibraryImage component (id, size, fallback) used by all four, over the one thumbnail hook.

**Verified.** Read all four.

**Evidence.** `packages/frontend/src/features/generate/components/ComparePick.tsx:14-23`, `packages/frontend/src/features/generate/components/ConversationCompare.tsx:239-253`, `packages/frontend/src/features/generate/components/RunTiles.tsx:49-62`, `packages/frontend/src/features/generate/components/ZoomImage.tsx:20-32`

### Q2.12 The name:weight term and the (word:weight) prompt spelling are each written three times

`dedupe | low | S | L3 | conf high | tests partial | risk low`

**Problem.** trials.termText, runs.term and advice WEIGHTED parse 'fog:1.1' with three regexes, one of which (termText) knows emoticons such as ':3' are tags and two of which do not spell that out. termText, llmApi.termsText and toPromptText each assemble '(word:weight)', and termsText repeats promptWord inline although its comment names it.

**Proposal.** Put splitWeight(term) and weighted(word, weight) beside escapeParens in features/tags/lib/tags.ts and use them in all five.

**Verified.** Read each site; grepped for the regex.

**Evidence.** `packages/frontend/src/features/generate/lib/trials.ts:463-467`, `packages/frontend/src/features/generate/lib/runs.ts:352-355`, `packages/frontend/src/features/llm/lib/advice.ts:118`, `packages/frontend/src/features/llm/lib/llmApi.ts:379-390`, `packages/frontend/src/features/tags/lib/tags.ts:159-171`

### Q2.13 LoRA names in the recipe summary are cut by hand, wrong for backslash paths

`bug | low | S | L2 | conf high | tests no | risk low`

**Problem.** ConversationRecipe does l.name.split('/').pop() and strips only .safetensors. A Windows ComfyUI reports 'folder\\name.safetensors', so the summary shows the whole folder path, and .ckpt or .pt names keep their extension. runs.ts re-spells the shared stem function too, with a different extension list.

**Proposal.** Use stemOf from features/metadata/lib/modelNames in both, and add sft and gguf to its list if wanted.

**Verified.** read the three functions

**Evidence.** `packages/frontend/src/features/generate/components/ConversationRecipe.tsx:77`, `packages/frontend/src/features/metadata/lib/modelNames.ts:5-6`, `packages/frontend/src/features/generate/lib/runs.ts:384`

### Q2.14 Generate has its own anchored popover beside useAnchoredPlace

`dedupe | low | M | L2 | conf med | tests partial | risk med`

**Problem.** Popover.tsx places itself with its own ResizeObserver, resize and scroll listeners and its own capture Escape handler, while Picker and DropdownMenu use the shared hooks. ConversationQuick's seed drop places itself a fourth way. A placement or Escape fix has to be made in each.

**Proposal.** Rebuild Popover on useAnchoredPlace and useDismiss and move it to components/ui.

**Verified.** read Popover and grepped its listeners

**Evidence.** `packages/frontend/src/features/generate/components/Popover.tsx:30-60`, `packages/frontend/src/hooks/useAnchoredPlace.ts:1-40`, `packages/frontend/src/hooks/useKeepInViewport.ts:1-20`

### Q2.15 'N images' text helper is re-declared in many files

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** At least eight local helpers do the same count and plural text; some use toLocaleString, one forces 'en', RunCard uses none, so large counts read differently between screens. The model pages and run cards spell their own plurals too.

**Proposal.** Add count(n, one, many) to lib/format.ts and replace the local helpers.

**Verified.** grepped the declarations

**Evidence.** `packages/frontend/src/pages/ModelsPage.tsx:60`, `packages/frontend/src/features/llm/lib/advice.ts:95`, `packages/frontend/src/features/generate/components/RunCard.tsx:74`, `packages/frontend/src/features/generate/components/models/PageSections.tsx:29-30`, `packages/frontend/src/features/generate/components/QueueFrames.tsx:7`, `packages/frontend/src/features/characters/components/MergeCharacterButton.tsx:21`, `packages/frontend/src/features/onboarding/lib/onboarding.ts:136`, `packages/frontend/src/features/generate/components/models/PageSections.tsx:29-30`, `packages/frontend/src/pages/ModelsPage.tsx:60`, `packages/frontend/src/features/generate/components/RunCard.tsx:74`

### Q2.16 Phone and touch media queries are string literals in several files

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** '(max-width: 767px)' is written in four places although PHONE and TOUCH are exported, from a component file inside features/generate where shared code cannot reach them. ImageView.tsx also takes 639px as its phone width where Generate takes 767px.

**Proposal.** Move PHONE and TOUCH to lib/ and use them everywhere.

**Verified.** grepped the literal

**Evidence.** `packages/frontend/src/features/generate/components/Segments.tsx:9-10`, `packages/frontend/src/features/generate/components/Conversation.tsx:103`, `packages/frontend/src/pages/GeneratePage.tsx:437`, `packages/frontend/src/features/generate/hooks/useStickToBottom.ts:29`, `packages/frontend/src/features/activity/hooks/useBackgroundTasks.ts:224`, `packages/frontend/src/pages/ImageView.tsx`

### Q2.17 Helper caption under the reply limit field, with a server default repeated in prose

`invariant | low | S | L2 | conf high | tests no | risk low`

**Problem.** LlmSection shows a paragraph of instructions under the input, against the project's no helper captions rule, and it states '1,500 for edits', a number owned by the backend. The field is also a raw number Input where the app has NumberStepper.

**Proposal.** Drop the paragraph; put the caveat in a Tooltip on the label and leave the number out (or use it as a placeholder sent by the server).

**Verified.** read the lines

**Evidence.** `packages/frontend/src/features/llm/components/LlmSection.tsx:393-396`, `packages/backend/src/moire/services/llm/client.py:887`

### Q2.18 Three hand rolled persisted pending lists bypass lib/localPref

`dedupe | low | S | L2 | conf high | tests yes | risk low`

**Problem.** PENDING, RENAMES and PENDING_CLEARS each repeat read, try JSON.parse, shape check, and remove-when-empty write. localPref already wraps storage access and its failures.

**Proposal.** One small storedJson(key, fallback, isEmpty) helper in lib/localPref used by all three.

**Verified.** read the three blocks

**Evidence.** `packages/frontend/src/features/generate/lib/threadsApi.ts:38-67`, `packages/frontend/src/features/generate/lib/trialsApi.ts:110-122`, `packages/frontend/src/lib/localPref.ts:50-70`

### Q2.19 LLM query keys are spelled as raw literals across files

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** ['llm','status'] appears four times, ['llm','pending',id] twice and ['llm','trials',key] is built in a generate hook, while generate has generateKeys.ts for exactly this. A renamed key silently stops an invalidation.

**Proposal.** Add an llmKeys object beside llmApi and use it.

**Verified.** grepped the literals

**Evidence.** `packages/frontend/src/features/llm/lib/llmApi.ts:108-241`, `packages/frontend/src/features/llm/lib/llmApi.ts:452-484`, `packages/frontend/src/features/generate/hooks/useComparisons.ts:41-54`, `packages/frontend/src/features/generate/hooks/useThreads.ts:34`

### Q2.20 Active run fetcher is re-spelled inline in Conversation

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** Conversation calls fetchQuery with ACTIVE_RUN_KEY and its own api<Run | null>('/api/v1/generate/runs/active') queryFn, a second definition of what that cache key holds.

**Proposal.** Export the query options from lib/runs.ts and use them in both places.

**Verified.** grepped ACTIVE_RUN_KEY and read both sites

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:244-245`, `packages/frontend/src/features/generate/lib/runs.ts:192-196`

### Q2.21 Disclosure headings with a turning chevron have no shared component

`dedupe | low | M | L2 | conf high | tests partial | risk low`

**Problem.** Collapsibles are a mix of buttons with aria-expanded and native details, with chevrons that point down when open and rotate -90 when shut, down when shut and rotate 180 when open, or right and rotate 90. components/ui has none.

**Proposal.** A small Disclosure (controlled or not) in components/ui with one chevron rule; adopt as files are touched.

**Verified.** Grepped details, aria-expanded and ChevronDown, read the sites listed.

**Evidence.** `packages/frontend/src/features/images/components/viewer/GenPanel.tsx:306-320`, `packages/frontend/src/features/generate/components/models/PanelSection.tsx:8-35`, `packages/frontend/src/features/generate/components/LoraFold.tsx:25-35`, `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:137-148`, `packages/frontend/src/features/generate/components/ConversationReply.tsx:37-45`, `packages/frontend/src/features/generate/components/ConversationOutput.tsx:284-289`

### Q2.22 Horizontal swipe is hand-written three times with three thresholds

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** 45 px with a 1.5 ratio, 60 px with a 2 ratio, and 50 px with a fixed 100 px vertical cap (the last predates the branch). The two new ones do not reuse the old one.

**Proposal.** A useSwipe(onLeft, onRight) hook with one threshold and ratio.

**Verified.** Read all three; checked git show main for ImageView.

**Evidence.** `packages/frontend/src/pages/ImageView.tsx:371-412`, `packages/frontend/src/features/generate/components/CalibrationPicker.tsx:114-119`, `packages/frontend/src/features/generate/components/Conversation.tsx:854-876`

### Q2.23 The model profile draft key is re-spelled in four files

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** The key `checkpoint:<ckptKey(name)>` or `lora:<name>` is assembled by hand where drafts are written and wherever a page asks whether one is unsaved. A change to the key on one side silently stops the unsaved mark.

**Proposal.** Export draftKey(kind, name) from the drafts module.

**Verified.** Grepped ckptKey and `lora: across features and pages.

**Evidence.** `packages/frontend/src/features/generate/components/models/PageSections.tsx:100`, `packages/frontend/src/pages/ModelsPage.tsx:188`, `packages/frontend/src/pages/ModelPage.tsx:112`, `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:23-24`

### Q2.24 Copy to clipboard with a 'Copy failed' toast is repeated five times

`dedupe | low | S | L2 | conf high | tests partial | risk low`

**Problem.** The same try, copyText, success toast, catch and errorText block five times.

**Proposal.** useCopy() returning copy(text, label) that toasts both outcomes.

**Verified.** Grepped 'Copy failed'; read the sites.

**Evidence.** `packages/frontend/src/pages/ImageView.tsx:255-265`, `packages/frontend/src/pages/ImageView.tsx:420-440`, `packages/frontend/src/features/images/components/viewer/GenPanel.tsx:54-61`, `packages/frontend/src/features/images/components/viewer/GenPanel.tsx:113-120`

### Q2.25 Picker carries about 90 lines of side-panel behaviour for one caller

`split | low | M | L2 | conf med | tests partial | risk med`

**Problem.** The shared dropdown (521 lines) holds the aside's placement, hover delay, pointer heading, unfolding and Tab order. The branch added it and only CheckpointList uses it, so every change to the app's one select goes through it.

**Proposal.** Move it to usePickerAside plus a PickerAside component beside Picker.tsx; props stay the same.

**Verified.** Read Picker in full; main has no aside in Picker; grepped callers.

**Evidence.** `packages/frontend/src/components/ui/Picker.tsx:193-243`, `packages/frontend/src/components/ui/Picker.tsx:449-512`, `packages/frontend/src/features/generate/components/CheckpointList.tsx:94-100`

### Q2.26 Recipe's enlarged image is its own dialog lightbox without the shared zoom

`dedupe | low | S | L1 | conf med | tests partial | risk low`

**Problem.** A hand built <dialog> with showModal enlarges the active image, while the conversation already has an image frame with zoom and pinch for a single image, so this one view cannot be zoomed.

**Proposal.** Open the shared viewer with one image and delete the dialog.

**Verified.** read the block; did not compare behaviour in a browser

**Evidence.** `packages/frontend/src/features/generate/components/ConversationRecipe.tsx:157-166`

### Q2.27 A sent picture that no longer exists is polled once a minute for as long as it is mounted

`perf | low | S | L1 | conf high | tests no | risk low`

**Problem.** A 404 resolves to null, which counts as no data, so refetchInterval keeps going every 5 s and then every 60 s forever for another device's missing picture. The comment shows this is meant for a late upload, but it has no end.

**Proposal.** Stop after a bound (for example when the turn is older than an hour, or after some dozens of looks) and rely on refetch on focus.

**Verified.** read the interval and the fetcher

**Evidence.** `packages/frontend/src/features/generate/components/ConversationAttachment.tsx:18-28`, `packages/frontend/src/features/generate/lib/pictures.ts:217-227`

### Q2.28 Defensive readers of stored JSON are redefined per module

`dedupe | low | S | L1 | conf high | tests yes | risk low`

**Problem.** str(x, max) is identical in trials.ts and brief.ts, beside further isRaw/text helpers in the other parsers of stored thread data.

**Proposal.** A lib/read.ts in features/generate with str, num and isRaw.

**Verified.** Read both files; grepped the definitions.

**Evidence.** `packages/frontend/src/features/generate/lib/trials.ts:315-316`, `packages/frontend/src/features/generate/lib/brief.ts:415`

**Leads left by this reviewer** (unproven unless a finding covers them)

- bug: api/llm.py WriteBody.current has max_length 4000 (EditBody.current 8000); check whether DescribeBox can send a longer form.prompt unsliced and get a 422 (not traced).
- bug: ConversationRecipe LoRA summary shows the full folder path for backslash model names.
- ux: LlmSection has an instruction paragraph under the reply limit field.
- bug: FeedbackPanel remix reads `skipped` after startRemix resolves; confirm the edit callback always runs before then (not traced).
- UX: the new optional-model settings parts carry helper captions (hint='Off: ...'), following FaceDetection which predates the branch.
- Bugs: ConversationSheet closes on backdrop click, so a drag that starts inside and ends outside closes it (ConversationThreads.tsx:145).

## B1. Bugs: assistant backend and privacy

*The core is careful: permission is checked again inside the provider slot, async writes go through one transaction lock, visibility conditions are NULL-safe, and memory, patterns, conversations and the experiment planner recheck what they send. Trials, outcomes and experiment references honour the private mark. The weak spot is readers added at different times: the library search, Describe and AI checks each skip a gate their neighbours apply (private mark, image sharing, taste sharing). Answers parsed without a schema are the other soft spot. All of services/llm was read except the opening lines of weights.py and creative.py and the end of results.py, along with the llm routers, schema changes, outline_model and likeness_model. The run engine, remix and job code were read only where they touch the private mark; the frontend only where it builds these requests. No real model or large library was used, so slow queries were judged by reading.*

### B1.1 The library search hands prompts of private images to a hosted model

`bug | high | S | L5 | conf high | tests no | risk low` **Checked**

**Problem.** find_images returns the prompt (up to 400 characters), Score and id of each match and never looks at private_images. State: an image made from a private turn on a local model, then an ordinary turn on a hosted one asking for something like 'one of my best images'. The private image's prompt, which holds what the private turn wrote, goes to the hosted provider, and the reply built on it is saved in a synced conversation. Trials, outcomes and experiment references do check the mark; this reader does not.

**Proposal.** Leave images marked private out of find_images and patterns. Reuse one SQL condition beside private_image, honouring its file-time rule, for every bulk reader. If a local model should still see them, at least apply it when hosted, and keep them out of what a synced turn shows.

**Verified.** Temp-database test: an image in private_images came back from library.find_images with its prompt. Callers traced on both the write and edit paths; neither filters.

**Evidence.** `packages/backend/src/moire/services/llm/library.py:123-157`, `packages/backend/src/moire/services/llm/library.py:160-207`, `packages/backend/src/moire/services/llm/tools.py:209-210`, `packages/backend/src/moire/services/llm/writer.py:2073`, `packages/backend/src/moire/services/llm/trial_store.py:269-283`, `packages/backend/src/moire/services/generate/batches.py:224-240`

### B1.2 Images are sent to a hosted provider with 'Sending images' off: Describe box and AI checks

`bug | high | M | L5 | conf high | tests no | risk med` **Checked**

**Problem.** pixels_hosted is off by default, and Conversation refuses with 'Sending images to this provider is off'. Two other paths never read it. (1) Describe (chat false) with a reference_id sends the thumbnail and the original prompt; remixing in Generate on a model that sees sets that reference by itself. (2) Every AI check sends the thumbnail. With 'Check new images' on it runs by itself on new outputs, including private batches: _finalize reads the private flag but queues the check anyway, so a private image goes to whichever provider is in use when the check runs.

**Proposal.** Give the thumbnail one gate: check memory.sharing-style permission where the image part is built (Describe falls back to the prompt text or says why), and in feedback.run before judge. Never auto-queue a private batch for a hosted provider. If turning checks on is meant to be its own consent, say so in Settings and still skip private ones.

**Verified.** Test with a hosted connection and default settings: sharing pixels was False, yet writer.write with reference_id sent an image part. The check path was traced by reading, not run. docs/dev/llm-memory-m2-report.md limits its promise to chat, and checks have their own opt-in switch, so the consent wording of part 2 may be a decision to confirm; the private batch part is not covered by it.

**Evidence.** `packages/backend/src/moire/services/llm/writer.py:974-978`, `packages/backend/src/moire/services/llm/writer.py:2930`, `packages/backend/src/moire/services/llm/writer.py:255-274`, `packages/backend/src/moire/services/llm/feedback.py:633-685`, `packages/backend/src/moire/services/llm/auto.py:102-122`, `packages/backend/src/moire/services/generate/jobs.py:477`, `packages/backend/src/moire/services/generate/jobs.py:565-571`, `packages/frontend/src/features/llm/components/DescribeBox.tsx:136-149`

### B1.3 The library search gives a hosted model the user's Scores and taste with taste sharing off

`bug | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** taste_hosted is off by default, and advice.turn withholds Scores from a hosted provider without it. find_images ignores the setting: each result has its Score, and `patterns` says what the 4 to 5 star images show more often than the rest, which is a taste profile. One 'something like my favourites' on a hosted model sends it.

**Proposal.** Pass whether taste may be shared into find_images; without it leave out score and patterns (the app can still show the stars to the user itself).

**Verified.** Read both readers and the tool's callers; the test above shows score in the result on a plain call. No doc records an exception for the search.

**Evidence.** `packages/backend/src/moire/services/llm/library.py:144-157`, `packages/backend/src/moire/services/llm/library.py:160-207`, `packages/backend/src/moire/services/llm/advice.py:936-948`, `packages/backend/src/moire/services/llm/auto.py:70-87`

### B1.4 A null prompt in a chat answer becomes the tag 'none', or an unasked-for prompt

`bug | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** The text after the tool loop is parsed with no schema. For {"reply": "...", "prompt": null}, a natural way to just answer, str(None) gives the prompt 'None'. _real_tags calls it an invented tag and asks the model for 'the whole prompt'. If that works, a plain question gets a prompt proposal nobody asked for; if it fails, the answer shows a struck-out tag 'none'. It also costs an extra model call.

**Proposal.** Normalise once, right after out is known: prompt = out['prompt'] if it is a string, else ''. Use it in the three places.

**Verified.** Ran writer._one with a scripted null prompt: got terms 1girl, smile from the forced second call; with that call failing, got the unknown term 'none'.

**Evidence.** `packages/backend/src/moire/services/llm/writer.py:336-356`, `packages/backend/src/moire/services/llm/writer.py:370`, `packages/backend/src/moire/services/llm/writer.py:475-523`

### B1.5 Images made by runs count as the user's habits in the taste profile

`bug | med | S | L3 | conf high | tests no | risk low` **Checked**

**Problem.** Calibration and experiment images repeat one prompt many times. strengths, usual and model_pages leave them out with not_run_image; vocab._build does not, for liked, library and the totals. A few dozen sweep images raise their tags in the library share, which lowers the lift of tags the user really likes, and scored run images enter the liked list directly. The writer is then told a skewed taste.

**Proposal.** Add not_run_image(im.c._id) to base, liked_n and all_n.

**Verified.** Temp-database test: 3 own images and 9 marked in run_images, all scored 5: liked was hat 9, cat 3, liked_images 12.

**Evidence.** `packages/backend/src/moire/services/llm/vocab.py:148-180`, `packages/backend/src/moire/services/llm/strengths.py:227-251`, `packages/backend/src/moire/services/generate/image_batch.py:31-43`

### B1.6 Parallel options fail when a model refuses a temperature

`bug | low | S | L3 | conf high | tests no | risk low`

**Problem.** Only the first call to be refused raises _NoTemperature and is retried. Calls already in flight find the model in _no_temperature, so they do not raise, and keep using the same model object with its temperature through every method. On first use with several options, one comes back and the rest fail; run_tools instead reports that the server takes no tools. The vision probe usually learns this first, but it makes no call when LangChain's profile already says whether the model sees images.

**Proposal.** Raise whenever the failed call itself carried a temperature, not only when the set lacks the model.

**Verified.** Four parallel calls against a fake model refusing temperature: chat_json gave 1 answer and 3 errors, run_tools gave took_tools True once and False three times. Not run against a real provider; LangChain already drops it for gpt-5 models.

**Evidence.** `packages/backend/src/moire/services/llm/client.py:448-452`, `packages/backend/src/moire/services/llm/client.py:896-899`, `packages/backend/src/moire/services/llm/client.py:1030-1041`

### B1.7 A trial can be kept for a conversation deleted meanwhile, and still counts

`bug | low | S | L3 | conf high | tests no | risk low`

**Problem.** record_trial and record_outcome check that history is on and the conversation is not deleted, then read snapshots, then insert in a later transaction. A delete (or turning history off) landing between leaves a row under a deleted key. No screen can delete it by conversation, and an outcome left so is still read by observed() in other conversations.

**Proposal.** Repeat the enabled and deleted checks on the write connection, just before the insert, in the same transaction.

**Verified.** Temp-database test deleting the conversation after the snapshot: record_trial returned stored True, one llm_trials row remained and _gone was True. record_outcome has the same shape, by reading. The window is short.

**Evidence.** `packages/backend/src/moire/services/llm/trial_store.py:286-337`, `packages/backend/src/moire/services/llm/trial_store.py:489-580`, `packages/backend/src/moire/services/llm/trial_store.py:661-695`, `packages/backend/src/moire/services/llm/conversations.py:240-263`

### B1.8 Advice counts an image once per request that returned it

`bug | low | S | L2 | conf med | tests no | risk low`

**Problem.** _ran counts joined output rows, not images. A retried request returns the same image again (image_batch says so), so the number of images made here with a checkpoint is too high. Test and run batches are counted too.

**Proposal.** Count distinct image ids and add NOT_TEST and NOT_RUN.

**Verified.** Read the query and the retry note in image_batch; not run.

**Evidence.** `packages/backend/src/moire/services/llm/advice.py:231-260`, `packages/backend/src/moire/services/generate/image_batch.py:46-60`

### B1.9 With memory paused, an attached library image is said to be gone

`bug | low | S | L2 | conf high | tests partial | risk low` **Checked** Same as Q1.1.

**Problem.** attach checks the raw pixel setting, then attachable, which returns nothing while memory is paused. A message with two library images fails with 'An attached image is no longer here. Remove it, or add it again.' Adding it again does not help. The user's own pasted pictures still go while paused.

**Proposal.** Decide whether Pause stops attached images; use that one rule for both kinds and word the refusal accordingly.

**Verified.** Traced both functions; not run.

**Evidence.** `packages/backend/src/moire/services/llm/pictures.py:176-190`, `packages/backend/src/moire/services/llm/memory.py:204-214`, `packages/backend/src/moire/services/llm/memory.py:601-613`

**Leads left by this reviewer** (unproven unless a finding covers them)

- Private mark: three readers check it one image at a time; there is no shared SQL condition for bulk readers, which is why library search missed it.
- Image parts are built in writer, pictures, feedback, experiment and matching; only some check sharing. One builder with the gate would close the class.
- auto.put_settings and connection updates read the settings row and write it in separate transactions, so two quick changes can lose one (not proven); memory.put_settings does it in one.
- client.hosted() is by provider name, so an OpenAI-compatible address on the internet counts as the user's own server and gets the sharing-on defaults; worth a decision.
- Fields such as negative_add or conflicts are iterated without a list check in places; a number there would raise TypeError rather than a readable model error (not run).

## B2. Bugs: generation backend, runs, models

*The run engine is sound in what I read: every state change is a conditional write on the revision, a step is counted in the transaction that inserts its batch, and the permit, time and workflow are checked again when it is sent. I found no double send, overspend or stuck run by reading engine, store, sending, permit, sweeps and experiments in full, and its sending and restart paths have their own tests. Prompt editing held up under 60,000 random prompts: the failures were all a bare name:weight written first inside a group. The weak spot is anything keyed by image id outside the images table (private mark, run mark, batch outputs): it is written late and doesn't follow an image to a new id. Model naming still has more than one rule. Not covered or only skimmed: the experiment planner in services/llm, generator_setup and discovery, estimate, resource covers and the model page's numbers, outfit rules, the frontend twin of prompt_edit, real concurrency (two processes, a slow ComfyUI) and query plans on a large library.*

### B2.1 A private batch's image has no private mark when its request ends cancelled or lost

`bug | high | M | L5 | conf high | tests no | risk med` **Checked**

**Problem.** generation_outputs and private_images are written only by _finalize, after ComfyUI's history was read. An image can reach the output library without that: (1) ComfyUI saved it and restarted before Moire's next poll (its history is in memory), so the request becomes lost; (2) the user cancels while ComfyUI can't be reached: the row turns cancelled, the queue delete fails, nothing tries again, and ComfyUI still makes the image; (3) the user cancels in the moment before the poll has seen a queued request start: it is deleted from the queue (no effect) but not interrupted. The scan then indexes the image as an ordinary one and private_image() answers False. It is accepted as a run's starting image, and the same check guards reference images and trials, so a private turn's image and its prompt can go to a hosted model. The run mark (run_images) shares the lost case.

**Proposal.** Put the mark in the image itself: send {private: true} in the moire pnginfo chunk that family_pnginfo already uses, for the built-in workflow too, and have the scan write private_images from it. That also survives a moved file. Separately, keep a cancelled request that ComfyUI hasn't confirmed (as halt does for a run's step) instead of closing it at once.

**Verified.** Ran throwaway tests on the fake ComfyUI and a temp database. Control (normal finish): private True. History cleared after saving, cancel while down, and cancel while running but still queued in the database: private False each time. POST /generate/runs from the lost image answered 200.

**Evidence.** `packages/backend/src/moire/services/generate/jobs.py:416-422`, `packages/backend/src/moire/services/generate/jobs.py:477-524`, `packages/backend/src/moire/services/generate/jobs.py:1363-1384`, `packages/backend/src/moire/services/generate/batches.py:224-243`, `packages/backend/src/moire/services/generate/runs/engine.py:714-719`

### B2.2 Adding a library inside the output library drops the private mark and the batch link of its images

`bug | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** adopt_nested_copies moves an image to a new id (inner library id and path) and carries tags, rating, score, quarantine and cover pins. generation_outputs, private_images and run_images still name the old id. After a user adds a library for a subfolder of ComfyUI's output folder, a private image there is no longer private, More seeds answers that Moire didn't queue it, its batch shows the image as gone, and a run's off-setting images count as the user's habits.

**Proposal.** In the same transaction as repoint_pins_sync, repoint generation_outputs.image_id and move the private_images and run_images rows (inner id wins on conflict), then group_outputs the inner ids. Add one helper listing every table keyed by image id without a foreign key.

**Verified.** Ran adopt_nested_copies on a private output in a temp database: private True before, 1 copy dropped, private False for the inner id. The batch and run-mark effects follow from the same lookups by image_id.

**Evidence.** `packages/backend/src/moire/services/library/nesting.py:247-318`, `packages/backend/src/moire/services/generate/batches.py:224-243`, `packages/backend/src/moire/services/generate/image_batch.py:39-55`

### B2.3 Character LoRA picks from the released version are not migrated

`bug | med | S | L4 | conf high | tests partial | risk low` **Checked** Same as R.1.

**Problem.** move_old_loras returns early unless recipe_edits has lora, strength and other_loras. other_loras existed only on two commits of this branch; main and the v0.1.0 tag have lora and strength alone. Upgrading such a database moves nothing, and run_pending still records loras_by_base as done. Every character LoRA the user picked, its strength, and every 'no LoRA' choice silently goes back to the computed pick, which can load a LoRA the user turned off.

**Proposal.** Require only lora and strength, and select other_loras (or NULL) depending on whether the column is there. Add the v0.1.0 shape to test_old_picks_move_to_their_base_models. If the migration isn't wanted at all, delete it instead of keeping one that covers only branch databases.

**Verified.** Checked the v0.1.0 schema and git log -S other_loras; ran move_old_loras on a table with only lora and strength: loras stayed NULL for a pick and for a 'none'. The existing test adds all three columns.

**Evidence.** `packages/backend/src/moire/services/generate/recipes.py:230-247`, `packages/backend/src/moire/services/tags/migrations.py:52-69`

### B2.4 LoRAs written in the prompt are left out of recipe comparisons

`bug | med | S | L3 | conf high | tests no | risk low` **Checked**

**Problem.** terms() skips <lora:...> pieces and says they are compared as LoRAs, but from_batch builds its lora list only from the characters and the Style layer. For a workflow that reads LoRAs from the prompt, two batches whose only difference is <lora:x:0.8> against <lora:x:0.3> diff as identical, so a trial records no change and its verdict teaches nothing or the wrong thing. Against a baseline read from file metadata, whose loras do include prompt ones, the diff says the LoRA was removed when it is still in the prompt.

**Proposal.** In from_batch, when the workflow applies prompt LoRAs (slots.lora_text), add gen_metadata.prompt_loras(positive_text) after the picked ones; list it as missing when that can't be told.

**Verified.** Called from_batch and diff on the two prompts with lora_text set: lora [] on both sides and an empty diff. The metadata case is read from from_metadata and gen_metadata.extract.

**Evidence.** `packages/backend/src/moire/services/generate/recipe_diff.py:64-81`, `packages/backend/src/moire/services/generate/recipe_diff.py:190-195`, `packages/backend/src/moire/services/generate/recipe_diff.py:229`, `packages/backend/src/moire/services/llm/trial_store.py:104-127`

### B2.5 The usual negative is matched on a checkpoint name cut at its last dot

`bug | low | S | L3 | conf high | tests no | risk low` Same as Q1.9.

**Problem.** usual.stem uses PurePath.stem, which cuts any last dot, not only a model extension. A1111 metadata names a checkpoint without extension, so mix_v1.5 is read as mix_v1. The images of mix_v1.5 give no usual negative for mix_v1.5.safetensors, and their negative is offered for mix_v1.safetensors, another checkpoint.

**Proposal.** Drop usual.stem and use model_names.ckpt_key, the shared rule.

**Verified.** Seeded 4 images with model mix_v1.5 in a temp database: usual('mix_v1.5.safetensors') found nothing, usual('mix_v1.safetensors') returned their negative.

**Evidence.** `packages/backend/src/moire/services/generate/usual.py:32-35`, `packages/backend/src/moire/services/generate/usual.py:114-143`

### B2.6 Deleting a preset leaves model defaults pointing at it, which hides the base model's own default

`bug | low | S | L3 | conf high | tests no | risk low`

**Problem.** Neither the preset route nor _own_preset clears model_profiles.prefix / negative on other rows. A checkpoint whose prefix preset was deleted keeps the dead id. The frontend's defaultsOf lays the checkpoint's defaults over the base model's, so the dead id wins and resolves to nothing: Generate starts that checkpoint with no prefix although its base model has one, and nothing on screen says why.

**Proposal.** Set prefix / negative to NULL on every model_profiles row holding the id, in the transaction that deletes the preset (both paths), then drop rows left empty.

**Verified.** Set a preset as a checkpoint's prefix, deleted it through the API, and read /comfyui/profiles: the id was still there. Read defaultsOf and presetRef in frontend features/generate/lib/baseModels.ts.

**Evidence.** `packages/backend/src/moire/services/generate/preset_store.py:85-89`, `packages/backend/src/moire/services/generate/model_profiles.py:155-164`, `packages/backend/src/moire/services/generate/model_profiles.py:334-338`

### B2.7 A character's uninstalled LoRA hides an installed one for the same base model

`bug | low | S | L2 | conf med | tests no | risk low`

**Problem.** lora_rows always keeps the first candidate, installed or not, then skips any later candidate whose base models overlap with one already kept. When the most used LoRA was removed from ComfyUI and another of the character's LoRAs for the same base model is installed, only the missing one gets a row, so Generate sends no LoRA until the user picks the other by hand.

**Proposal.** Try installed candidates first and add the uninstalled best only for base models none of them covers (or when nothing is known to be installed). Ask first: showing the missing best may be wanted, in which case offer the installed one beside it.

**Verified.** Called lora_rows with two Illustrious candidates, only the second installed: one row, the uninstalled LoRA. The docstring says the library's best is kept, so part of this may be intended.

**Evidence.** `packages/backend/src/moire/services/generate/recipes.py:194-206`

**Leads left by this reviewer** (unproven unless a finding covers them)

- Runs API: StartIn.private is checked but body.private is not; a Start with body.private true and private false is accepted (ran it). Check that the browser always sets both.
- usual.usual reads composer states of private batches too, so text from a private turn can be offered as the usual negative elsewhere in Generate.
- model_files is keyed by file name and never read again, so a replaced file or another ComfyUI with the same name keeps the old base model.
- model_names has two extension lists: model_stem doesn't strip .gguf or .sft, ckpt_key does.

## B3. Bugs: frontend

*The new frontend code is careful: triage, the feed cache, the image stepper, runs, calibration and image comparison were traced and no bug was found in them. The weak spots are the form's draft and the shown conversation being saved apart across tabs, a retried turn whose replaced notes are pruned after the new ones were folded in, and the message box, which Edit overwrites. Smaller wrong results: outcomes of negative fixes, the model list after a connection changes, and a More seeds batch stuck on its original. Five of the nine findings were run in throwaway tests (since deleted); the other four come from reading the whole path. The second pass read the files the first one left out and refuted one lead: two tabs adding a brief note at the same moment both keep both notes once synced with the server. Not covered: docs/dev/llm-audit.md was only searched for overlaps, and nothing was checked in a browser.*

### B3.1 Two tabs: a reload puts one conversation's recipe in another's place

`bug | high | M | L4 | conf high | tests no | risk med` **Checked**

**Problem.** The form's draft (moire.generate.draft) and the shown conversation (conversationShown) are two browser-wide keys written at different times. Tab A shows conversation X, tab B shows Y and changes its recipe (draft = Y's). Tab A is hidden or closed: leave() saves and writes shown = X, but not the draft. The next load opens X with the form loadDraft() gives, which is Y's, and whole() treats the form as X's draft. X's saved recipe is replaced by Y's, stored and sent to the server, with no word to the user.

**Proposal.** Keep the key of the conversation the draft belongs to beside the draft, written in the same call. On load, use the draft for the shown thread only when the keys match; otherwise start the form from that thread's own stored draft. Add the two-tab case to threadSession.test.ts.

**Verified.** Ran a throwaway vitest with two ThreadSessions on one store: after tab A reloads, both conversations hold tab B's prompt and the server copy of X no longer has its own. Test deleted.

**Evidence.** `packages/frontend/src/features/generate/lib/generateDraft.ts:154-203`, `packages/frontend/src/features/generate/lib/threadStore.ts:315-319`, `packages/frontend/src/features/generate/lib/threadSession.ts:241-243`, `packages/frontend/src/features/generate/lib/threadSession.ts:421-428`, `packages/frontend/src/pages/GeneratePage.tsx:95`, `packages/frontend/src/pages/GeneratePage.tsx:170`

### B3.2 Retry drops the brief notes the message gave

`bug | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** A message adds Keep, Change, Avoid or Concerns notes to the brief, then the user presses Retry on it. The new answer usually brings the same notes. foldUpdate runs on a brief that still holds the replaced turn's entries, so it skips them as known; ThreadSession.update then prunes everything that turn added. The notes are gone though the message is still there, so later turns no longer get them. The mood line survives, the lists don't. The same happens to the brief kept for undo.

**Proposal.** In useConversationAsk, when replaces is set, take the replaced turn's entries out of brief and undo first (export withoutTurns, or prunedBriefs over the turns without it), then fold the new ones. Do the same for the brief that is sent with a retry, which still carries the notes of the turn being asked again.

**Verified.** Ran the same sequence through ThreadSession in a throwaway vitest: keep and avoid went from one entry each to none, feel stayed. brief.test.ts only prunes and folds apart from each other. Test deleted.

**Evidence.** `packages/frontend/src/features/generate/hooks/useConversationAsk.ts:224-234`, `packages/frontend/src/features/generate/lib/brief.ts:252-265`, `packages/frontend/src/features/generate/lib/brief.ts:399-411`, `packages/frontend/src/features/generate/lib/threadSession.ts:289`

### B3.3 Model picker offers the old server's models after a connection is changed

`bug | med | S | L3 | conf high | tests no | risk low` **Checked**

**Problem.** useProfileModels caches the model list for five minutes under the connection's id only. Open the picker in Generate, then change that connection's provider, address or key in Settings and Save and test: useConnectLlm refreshes the connection, the settings and the status, not this list. Back in Generate the picker still lists the previous server's models, and picking one sets a model the new server doesn't have, so every request fails.

**Proposal.** Invalidate ['llm','models','profile'] in useConnectLlm once the connection is saved.

**Verified.** Read every use of the key: nothing invalidates or removes it, and queries persist across the two pages in one client.

**Evidence.** `packages/frontend/src/features/llm/lib/llmApi.ts:172-188`, `packages/frontend/src/features/llm/lib/llmApi.ts:191-199`, `packages/frontend/src/features/llm/components/ModelSwitch.tsx:34-49`

### B3.4 A fix that takes a tag out of the negative is judged the wrong way round

`bug | med | S | L3 | conf high | tests partial | risk low` **Checked**

**Problem.** fixOutcome treats every negative fix as wanting the tag gone. The model may also suggest op remove or weight_down with where negative (allowed by the schema, and applied by correction()), which is meant to let the tag appear. A remix that removes 'hat' from the negative and gets a hat shows 'Didn't take'; one without a hat shows 'Took'.

**Proposal.** wantThere = (where is positive) === (op is add or weight_up). Add the two negative cases to corrections.test.ts.

**Verified.** Traced schema, applyFixes, the remix's fixes and fixOutcome. The test pins only add in the negative, which the fix keeps.

**Evidence.** `packages/frontend/src/features/llm/lib/corrections.ts:49-63`, `packages/frontend/src/features/llm/components/OutputInsights.tsx:122-142`, `packages/backend/src/moire/services/llm/feedback.py:109-124`

### B3.5 Edit on a sent or interrupted message throws away what is in the message box

`bug | med | S | L3 | conf high | tests no | risk low` **Checked**

**Problem.** Type a new message, then press the pencil on the last sent message, or Edit on an interrupted one. Both put the old message in the box in place of the typed text, and its images (or none) in place of the staged ones. Nothing asks first or keeps a copy, and there is no undo; the box is saved, so a reload doesn't bring it back. Retry on the interrupted message does keep the typed text.

**Proposal.** Keep what was typed: when the box or its images aren't empty, put the old message before it, or offer the replaced draft back (an Undo in the toast). Use one helper for both buttons. The insight fix buttons (Conversation.tsx:740) set the box the same way and should use it too.

**Verified.** Ran both buttons in a throwaway component test with 'my long new text' in the box: it became the old message each time and the typed text was nowhere on the page. The existing tests only cover an empty box. Images were traced by reading. Test deleted.

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:650-667`, `packages/frontend/src/features/generate/components/Conversation.tsx:803-804`, `packages/frontend/src/features/generate/components/Conversation.tsx:958-966`, `packages/frontend/src/features/generate/components/conversationTurns.ts:104-117`

### B3.6 A conversation can be named after the app's own prompt

`bug | low | S | L3 | conf high | tests no | risk low`

**Problem.** In a new conversation, queue without writing a message and rate the images. The automatic review turn is the first to be answered, and the name is made from its message, which is an instruction to the model. The list then shows 'The user just judged the new' or 'The user just judged 2 of', and it stays, since later turns only rename an unnamed thread.

**Proposal.** Leave the name as it is on an auto turn: name only when !auto, so the user's first message names it.

**Verified.** Traced the auto path (edit proposals have an empty title) and ran threadName on verdictMessage in a throwaway vitest, which gave exactly those two names.

**Evidence.** `packages/frontend/src/features/generate/hooks/useConversationAsk.ts:237`, `packages/frontend/src/features/generate/components/conversationState.ts:209-212`, `packages/frontend/src/features/generate/lib/brief.ts:174-177`

### B3.7 Edits made on a Models page while Save runs are lost

`bug | low | S | L2 | conf high | tests no | risk low`

**Problem.** Only Save and Cancel are disabled while saving; the pickers and the prefix and negative fields still take changes. onSave then calls set(null) (or set(left) for a LoRA), which clears the whole draft, with whatever was typed after the click. The page shows the older saved value and no warning.

**Proposal.** Disable the fields too while saving (a fieldset disabled around them), or keep in the draft what differs from the patch that was sent.

**Verified.** Read the three save handlers, useDraft and profileDrafts.ts: no field gets saving, and set(null) deletes the entry as it is then.

**Evidence.** `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:67-71`, `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:131-147`, `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:207-217`

### B3.8 Applying a second fix offers the first one again

`bug | low | S | L2 | conf high | tests no | risk low`

**Problem.** Under Improve prompt, 'Applied' is shown while the field equals the text that fix produced. Apply a stronger-weight fix, then any other fix on the same field: the text differs, so the first row turns back to an Apply button that raises the weight once more (1.1 to 1.2). An added tag instead turns to 'No matching edit in this draft'.

**Proposal.** Remember that a fix was applied by its result in the prompt (the term it left), not by the whole field's text; or keep the row as Applied until that term changes.

**Verified.** Read Corrections and correction(): accepted[i] is compared with the whole field.

**Evidence.** `packages/frontend/src/features/llm/components/OutputInsights.tsx:96-117`

### B3.9 A More seeds batch stays on the original while another of its images is active

`bug | low | S | L2 | conf high | tests partial | risk low`

**Problem.** In a More seeds batch click the original (#2), then step to a new seed with Next image in the recipe panel. The panel says Active image #3, but the batch still shows #2 large, with #2 pressed in its strip and its verdict and Use image buttons acting on #2. onOriginal is only cleared by a click in that batch's own strip.

**Proposal.** Show the original only while it is the active image: onOriginal && active === original. Extend the More seeds test with the panel's Next image.

**Verified.** Ran it in a throwaway component test: after Next image the panel read #3, the strip had #2 pressed and the large image was Output #2. Test deleted.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationBatch.tsx:40-43`, `packages/frontend/src/features/generate/components/ConversationBatch.tsx:76-77`, `packages/frontend/src/features/generate/components/Conversation.tsx:841`

**Leads left by this reviewer** (unproven unless a finding covers them)

- Any browser-wide storage key that only makes sense with another one (draft and shown thread, private draft mark) should be written and read together.
- The LLM query keys have no shared prefix rule: a changed connection has to invalidate each list by hand.
- Several actions write the message box directly (Edit message, interrupted Edit, insight fixes): one helper that respects a draft would cover them.

## R. Regressions against main

*Main's flows hold up well: the schema upgrade from a main database adds every column and table, Manual in Generate keeps its layers, queue, presets, workflow setup and undo, and with no LLM set up the assistant box shows nothing. LangChain is an optional extra with lazy imports, so a plain install is not heavier. The weak spot is LoRAs: picks made on main are lost on upgrade, and a base model guessed from use now decides what is sent. Page weight for people without an LLM has grown a lot. All production diffs under packages/backend/src and packages/frontend/src were read against main. Not covered: no browser run, no full test suite, wheel contents and Docker image size not measured, changed end-to-end specs only skimmed by their removed lines, CONTEXT.md only read in part.*

### R.1 Character LoRA picks made on main are dropped on upgrade, and the migration is marked done

`regression | high | S | L5 | conf high | tests no | risk low` **Checked**

**Problem.** move_old_loras returns unless recipe_edits has all of lora, strength and other_loras. main's table (released as v0.1.0) has only lora and strength: other_loras existed only between two commits on this branch. So on every database coming from main the move does nothing, loras stays NULL, and loras_by_base is recorded as done, so it never runs again. State: a main database where a character has their own LoRA file at 0.6 and another is set to no LoRA. Result after upgrade: both are back on the library's computed LoRA and strength, so a LoRA the user turned off is sent with their batches again. A row with only a strength set (lora NULL) would also be left out by the WHERE clause, even once the guard is fixed.

**Proposal.** Require only lora and strength, read other_loras when the column is there, and carry over a strength-only edit. Give the migration a new name so databases that already recorded loras_by_base run it once more (it only touches rows whose loras is NULL). Change the test to build main's exact table, and keep the other_loras case as a second one.

**Verified.** Built a temp database from main's schema.py with two recipe_edits rows (own LoRA at 0.6, and no LoRA), ran this branch's ensure_schema and run_pending on it: loras was NULL for both and loras_by_base was recorded. git show main:schema.py has no other_loras; git log -S finds it only in 536227c9 (added) and 4d2d1c8d (removed). The existing test adds other_loras to its table, which is why it passes.

**Evidence.** `packages/backend/src/moire/services/generate/recipes.py:230-247`, `packages/backend/src/moire/services/tags/migrations.py:52-69`, `packages/backend/tests/test_recipes.py:445-470`

### R.2 A LoRA only ever used on NoobAI is no longer sent with an Illustrious checkpoint

`regression | med | S | L4 | conf high | tests partial | risk low`

**Problem.** When neither a LoRA's name nor its header says what it is for, by_use takes the base model of the checkpoints it was used with (3 images, 80 percent on one base). That is evidence the LoRA works there, not that it fails elsewhere, yet it is then used as a limit. State: a character LoRA with a plain name, three images made on a NoobAI checkpoint, then the user picks an Illustrious checkpoint. NoobAI is built on Illustrious, so ['NoobAI'] does not fit Illustrious: sentLora returns null and the batch goes out without the character's LoRA. Style LoRAs are switched off the same way by fitLoras. On main both were sent. The card says 'For NoobAI, not used', but it offers no switch there; the way back is a pick in the Edit dialog or a base model set for the LoRA. It hits someone trying a second checkpoint for the first time, which is when there is no other use to go by.

**Proposal.** Let a base model learned only from use stand for its whole family: return base_models.root(base) from by_use's result, so it still separates SDXL from Anima or Flux but not NoobAI from Illustrious. Keep the finer answer for a name, a header or the user's word.

**Verified.** Ran model_profiles.lora_bases on a temp database: a LoRA named fern_v2 with three images on a NoobAI-named checkpoint gives ['NoobAI']. Traced the rest by reading: recipes.lora_rows puts it on the row, loraFor finds no row for Illustrious or SDXL and returns a misfit, sentLora returns null, GeneratePage sends that. Not run in the browser.

**Evidence.** `packages/backend/src/moire/services/generate/model_profiles.py:225-296`, `packages/frontend/src/features/generate/lib/baseModels.ts:96-166`, `packages/frontend/src/pages/GeneratePage.tsx:261`, `CONTEXT.md:296-304`

### R.3 Opening Generate or an image loads two to three times the code, also with no LLM set up

`perf | med | M | L3 | conf high | tests no | risk med`

**Problem.** GeneratePage imports Conversation, the assistant and the calibration panel directly, and ImageView imports FeedbackPanel directly. A user without an LLM pays for all of it. Beyond the shared start-up code, Generate goes from 25 files, 196 kB (73 kB gzip) on main to 40 files, 603 kB (216 kB gzip); the image view from 145 kB (55 gzip) to 282 kB (107 gzip). Conversation is also mounted while hidden in Manual, so its status, settings and memory queries and its saved-thread session start on every visit to Generate. The cost shows most on a phone over the LAN.

**Proposal.** Load Conversation, the calibration panel and FeedbackPanel with lazy(), like the pages in RootRoutes, on the first time each is shown. Conversation has to stay mounted once it has been open (an answer may still arrive), so mount it on first use, or when a saved thread has something pending.

**Verified.** Built both main and this branch with vite into the scratch folder and summed each page's static import closure minus the index closure. The queries were read in the code, not timed.

**Evidence.** `packages/frontend/src/pages/GeneratePage.tsx:1-80`, `packages/frontend/src/pages/GeneratePage.tsx:604-627`, `packages/frontend/src/pages/ImageView.tsx:44`, `packages/frontend/src/features/generate/components/Conversation.tsx:100-160`

### R.4 README still says nothing gets uploaded, though a hosted LLM receives images and prompts

`drift | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** The opening claim is 'Everything runs on your machine ... and nothing gets uploaded'. The branch adds an LLM connection with OpenAI and Anthropic among its providers, used for image feedback and prompt writing. With one of those connected, images and prompts leave the machine. The new README paragraph on the llm extra doesn't say so either. It is off by default and Settings asks before sharing, so this is the text only, but it is the privacy promise people choose the app for.

**Proposal.** Say 'nothing gets uploaded unless you connect a hosted LLM', and in the llm paragraph say what is sent to a hosted provider and that a local server (Ollama or OpenAI-compatible) keeps it at home. Regenerate packages/backend/README.md with it.

**Verified.** Read the README on this branch and the provider table in client.py.

**Evidence.** `README.md:9`, `README.md:97`, `packages/backend/src/moire/services/llm/client.py:99-135`

### R.5 The workflow signature list ranks every image on each request

`perf | low | S | L2 | conf high | tests partial | risk low`

**Problem.** On main the list came from the tag index cache plus a thumbnail URL lookup. Now covers.best runs a window function over all images with a workflow on every request, outside the cache. At 40,000 images and 60 workflows a warm request takes about 0.23 s against 0.02 s for main's way. Discover, tag and character pages ask for it (kept 60 s in the browser), and most only need the names.

**Proposal.** Keep the best image ids in tag_index.cached too, under a key holding the sensitivity level, and leave only the URL lookup per request. Check that a new score or a quarantine invalidates it.

**Verified.** Timed list_signatures and main's equivalent (cached rows plus thumb_version.urls) on a temp database with 40,000 synthetic images, three warm runs each within 0.01 s.

**Evidence.** `packages/backend/src/moire/services/metadata/workflow_signatures.py:28-50`, `packages/backend/src/moire/services/images/covers.py:28-66`, `packages/frontend/src/pages/DiscoverPage.tsx:121`, `packages/frontend/src/features/tags/hooks/useTagWorkflows.ts:12-13`

### R.6 The LLM_* settings are in no .env example, and Docker Compose drops them

`drift | low | S | L2 | conf high | tests no | risk low`

**Problem.** Settings gained LLM_PROVIDER, LLM_BASE_URL, LLM_MODEL, LLM_API_KEY and LLM_CA_BUNDLE. Neither .env.example lists them, and docker-compose.yml passes only named variables, so an LLM_BASE_URL in the Compose .env has no effect. Settings > LLM works in both cases.

**Proposal.** Add them, commented out, to packages/backend/.env.example with a note that Settings > LLM wins. Either pass them through in docker-compose.yml or say in .env.example that Docker sets the connection in Settings.

**Verified.** Read config.py, both .env examples and docker-compose.yml; grep finds LLM_BASE_URL only in bench and docs/dev.

**Evidence.** `packages/backend/src/moire/core/config.py:55-59`, `packages/backend/.env.example:1-28`, `.env.example:1-17`, `docker-compose.yml:17-30`

**Leads left by this reviewer** (unproven unless a finding covers them)

- Migration tests that add columns by hand to the new table can miss the released schema: keep a copy of the v0.1.0 schema as a fixture and upgrade from it.
- startup.py wraps the new LLM steps in try/except but not get_run_engine().recover(); an error there would stop the app from starting.
- jobs._finalize now downloads a remote ComfyUI's outputs before marking the request done: deliberate, but a slow link keeps a finished image shown as running.
- CHANGELOG's Unreleased section is empty for the whole branch; the release skill writes it, but the moved Rules page and LoRA changes should be in it.

## U. UI and UX

*Used on the e2e sandbox with the fake ComfyUI and the fake LLM, at 1440 or 1400, 820 and 390 px. The main flows hold up: writing, applying, comparing, experiments, calibration, the Models pages and character LoRAs were all usable end to end, icon buttons have names, no native tooltips turned up, and the phone layouts are good. The weak spots are the tablet width (Settings, Conversation, the calibration card), what happens to focus and announcements after an action, and states that are hidden or explained wrongly (private turns, the disabled Queue, ComfyUI away). Not covered: onboarding's ComfyUI and AI tagging steps (only the folder step was seen, so the branch's additions there are unreviewed), quarantined images as model covers, checkpoint advice, memory suggestions and patterns, automatic image checks, the likeness and outline models, a filled brief with branches, conversations synced between devices, the manual describe box's error state, hosted providers and their consent dialog, notifications settings, the workflow rules page and workflows from images. At 820 and 390 px LoRA, embedding and workflow model pages, experiments at 820 and the character page were not looked at. Fixture images are flat colours, so image-heavy Models tiles were judged on few real pictures. No screen reader, real touch device or light theme was used.*

### U.1 Queue is off while a suggestion waits, and gives the wrong reason

`bug | med | S | L5 | conf high | tests no | risk low` **Checked**

**Problem.** With a suggestion open, Queue is disabled by `waiting`, but the tooltip only knows `queue.blocked ?? queue.warn`. With no negative prompt set it reads 'No negative prompt set', so the user sets a negative prompt and Queue stays off. With a negative set there is no reason at all. The amber dot stays on the disabled button as well.

**Proposal.** Put the real reason first: `waiting ? "Apply or dismiss the suggestion first" : queue.blocked ?? queue.warn`, and hide the dot while waiting.

**Verified.** Opened a suggestion, hovered the disabled Queue button and read the tooltip.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationComposer.tsx:142-145`, `shots/conv-queue-blocked-tip.png`, `shots/conv-second.png`

### U.2 Settings on a tablet: the LLM page's controls run off the screen

`ux | med | M | L4 | conf high | tests no | risk low` **Checked**

**Problem.** At 820 px with the sidebar open, the app sidebar, the settings nav and the label/control split leave each field about 40 px wide. The provider and model pickers show no text, the address shows two letters, and Every image (Check new images), both Hosted sharing switches and the connection menu are past the right edge (right edges at 895, 916 and 854 px) with nothing to scroll. The hosted sharing switches, a privacy choice, can't be seen or tapped. ComfyUI's page spills too. At 1024 px the connection name is cut to one letter.

**Proposal.** Choose the layout by the width of the settings column, not the window: a container query on Section and on the two-column field grid, and the phone's top tabs in place of the side nav until the column has room.

**Verified.** Opened at 820x1100 and 1024x900, and measured the controls whose right edge is past the window.

**Evidence.** `packages/frontend/src/components/ui/Card.tsx:52-57`, `packages/frontend/src/pages/SettingsPage.tsx:56`, `packages/frontend/src/features/llm/components/LlmSection.tsx:283`, `packages/frontend/src/features/llm/components/LlmSection.tsx:349`, `packages/frontend/src/features/llm/components/LlmSection.tsx:437-471`, `shots/set-llm-820-full.png`, `shots/set-llm-820.png`, `shots/set-comfy-820.png`, `shots/set-llm-1024.png`

### U.3 A calibration card's heading covers the page header when Generate is one column

`bug | med | S | L4 | conf high | tests no | risk low` **Checked**

**Problem.** RunCard's header is sticky at top-0 with z-10. In two columns it sticks inside the Output column. Below lg the page itself scrolls, so it sticks to the top of the window at the page header's own z-10 and, coming later, paints over it: at 820 px 'Calibration, <checkpoint>' and Stop sit on top of the Generate title and the Manual / Conversation switch.

**Proposal.** Make the card's header sticky only where the column scrolls (lg:sticky), or offset it by the header's height.

**Verified.** Started a calibration in the sandbox and looked at 820 px with the page scrolled to the card.

**Evidence.** `packages/frontend/src/features/generate/components/RunCard.tsx:130`, `packages/frontend/src/app/components/PageHeader.tsx:63-66`, `packages/frontend/src/pages/GeneratePage.tsx:668-672`, `shots/calib-820.png`

### U.4 A private turn looks almost the same as a normal one

`ux | med | S | L4 | conf high | tests partial | risk low` **Checked**

**Problem.** Once Use private turn is picked, the only sign before sending is that a 16 px brain icon goes from grey to pale purple. No words, no change to the message box or Send. Someone relying on it to keep a message out of memory can't tell whether it is on, and someone who left it on finds out later, for example when Experiment refuses with 'Not from a private turn or recipe'.

**Proposal.** While on, say it in the box: the placeholder 'Private message' and a plain 'Private' with an x beside the icon that turns it off. The same words on the phone.

**Verified.** Switched it on and compared the same crop of the message box before and after.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationComposer.tsx:114-125`, `shots/private-off-on.png`, `shots/conv-private.png`

### U.5 Parts are called Missing in amber for prompts that don't need them

`ux | med | S | L4 | conf high | tests partial | risk low`

**Problem.** Any first tag turns on the full checklist. A scene with nobody in it ('street at night, fog, lanterns') shows Subject, Hair, Eyes & gaze, Expression, Attire, Pose & action and Framing as Missing, each with an amber line: seven warnings on a prompt that is fine. It drowns the amber that matters beside it (no negative, no prefix) and breaks the rule that colour is for what needs the user.

**Proposal.** Expect the person parts only when the prompt or a character layer has a person, and show an empty part in muted grey. The label is older than the branch; Conversation's recipe panel now shows it all the time.

**Verified.** Typed the prompt in the sandbox and looked in Conversation and Manual.

**Evidence.** `packages/frontend/src/features/generate/lib/promptBoard.ts:14-26`, `packages/frontend/src/features/generate/components/PromptBoard.tsx:180-185`, `packages/frontend/src/features/generate/components/board/GroupBox.tsx:118`, `shots/exp-panel.png`, `shots/conv-applied-1440.png`, `shots/exp-manual-390.png`

### U.6 Conversation at tablet width: the chat is squeezed until its actions are cut off

`ux | med | M | L3 | conf high | tests no | risk med` **Checked**

**Problem.** The side-by-side layout starts at 768 px. At 820 px with the sidebar open the chat gets under 250 px, less than on a phone. 'Continue from this' and the comparison's 'By aspect' are clipped, the conversation's name reads 'Gar...', the message box needs four rows, and the page header takes three rows with one icon alone on the last.

**Proposal.** Use the phone's Chat / Recipe switch until the page column (not the window) is about 900 px wide.

**Verified.** Opened a conversation with outputs and a comparison at 820x1100.

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:103`, `packages/frontend/src/features/generate/components/Conversation.tsx:878-881`, `packages/frontend/src/features/generate/components/ConversationCompare.tsx:113-129`, `shots/conv-820.png`, `shots/conv-820b.png`

### U.7 Replies, errors by toast and finished checks aren't announced to a screen reader

`a11y | med | S | L3 | conf high | tests no | risk low`

**Problem.** The history has no live region: after a reply, a suggestion or an applied change the page's only status element was empty. 'Waiting for the reply' is an aria-label on a plain div, which isn't spoken. An AI Insights check ends the same way. Plain toasts (no title), which carry LLM Test results and most failures, have no role either; the titled ones do.

**Proposal.** One polite, visually hidden status in Conversation that says 'Waiting for the reply', then the reply's words and how many changes it suggests; the same in the Insights tab; role=status on plain toasts and role=alert on error ones.

**Verified.** Listed every aria-live, status, alert and log element while a reply was coming, after it, after a check and with an error toast on screen. No screen reader was run.

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:920-950`, `packages/frontend/src/features/generate/components/ConversationReply.tsx:60-71`, `packages/frontend/src/components/ui/Toasts.tsx:160-187`, `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:350-368`, `shots/conv-loading.png`, `shots/iv-ins-loading.png`, `shots/away-models-refresh.png`

### U.8 Keyboard focus is lost after Send, Apply, a verdict, Check image, and Edit or Cancel on a model page

`a11y | med | M | L3 | conf high | tests no | risk low`

**Problem.** Each of these removes or disables the focused control and nothing takes the focus, so it falls to the page body. After sending, the message box is disabled for the whole answer and isn't focused again when it comes, also not after a failed answer where the text is put back: a follow-up means clicking the box again. On a model page Edit and Cancel both drop it.

**Proposal.** Keep the message box enabled while an answer comes (Send is already off), or focus it again if it had the focus. Move focus to the first field on Edit, back to Edit on Cancel and Save, to the verdict's button once set, and to the result's heading after a check.

**Verified.** Read document.activeElement after each action: body every time.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationComposer.tsx:104`, `packages/frontend/src/features/generate/components/ConversationOutput.tsx:79-95`, `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:29-45`, `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:372-392`, `shots/conv-first-1440.png`, `shots/verdict-bad.png`

### U.9 The Models page doesn't say ComfyUI is unreachable, and Refresh answers with a raw message

`ux | med | S | L3 | conf high | tests no | risk low`

**Problem.** With ComfyUI away the page shows the last known list as if it were current, and the automatic refresh fails silently. Pressing Refresh shows a red toast 'All connection attempts failed', the HTTP library's words, which name neither ComfyUI nor what to do.

**Proposal.** Show the status line Generate already has (a red dot, 'Unreachable', Settings) in the header while the last read failed, and word the toast 'Couldn't reach ComfyUI'.

**Verified.** Pointed the sandbox at a closed port and opened Models, a checkpoint page and pressed Refresh.

**Evidence.** `packages/frontend/src/pages/ModelsPage.tsx:220-232`, `shots/away-models.png`, `shots/away-model.png`, `shots/away-models-refresh.png`

### U.10 The thumbnail outlined in a batch isn't always the active image

`ux | med | S | L3 | conf high | tests no | risk low`

**Problem.** After More seeds from #2, the new batch's strip outlines #3 with the same purple ring an active image has, while the side panel still says Active image #2, the box offers Attach image #2 and the brief says From #2. The ring means 'shown here' in the strip and 'active' on the large image, so a user can attach or refine the wrong picture.

**Proposal.** Keep the purple ring for the active image only; mark the one merely shown in a batch with a neutral border.

**Verified.** Ran More seeds on #2 and compared the strip with the panel and the message box.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationBatch.tsx:81-93`, `packages/frontend/src/features/generate/components/ConversationOutput.tsx:171-183`, `shots/attached.png`, `shots/attached-sent.png`

### U.11 One check has two names: Check image and Analyze image

`naming | low | S | L3 | conf high | tests partial | risk low`

**Problem.** The same AI Insights check is 'Analyze image' ('Retry analysis', 'Waiting for image analysis') on Manual's outputs, 'Check image' in the image view and Conversation, and 'Check new images' in Settings. Someone who set up checking in Settings won't know Analyze is that.

**Proposal.** Use Check image / Check again / Checking everywhere.

**Verified.** Saw each label on its page.

**Evidence.** `packages/frontend/src/features/llm/components/OutputInsights.tsx:44-53`, `packages/frontend/src/features/generate/components/ConversationOutput.tsx:214`, `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:386`, `shots/desc-manual.png`, `shots/iv-insights.png`, `shots/cmp-output2.png`

### U.12 The same setting is Batch size in Manual and Per request in Conversation and Settings

`naming | low | S | L3 | conf high | tests partial | risk low`

**Problem.** Settings has a default called Per request, Conversation shows Per request, and Manual calls the same number Batch size, beside 'Batch name', where batch means the whole Queue press.

**Proposal.** Say Per request in Manual too.

**Verified.** Compared the three screens; e2e already accepts either name.

**Evidence.** `packages/frontend/src/features/generate/components/fields.tsx:353`, `packages/frontend/src/features/generate/components/ConversationQuick.tsx:196`, `packages/frontend/src/features/settings/components/sections/ComfySection.tsx:252`, `shots/gen-manual-1440.png`, `shots/conv-noLLM-1440.png`, `shots/set-comfyui.png`

### U.13 Settings, LLM: a caption under a field, a status pill and switches that move

`ux | low | S | L3 | conf high | tests no | risk low`

**Problem.** Max output tokens has a two-sentence caption under it, and the state is a coloured pill (Sees images, Can't connect, Not set up), both against the owner's rules; ComfyUI's page uses a dot and words. A row wrapped in a Tooltip shrinks to its content, so 'Write prompts in my taste' has its switch mid-row while the rows above have theirs at the right edge, and those jump to mid-row when the model goes away. Why it can't connect is only in the pill's tooltip, out of reach by touch.

**Proposal.** Drop the caption (or a tooltip on the label, as Calls at once has), use ComfyUI's dot with the reason written out, and make the Tooltip wrapper full width in SettingRow and Taste.

**Verified.** Compared the page connected, unreachable and not set up at 1440 and 1400 px.

**Evidence.** `packages/frontend/src/features/llm/components/LlmSection.tsx:63-75`, `packages/frontend/src/features/llm/components/LlmSection.tsx:396`, `packages/frontend/src/features/llm/components/LlmSection.tsx:464-471`, `packages/frontend/src/features/llm/components/LlmSection.tsx:502-517`, `shots/set-llm-1440.png`, `shots/set-llm-empty-1440.png`, `shots/set-llm-unreachable.png`

### U.14 A comparison never says what it is asking

`ux | low | S | L3 | conf high | tests no | risk low`

**Problem.** Under the two images are two rows of small buttons: '-smile' with four arrow-like icons, then '#1 Both Neither #2 By aspect'. Only screen readers get 'Which you prefer' and 'Effect of'. Buttons with words have no tooltip, and on touch the icons have none either, so a new user can't tell that one row asks which image is better and the other whether the change worked. An experiment asks the same thing plainly: 'Is #2 closer to your goal than #1?'

**Proposal.** Lead each row with a word or two, 'Better' and 'Effect', in the muted label style other rows have.

**Verified.** Ran a trial, opened the card at 1400 and 390 px and hovered the buttons.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationCompare.tsx:94-129`, `shots/cmp-card.png`, `shots/cmp-larger.png`, `shots/cmp-390.png`

### U.15 An experiment waiting for the user shows no sign outside its conversation

`ux | low | S | L3 | conf med | tests no | risk low`

**Problem.** A Supervised run waits for an answer with its time limit set. A notice says so once ('Experiment needs you'), but after that, or after a reload, nothing does: the sidebar's activity line is gone, Manual shows Ready and 'Nothing in queue'. During a calibration 'Nothing in queue' also stands right under a card whose next images are queued.

**Proposal.** Keep a line in the sidebar's activity for a waiting run, linking to it, and hide 'Nothing in queue' while a run is on.

**Verified.** Reloaded Manual and the gallery with a run waiting for a verdict. The notice itself is from reading the code.

**Evidence.** `packages/frontend/src/features/activity/lib/notifications.ts:50-60`, `packages/frontend/src/features/activity/lib/notifications.ts:120`, `packages/frontend/src/features/generate/components/QueueDeck.tsx:112`, `shots/exp-manual.png`, `shots/exp-elsewhere.png`, `shots/calib-choose.png`

### U.16 Every edited reply carries an Edit diagnostics fold

`ux | low | S | L3 | conf high | tests partial | risk low`

**Problem.** Under each edit reply sits a browser-drawn 'Edit diagnostics' disclosure holding monospace validation lines. In a normal conversation it is the most repeated line on the screen, and it is a debugging aid, not something a user acts on.

**Proposal.** Move it to a menu on the turn or behind a developer setting; keep plain reasons such as 'I left the weight of hat: it is locked' in the reply.

**Verified.** Seen on every edit turn, desktop and phone.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationReply.tsx:73-84`, `shots/conv-after-slow.png`, `shots/exp-390.png`

### U.17 When the app can't read the LLM setup it says Configure LLM

`ux | low | S | L2 | conf high | tests partial | risk low`

**Problem.** If the connection read fails, the message box shows the link Configure LLM as on an install with none, first alone and, some seconds later, above 'Couldn't check the model. Retry'. A configured user is sent to Settings for what is a backend hiccup.

**Proposal.** Show the link only when the status says nothing is set up; leave the place empty while it is unknown.

**Verified.** Blocked the LLM routes in the browser and looked after 2.5 and 15 seconds.

**Evidence.** `packages/frontend/src/features/generate/components/ConversationComposer.tsx:131-133`, `shots/conv-api-dead.png`

### U.18 Deleting a conversation doesn't say what goes with it

`ux | low | S | L2 | conf high | tests partial | risk low`

**Problem.** The dialog says only that generated images and batches are kept. The conversation's comparisons and their outcomes, which feed what the assistant learns, its runs and the pictures added to it are deleted on every device, with no undo.

**Proposal.** Say it: 'Its messages, comparisons and added pictures are deleted on every device. Generated images are kept.'

**Verified.** Read the dialog in the sandbox and the delete function in the backend.

**Evidence.** `packages/frontend/src/features/generate/components/Conversation.tsx:241-254`, `packages/backend/src/moire/services/llm/conversations.py:240-243`, `shots/thread-delete.png`

### U.19 Models header on a tablet cuts the last tab and wraps to three rows

`ux | low | S | L2 | conf high | tests no | risk low`

**Problem.** At 820 px the title, tabs and icons each take a row, and the search box beside the tabs cuts Workflows to 'Workfl' with no sign the tabs scroll. The phone layout, with search under the tabs, shows them all.

**Proposal.** Keep the phone's arrangement until everything fits on one row.

**Verified.** Opened at 820x1100.

**Evidence.** `packages/frontend/src/pages/ModelsPage.tsx:154-168`, `shots/models-820.png`

### U.20 Model settings in edit mode leave the workflow's own values out

`ux | low | S | L2 | conf high | tests no | risk low`

**Problem.** Read-only, an unset Steps or CFG says Workflow's own. In Edit the same two are empty boxes with - and +, and Sampler and Scheduler are cut to 'Workflow's ...'. It isn't clear that empty means the workflow decides.

**Proposal.** Placeholder 'Workflow' in all four.

**Verified.** Compared the panel before and after Edit at 1440 px.

**Evidence.** `packages/frontend/src/features/generate/components/models/ModelSettings.tsx:100-110`, `shots/model-ckpt-edit-1440.png`, `shots/model-ckpt-noimg-1440.png`

### U.21 The placeholder while an image is checked is barely visible

`ux | low | S | L2 | conf high | tests no | risk low`

**Problem.** The skeleton is near-black on near-black and has no words, so for as long as the model takes the tab looks empty. The counts beside the result's section headings have a contrast of about 1.6 to 1.

**Proposal.** Write 'Checking the image' over the skeleton and use text-faint for the counts.

**Verified.** Slowed the fake model by 2 seconds and looked; the contrast was computed from the page's colours.

**Evidence.** `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:350-368`, `packages/frontend/src/features/llm/components/FeedbackPanel.tsx:120`, `shots/iv-ins-loading.png`, `shots/iv-ins-done.png`

### U.22 Small tap targets on a phone in Models

`a11y | low | S | L2 | conf med | tests no | risk low`

**Problem.** At phone width the filters above the tiles are 20 px high and Set base model on a tile is 16 px high inside a tile that is itself a link, so a near miss opens the model's page. Generate's controls grow for touch; these don't.

**Proposal.** Give both the 40 px coarse-pointer height used elsewhere.

**Verified.** Measured at a 390 px viewport with a mouse pointer. A coarse pointer wasn't emulated.

**Evidence.** `packages/frontend/src/pages/ModelsPage.tsx:170-180`, `packages/frontend/src/features/generate/components/models/BasePickers.tsx`, `shots/models-checkpoints-390.png`, `shots/model-ckpt-noimg-390.png`

**Leads left by this reviewer** (unproven unless a finding covers them)

- U-ux to frontend: closing the phone menu leaves 14 off-screen sidebar links in the tab order (app/App.tsx:105); it is the same on main, so not listed as a finding.
- U-ux to backend: when no edit could be applied, the reply can read 'None of the suggested edits could be applied to this recipe. I took out the smile, as asked.' (shots/attached-sent.png): the model's claim is kept after the refusal. Seen with the fake model only.
- U-ux to backend: api/llm.py:185 prefixes errors with 'LLM: ', giving 'LLM: The LLM server had a problem' (shots/conv-error500.png).

## C. Coordinator's follow-ups on the reviewers' leads

*Leads one reviewer left for another, followed up by reading the code.*

### C.1 Describe refuses a prompt over 4,000 characters that Edit accepts

`bug | low | S | L2 | conf high | tests no | risk low` **Checked**

**Problem.** WriteBody.current takes 4,000 characters, EditBody.current 8,000. When DescribeBox sends the form's whole prompt as `current` (a remix the model can't see, or the reference setting on), a longer prompt gets a 422 instead of an answer.

**Proposal.** One limit for both bodies, shared with the browser, and a plain message when it is passed.

**Verified.** Read both bodies and the call; not run.

**Evidence.** `packages/backend/src/moire/api/llm.py:305`, `packages/backend/src/moire/api/llm.py:410`, `packages/frontend/src/features/llm/components/DescribeBox.tsx:161-167`

### C.2 An error while resuming runs would keep the app from starting

`bug | low | S | L2 | conf med | tests no | risk low` **Checked**

**Problem.** The other LLM steps at startup are wrapped and logged. get_run_engine().recover() is not, so one unreadable run row raises out of the lifespan and nothing starts, the gallery included. No row that does this is known.

**Proposal.** Wrap it like its neighbours. The generation manager must then not send for a run that was not paused.

**Verified.** Read the startup order; not run.

**Evidence.** `packages/backend/src/moire/services/startup.py:84-91`, `packages/backend/src/moire/services/generate/runs/engine.py:112-117`

### C.3 An OpenAI-compatible address on the internet counts as the user's own server

`invariant | med | S | L4 | conf high | tests no | risk med` **Checked**

**Problem.** hosted() goes by the provider's name: any provider with an address field is the user's own. A third-party service reached through the OpenAI-compatible option therefore gets the local defaults: text, pictures and taste are shared, and nothing asks first.

**Proposal.** Decide by address: loopback and private ranges are local, anything else asks once, with a 'This is my own server' choice kept on the connection.

**Verified.** Read hosted() and the sharing defaults.

**Evidence.** `packages/backend/src/moire/services/llm/client.py:397-404`, `packages/backend/src/moire/services/llm/memory.py:66-70`, `packages/backend/src/moire/services/llm/memory.py:204-214`
