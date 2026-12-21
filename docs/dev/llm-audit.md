# feature/llm audit (2026-12-20)

Four read-only auditors went over the branch (`git diff main...feature/llm`, 128 files): backend LLM core, backend checks/auto/API, frontend `features/llm`, Generate Conversation with e2e and docs. Each finding was checked against the code; the ones below survived. Numbered by work package; a package is one agent's job and one commit. Status: open, done (commit), skipped (why), or needs you.

## A. Background checks, feedback, settings (backend)

Done in "LLM checks: waiting list in the database, batch-last check, retries, settings" (A1-A12). A9's frontend half went with package F.

- **A1** (bug, high) "Last image" auto-check keeps the last image of each *request*, not the batch (`auto.queue` gets one request's ids from `jobs._finalize`). With one image per request it checks every image. Queue only for the batch's last request.
- **A2** (workaround, medium) The waiting list is in memory (`auto._waiting`, `_failed`): a restart drops queued checks, `_failed` only grows. Move to a new table `llm_checks` (no FK: Generate queues ids before the scan makes the row), resume on startup with a fresh deadline, prune old failures. Not `llm_feedback` (its rows are results, FK cascade).
- **A3** (race, medium) Two checks of one image can run at once (auto worker plus a user's Check). One in-flight task per image; a second caller waits for it.
- **A4** (bug, medium) A server blip fails every queued check for good. Unreachable, 429 and 5xx stay waiting with a backoff until the deadline.
- **A5** (edge, low-medium) With auto-tag on but tags never coming (tagger missing, paused, failed), a check waits the full 15 minutes then fails. Run it without tags after about 2 minutes.
- **A6** (edge, low) An output hidden by the sensitivity filter fails as "wasn't ready in time". Tell hidden from missing; drop it quietly.
- **A7** (bug, low) Shutdown stops the auto worker before the generation manager, so a late `_finalize` starts an orphan worker. Reorder or a stopped flag.
- **A8** (redundant, low) Settings fields are listed twice (`auto.DEFAULTS`, `api.SettingsBody`); a key added to one is silently reset on every save. Derive one from the other.
- **A9** (bug, medium; decided) One "Check new images" control writes four flags, and `show_insights` / `suggest_fixes` default differently from what Off writes: a fresh install shows "Analyze image" on outputs, an explicit Off hides it. Decision: drop both flags. Off means no automatic checks; asking by hand stays available. Backend and `LlmSection` / `OutputInsights`.
- **A10** (dead, low) `auto.waiting()` is only read by tests; `feedback._skip`'s prefix tuple is covered by its `":" in tag`.
- **A11** (stale, low) `api/llm.py` docstring says POC; strengths and `drawn:` read checks that may be outdated (accepted, say so in the strengths docstring).
- **A12** (tests, medium) Routes `/llm/write`, `/llm/edit`, `GET/POST /llm/pending`, `GET/PUT /llm/settings`; "last image" across requests of one batch; `feedback._save` dropping a check of a deleted image; move the pure feedback tests (`shaped`) into `test_llm_feedback.py`.

## B. Model client and connection (backend)

Done in "LLM client: one limiter per connection, single-flight probe, safe client swap" (B1-B6, B8, and G3). B7 went with package W.

- **B1** (missing, high) No limit on concurrent model calls. A write sends up to 4 variants at once, plus tool rounds, clash checks, auto checks; a one-slot local server queues them and the 120 s timeout counts the queue. One limiter in `client.py` around each model call (size 1 for a local connection, 4 hosted, optional `max_parallel` on the profile), rebuilt in `use()`, foreground calls ahead of the auto worker, timeout counted from the slot.
- **B2** (bug, medium) `probe` has no single-flight: cold-cache requests each send their own image probe. A lock per connection and model, recheck inside.
- **B3** (bug, medium-low) Removing the active profile while its fallback is in use switches to the first listed profile with no model. Activate the fallback.
- **B4** (race, low-medium) `use()` closes the old HTTP clients at once, under calls still running, with untracked close tasks. Keep the tasks, close after the old calls finish.
- **B5** (stale, low) `connection.shape()` converts a row from before profiles (only ever on this branch): drop it and its test. `connection.get()` has no callers.
- **B6** (workaround, low) `/llm/models` passes `"model": "-"` to get past `from_doc`'s model check. A `need_model=False` path instead.
- **B7** (redundant, low) "Append text to string-or-parts content" exists four times (`creative`, `recommend`, `writer`, `client._with_note`). One `client.with_text`.
- **B8** (tests, medium) `client.parse_json` (fences, prose around, non-object, none).

## W. Writer (backend)

Done in "LLM writer: split edit, one-call clash check, look sparks, count rule" (W1-W14, B7, G1, G2, G4). W5 changed the wording, not the schema: the hint no longer offers null.

- **W1** (redundant + bug, medium) The new `_top_level` / `_without` duplicate `prompt_parse.without_terms` and miss tags split by newlines. Use `without_terms`.
- **W2** (spaghetti, medium-large) `edit()` is 320 lines with a four-round `proposal()` closure and a fake-prompt hack for `_shown`. Split into message/schema builders, a library round, a lookup round and a finish step; `_shown` takes `wrote: bool`.
- **W3** (bug, low-medium) `out.get("changes", [])` is None on `"changes": null` and fails the variant (502 with one variant). `or []`.
- **W4** (cost, medium) The clash check is two sequential calls. One call (`{picture, conflicts, remove}`), skipped for an edit that only removes tags. Test the write-path wiring (`_one`).
- **W5** (schema, low) The edit hint says `"find_images": null` but the field schema is object only; a grammar-constrained server can't emit null. Allow null.
- **W6** (dead, low) Write response fields nobody reads: `taste`, `checkpoint`, and per variant `looked_up`, `tools`. `tools.select_characters`' unused `picked`; `library._quoted`.
- **W7** (stale, low) `reply` computed twice in `_one` under a stale comment.
- **W8** (stale, low) `sparks()` is cached once per process and checks the level twice; key it to the Danbooru list.
- **W9** (rule, low) Model names in comments ("Gemma writes..."): say "a small local model".
- **W10** (waste, low) A recommend request runs every variant in full before one asks for a slot. Run one first; fan out only if it isn't a recommendation. Recommend results skip the clash check.
- **W11** (gap, low) In chat, an open-ended edit ("different pose") returns alternatives with no reply. Add one naming what changed.
- **W12** (edge, low) A 400 partway through `run_tools` drops the rounds but the session keeps the characters and images picked in them. Reset the session.
- **W13** (leak, low) `tools.search`'s tagger-name fallback ignores the sensitivity filter. Skip names the filter hides.
- **W14** (tests) `Session._call` (`select_characters` roles, not found, `search` ranking), `_taste` buckets and the filter, `validated_changes` with null.

## F. Frontend `features/llm`

Done in "LLM UI: feedback lib, Describe box proposals kept per draft, no idle polling" (F1-F13, A9's frontend half; Conversation names its thread as the Describe box's draft).

- **F1** (bug, high) Describe "Write new" while remixing never shows its drafts on a seeing model: it compares the request's reference with the provider's, which is undefined during a remix. Compare against the request's own.
- **F2** (bug/perf, medium) Every image opened with no check polls `GET /llm/feedback` every 15 s forever, also for images with no generation data. Poll only live or pending; query only with gen.
- **F3** (bug, medium) Unticked fixes are kept by index and survive Check again, so Remix with fixes sends the wrong ones (`TryFixes`, `OutputInsights` `Corrections`). Key by the check.
- **F4** (redundant, medium) `FeedbackPanel` repeats itself (inline `Results` re-implements `verdicts`, the legend, the fold, a string twice, the short model name four times; `OutputInsights` recounts by hand; `ConversationOutput` imports `feedbackCounts` from a component). Move the pure parts to `lib/feedback.ts` with tests.
- **F5** (spaghetti, medium) `DescribeBox` (395 lines): extract the Edit variant view and pure `editStale` / `mergeProposal` with tests.
- **F6** Describe box: the design system's `Input`; keep the last proposals per draft (now lost on a mode switch, a keystroke or leaving Manual, and shown under the wrong draft after a switch); shortcut entries for Enter and Shift+Enter.
- **F7** (bug, low) "Add" with every term unknown appends ", ".
- **F8** (redundant, low) Two op-to-label maps (`FIX` here, `FIX_ICON` in Remix).
- **F9** (UX, low) A failed settings save says nothing. Toast.
- **F10** (layering, low) `ModelSwitch` queries profile models with a raw `useQuery`; errors use `e.message` not `errorText` (also `LlmSection`).
- **F11** (stale, low) Stacked old doc comments in `llmApi.ts`; an inline `import()` type for the edit result; a double import in `LlmSection`; stray blank lines in `BatchPage`, `ImageView`.
- **F12** (perf, low) `AssistantProvider`'s value is a new object each render.
- **F13** (tests) `feedbackCounts`, `verdicts`, `suggestedRemoval`; `useFeedbackTab` "click while loading".

## C. Generate Conversation (frontend)

Done in "Conversation: split into hooks and parts, one turn at a time, lighter storage" (C1-C12).

- **C1** (bug, medium) Retry awaits the check before asking, with `busy` still false: a double click or the auto review starts a second ask; the first one's cleanup removes the waiting line under the second. In-flight guard folded into `busy`.
- **C2** (bug, medium) `ask` writes `turns` from a snapshot taken before the request, so a "Review this one" pick made while waiting is lost. Functional thread updates; pick gated on busy.
- **C3** (bug/perf, medium) Every keystroke serialises every thread to localStorage; nothing is pruned; a full store reads as "unavailable". Debounce, cap at 50 threads, drop tool results' text from stored turns, on quota drop the oldest and say storage is full.
- **C4** (spaghetti, large) `Conversation.tsx` (~680 lines, six-argument `ask`): split into `useThreads`, `useConversationAsk` (options object), `useAutoReview`, `useConversationRuns`, `useStickToBottom`; pure `toProposals` / `finishTurn` in `conversationState.ts` with tests; components `BatchTurn`, `ProposalPanel`, `ReviewStatus`, `ThreadList`, `Composer`.
- **C5** (redundant, medium) `takeImage` and `takeLibrary` build the same recipe merge; `takeLibrary` re-implements `useStartRemix`. A pure `takeRecipe` and a shared remix target helper.
- **C6** (shim, low; decided) Backwards-compat for early conversations: `unpackReply`'s old reply format, `title()`'s early-name branch, `reply === "Dismissed"` checks. Drop them, keep the storage key (no thread is lost; an old turn may read oddly). Name a thread once, in `ask`.
- **C7** (bug, low) A change held by a lock is logged nowhere. Add "Held by a lock" to the context.
- **C8** (rule, low) Helper captions: the stale-proposal sentence and the blocked reason under the composer become tooltips; the empty-state instruction repeats the placeholder; the storage alert is unstyled.
- **C9** (bug, low) The recipe summary splits the prompt on commas (miscounts weighted groups): use `promptTerms`. The checkpoint half of `settings` is never shown.
- **C10** (stale, low) Orphaned doc comments (`BatchClock`, `PositiveLayers`); an inline `import()` type in `GeneratePage`; `InspectorPart` duplicates `Section`; a double import; the drafts Picker is labelled "Proposals".
- **C11** (inconsistency, low) Conversation batches stop polling in a hidden tab (Manual's don't). Share the live batch query.
- **C12** (tests) Component tests: delete, the "use #N" jump, option switching, unticked chips becoming `declined`.

## E. e2e and docs

Done in "e2e: Conversation threads, locks and drafts; Describe box; outdated check; clash path" (E1, E2) and this tracker's commit (E3, E4).

- **E1** Conversation spec 2: threads (new, switch, rename, delete), locks, drafts with Option N and an unticked chip, the stale-proposal block.
- **E2** Describe box write, preview and apply; an outdated check with Check now; the clash path (the fake answers `read_back` with a conflict on a neutral trigger word); the fake's unused `runaway` mode and unreachable schema-property branches.
- **E3** `e2e-scenarios.md`: Retry is in place, not a new turn; Conversation's covered and still-to-cover lists.
- **E4** Plan doc: viewer Back returns to the conversation; only the latest reply is replaced on retry; review takes the picked output; the outdated check is done; `build_tag_descriptions.py` path; item 8 points to A2.

## G. Other open items (from the plan doc and the writer tests)

- **G1** Look sparks: settings sparks vary the place, but 4 of 5 vague runs still gave the same white hair. Offer a random look (hair, outfit) the same way, for a fresh write with no character.
- **G2** "Get creative" on an existing prompt goes through the edit path, which gets no settings. Offer them there for an open-ended request.
- **G3** `packages/backend/scripts/build_tag_descriptions.py` has its own HTTP client; move it onto `services/llm/client`.
- **G4** The writer wrote `2girls` for one named character in all three drafts once (Eula test). A count rule: one named character means `1girl`/`1boy`, `solo`.
- **G5** About 1,900 images saved through LoadDiskWorkflowJSON have no `gen_model`, so they feed no checkpoint strengths. Metadata extraction, not this branch: left open.

- **G6** (from A1, done with this tracker's commit) A batch whose last request is cancelled or lost queues no "last image" check: `_finalize` doesn't run on those paths. Queue the latest finished output when a batch ends that way.
- **G7** (deferred 2026-12-21) Model memory: the conversation's model saves, edits and forgets notes on the user's stated preferences ("no artist tags", "portrait sizes"), kept in a table and given to the writer and edit paths in the system prompt, with ids so it can update instead of piling up. Tools `remember`, `update_memory`, `forget` on the writer path; a field in the answer on the edit path (no tools there, like `find_images`). A Memories list in Settings → LLM to add, edit and delete; a "Remembered: ..." line in the chat with Undo. Local/hosted switch like the taste profile. Only lasting preferences the user states, not one-off asks; capped in count.

## Not done

- **Negative prompt in the check fingerprint:** skipped earlier by the user. Unchanged.
- **A shared `Segmented` control** (`LlmSection` has one more hand-rolled radio group, like five others): repo-wide, not this branch.
