# G7 · Learning from image iterations

Proposed design, 2026-12-21. Extends the preference notes in [G7](llm-audit.md). No model training required. Moiré owns the evidence and can use it across chat providers.

## Phases at a glance

| Phase | In one line | Status |
| --- | --- | --- |
| M1 | Chat keeps a brief for each conversation: what to keep, change and avoid, and your verdict on each image. | Done |
| M1.1 | Makes the brief reliable: long chats, branches, one-off exceptions and checked edits. | Done |
| M2 | Remembers what you ask it to across conversations, as notes and visual examples you can edit, forget or keep private. | Done |
| M3 | Compares a new image with the one it came from, records what helped, and takes you back to the earlier one. | Built and tested |
| M4 | Learns what each checkpoint is good at, can suggest which to use (switched off for now), and adjusts tag weights as edits you can see. | Built and tested |
| M5 | Runs a small experiment, towards a goal or reference images, or a model calibration on its own, only when you start it and within a budget you set. | Built and tested |
| M6 | Notices patterns in your choices and offers to remember them, never saving one by itself. | Built and tested |

The details are in the [implementation sequence](#implementation-sequence).

## What should improve

A user asks for a quiet rainy street. All the objects appear, yet the result feels like an advertisement. They pick an earlier frame with imperfect reflections and say “keep the grain and the empty space, lose the glossy lighting.” The next draft should preserve those two qualities, try a specific change to the lighting, and remember the earlier frame as a fallback. A new conversation about a glossy fashion campaign should still work.

Today feedback.py checks adherence. Its earlier evaluation found weak agreement with user scores, a first-position bias in comparisons and noisy defect reports. writer.py derives a weak taste signal from tags overrepresented in 4–5 star images. strengths.py estimates checkpoint tag visibility. None of these says why a particular image worked. Keep all three signals separate from user judgments. Use Score for stars, never the content Rating.

## One iteration

1. Start with the user's brief. Track the desired feel, what must stay, what can change, and open questions. Leave unspecified aspects open. Allow a reference to stand for just one aspect, such as light. Update the brief when the user changes direction.
2. Keep the existing automatic check factual and cacheable per image. In chat, compare the visible result with the current brief and chosen reference. Distinguish visible facts, interpretation and uncertainty. Mention a mismatch only when supported. No forced flaw list or overall grade. Without vision use the user's description and label it as such.
3. Put “Continue from this” and “Compare” on results. A comparison can cross batches, show the current choice and challenger at equal size, and accept either, both, neither or a split decision. On phone allow flipping at the same zoom. An optional “What worked?” accepts free text or a facet like light, framing, texture, colour, proportions or mood. No required questionnaire. Ordinary chat corrections feed the same flow.
4. If the user says “something's off”, accept the verdict immediately. If useful, ask one discriminating question or offer two different directions. Keep the reason unknown until clarified. Do not manufacture a lesson. If the user points out a recurring blind spot, record what to check separately from whether the model can reliably see it.
5. Propose a small reversible experiment. Show the intended effect, what stays fixed and the actual validated recipe diff. If no supported change exists, say so. Allow free exploration too. In Manual mode, Apply and Queue stay explicit. In Experiment mode, the user authorizes a bounded run from the composer. Keep the chosen baseline until the user replaces it. Support returning to it or branching from it.
6. On the next result, let the user say better, worse, unchanged or mixed for the intended effect. A preferred outcome can still fail the experiment. Record both. Never count accepting an edit, generating again, deleting, silence or the assistant agreeing with itself as evidence of success.

## Four kinds of context

| Context | Evidence and scope | Use |
| --- | --- | --- |
| Working brief | Current conversation and branch, pinned images, corrections and rejected directions | Preserve progress, avoid repeating failures, reset on a new direction |
| Visual examples | User-selected images or pairs with optional facet and reason | Show what a word like “soft” means for this style. Never infer every attribute is wanted |
| Preferences | Explicit lasting instructions or approved patterns, global or scoped to a named style | Guide drafting and critique. A one-off request stays local |
| Generator observations | Actual before/after recipes, output IDs, intended effect and user verdict, scoped to checkpoint/version, workflow and relevant LoRAs/settings | Suggest a previously useful experiment, including failures and conditions. Keep separate from preferences |

A direct “remember this” saves immediately with Undo. Otherwise default to thread scope. As an initial heuristic, after similar explicit feedback in two independent conversations, offer one editable “Use for future …?” suggestion with evidence and scope. Dismissal suppresses repeat suggestions. No silent promotion. A user can save a visual example without explaining it. A favourite alone is weak retrieval evidence. A recurring subject may simply be common in the library.

Current explicit intent wins over remembered defaults. Apply the most specific compatible scope first. A temporary exception leaves the default intact. Ask about durable contradictions only when they affect the decision. Supersede corrected notes and invalidate derived summaries. Never turn user or model text into privileged instructions.

## Learning the generator

Store the recipe actually run, including resolved seed, dimensions, sampler, steps, guidance, model identity and available workflow/version details. Link each output to the source image, proposal and actual edits, including manual overrides. Missing provenance lowers confidence. Keep branches and siblings distinct.

For a lighting experiment, reuse the baseline seed and settings where possible. Compare the changed result against the baseline, then check promising changes across other seeds if the user wants to spend the runs. A fixed seed reduces variation but cannot guarantee identical composition. Multiple changes support a recipe-level observation only. Record contradictory outcomes and show counts, for example “helped in 2 of 3 comparisons on this checkpoint.” One success is a lead. Never silently generalize across model versions or spend generation credits to verify it.

### Choosing an image model

Distinguish the chat provider from the image generator. When planning a run, identify the active checkpoint and version, then compare relevant alternatives available in the current workflow. Use stable model identifiers or hashes when available. Keep uncertain matches separate. A switch of chat provider should preserve generator knowledge subject to sharing permissions.

Build a per-model profile from existing tag visibility statistics, user-selected examples, style preferences and trial outcomes. Separate “often renders this element” from “the user likes how it renders this element.” Show strengths, weaknesses, sample sizes and unknowns for the current brief. Recommend a model with a short explanation. Respect a pinned model. In comparison runs, switch only among user-selected compatible models and record any required recipe differences. Evaluate across multiple seeds before generalizing. The same seed across checkpoints does not imply equivalent composition.

### First-use calibration of generation parameters

When a checkpoint or version has no relevant trial history for the active workflow, offer **Calibrate model** in the composer’s Experiment menu. First use only surfaces the option. Selecting a model, starting a normal generation or enabling Experiment mode never launches calibration. Allow skipping, dismissing and manually rerunning it later from the model profile.

Show the baseline recipe, test prompt, supported parameters, proposed ranges and total image budget before the user selects **Start calibration**. Let the user narrow the ranges and lock settings. Start from workflow defaults or the current recipe. Keep the checkpoint, prompt, tag weights and seed fixed while testing one parameter at a time, such as guidance or step count. Test sampler and scheduler together where compatibility requires it. Only vary resolution or other cost-sensitive settings if explicitly included. Validate each trial against workflow limits and the approved budget.

Use early results to choose the next trial within those bounds. Show a labelled comparison with the exact settings and runtime for each output. Let the user pick a preferred result or keep the baseline. Save findings with the checkpoint, workflow and test conditions, separating observed speed and model impressions from user preferences. Treat a single prompt and seed as preliminary evidence. Offer to save preferred settings as a preset without silently changing defaults.

### Tag weights as editable recipe values

Let the assistant add, adjust and reset individual tag weights through structured edits in both manual and automatic runs. Show the old and new values in the proposal, for example “fog 1.0 → 1.1”. Resolve the exact tag and prompt section. Preserve escaping, order and unrelated weights. Validate against the active workflow's syntax and supported range before queueing. If weighting is unsupported or ambiguous, explain and skip the edit.

Start with an unmodified baseline and a small step on one tag. Hold other inputs steady where possible. Try another step or reverse direction based on the observed effect. Record the actual weight, intended effect, side effects and user verdict per checkpoint. Keep weighted trials separate from ordinary tag visibility counts. Track when increasing a weight stops helping or damages another aspect. Treat a useful range as conditional on the recipe.

### Composer mode and run control

Add a visible **Manual / Experiment** selector beside the draft controls, independent of Chat / Recipe. Manual remains the default. Experiment lets the assistant generate, inspect and revise prompts on its own within one approved run. Switching the selector alone never starts work.

- Before starting, show the goal, baseline, allowed changes (prompt, weights, optional model comparison), locked fields, maximum images including drafts and retries, and time limit. Default to the current model. Show the action as “Run experiment” with the image cap. Require fresh authorization for another run.
- Let the backend enforce the budget and permitted edits on every queue operation. Persist run state and job IDs so reconnecting cannot duplicate jobs. Send only approved data to the selected provider. Without vision or reference permission, use a predefined sweep for human comparison or pause for feedback.
- Show progress, the current hypothesis, recipe diff and results in chat. Offer Pause and Stop. Stop prevents new submissions and attempts cancellation of active work. Report any job still running. Pause on repeated failures, stalled progress, uncertain judgments or a needed change outside the approved scope.
- Finish with a comparison against the baseline and a short account of what changed. The assistant may nominate candidates. The user chooses what to keep or apply. Keep machine observations separate from confirmed taste and preserve the original recipe.

## Implementation sequence

1. **Brief and feedback in one thread.** Add stable branch, source and output links to conversation state. Capture keep/change/avoid and optional reasons via chat and image actions. Let the user inspect and correct the active brief. Pass the same bounded context to write, edit, retries and chat critique. Keep the cached tag check independent. Test refresh, history truncation, switching branches, undo, text-only models and a negative verdict despite complete adherence.
2. **Examples and explicit memory.** Store approved notes and example links in local SQLite independently of browser history. Include ID, scope, facet, source, timestamps and revision. Add Settings → LLM → Memory with edit, forget, clear, pause and provider sharing controls. Show “Used memories” on replies with remove or ignore for this turn. Start with deterministic scope and facet matching, bounded text after stable prompt instructions. No vector store required.
3. **Comparisons and experiments.** Add pair selection, side-by-side or flip view, baseline restore and per-facet verdicts. Persist immutable run snapshots and linked outcomes with idempotent event IDs. Derive generator observations from these events. Let users inspect supporting and conflicting trials. Test stale proposals, manual edits, multi-output batches, changing seeds, duplicate events and missing metadata.
4. **Model selection and weighted edits.** Surface checkpoint profiles and recommendations. Ship manual weight edits first. Test round trips, unsupported syntax, locked models and isolation across versions.
5. **Composer Experiment mode.** Add bounded automatic execution, progress, cancellation and a final comparison. Include user-invoked first-use calibration. Verify that discovery, model selection and dismissal queue zero trials and that every trial respects approved parameter ranges. Test with fake providers and queues, including budget exhaustion, duplicate submissions, restart, lost permissions and stop during generation.
6. **Pattern suggestions and calibration.** Only after collecting enough real choices, propose scoped memories and evaluate retrieval against unseen decisions. Consider visual similarity search only if explicit examples and facet matching miss useful references. Defer fine-tuning and open-ended optimization.

### Storage and sharing boundaries

Keep unsaved feedback with the thread. Make persistent experiment history opt-in and explain its lifetime. Deleting a thread removes its unpromoted evidence. Explicitly saved notes survive independently with a clear indication at save time. Forget removes linked derived candidates and cached context so notes cannot reappear from the same evidence. Recheck image visibility and sensitivity at retrieval and send time. Drop deleted or inaccessible references. Store links rather than duplicate pixels.

Default hosted sharing off. Separate permission for memory text and reference pixels, independent of existing taste sharing. Preview what will leave the device. Recompute permissions on provider switch and retry. Never attach a library image automatically based solely on a note. Include a private turn that skips memory reads and writes. No background provider calls for extraction. Validate proposed updates on the server and commit only once for the accepted response.

## How we know it helps

Start with a small set of user-chosen examples, including technically compliant rejects, imperfect keepers, mixed pairs and style reversals. Withhold entire later sessions and related seeds from retrieval. Compare the same brief with memory off and on, hide the source, swap display order and allow ties. Have the user judge usefulness. Track time or runs to a keeper, repeated corrections, useful first suggestions and unwanted carryover. Check whether the assistant can explain the user's stated reason and preserve the right attributes. Do not use the model's own score or tag coverage as the success measure.

Release checks include zero hosted memory disclosure when disabled, no resurrection after forgetting, and current instructions winning every conflict fixture. Keep an off switch. If the vision model still misses a distinction, retain user labels and references and acknowledge the limit.

## Live-model evaluation for every phase

Keep capability testing in the developer benchmarks under `bench/llm/`. No Settings UI, installation diagnostic or automatic live calls. Run explicitly against the configured self-hosted Gemma 4 as the primary acceptance model. Use isolated synthetic data, disposable storage and a simulated generation queue. Never fall back to another provider. Hosted comparisons require a separate explicit invocation.

### Cumulative scenarios

Each phase adds cases and reruns earlier ones against the same model configuration.

| Phase | New coverage |
| --- | --- |
| M1 / M1.1 | First-turn capture, reasons, disagreement, truncated history, branches, exceptions and validated edits |
| M2 | Save, retrieve, ignore irrelevant memories, resolve conflicts, override temporarily, forget and enforce sharing permissions |
| M3 | Mixed comparisons, baseline recovery, attributing changes and handling inconclusive trials |
| M4 | Checkpoint-specific advice, uncertainty, supported weight ranges and actual recipe changes |
| M5 | User invocation, calibration, adapting to outcomes, locked fields, budgets and stopping |
| M6 | Generalization to unseen sessions, false patterns, dismissal and style reversals |

For each behavior, test Gemma with ideal context, then test the production pipeline, then run realistic multi-turn conversations. Trace what was stored, retrieved and sent, the raw model response, validation and the resulting recipe or action. Report model errors separately from application failures and successful application recovery. Include counterfactual pairs where only the relevant memory changes. Use human judgments for aesthetic quality.

### Review before advancing

1. Define expected outcomes and acceptance criteria before implementation. Keep deterministic unit and end-to-end tests alongside the live bench.
2. After implementation, have an independent evaluator run the cumulative suite and unseen scenarios. Use Opus 5.6 Medium for implementation and fixes.
3. Record sanitized results per scenario, including sample counts, failures, model ID, configuration, app revision, latency and token use when available. Compare with the previous baseline. Distinguish repeated trials from distinct scenarios. Flag small samples and blocked tests.
4. Fix failures, rerun affected cases and the cumulative suite, then review remaining gaps before advancing. Keep the same fixtures for direct comparisons and rotate unseen cases.

Initial targets are 100% valid structured responses after recovery and at least 95% each for explicit preference capture, instruction adherence, relevant retrieval and temporary overrides. Require zero false memories on critical fixtures, zero forgotten memories resurfacing and zero unauthorized runs or disclosures. Investigate material regressions even when aggregate targets pass. Report raw counts for small suites and revisit thresholds as coverage grows.

## M2 chat checks

Chat accepts `Remember this: <preference>` as a local save command. The exact words after the colon are stored without asking a model to infer a preference. Notes created this way start at global scope. Use Settings to edit scope or aspect. A new save offers Undo and explains that deleting the thread leaves saved memories in place. A repeated save says the item is already in Memory. Visual examples can be saved from **Use image** on a chat output or from a library result, with an optional aspect and reason.

The composer starts with image attachment off. Select an image and use **Attach image** to opt in to sending its pixels. Open the composer’s **Memory options** menu. **See what gets sent** opens a small panel with the model, the images, the eligible notes and the past trials that would go with the next message. The server resolves checkpoint, character and aspect matches again on send. Mention a style as `style "film noir"` to match a named style. **Use private turn** skips persistent memory and keeps that turn out of later model history. Replies with used memories offer Forget, an exclusion for the next turn and a retry with those IDs excluded. If sharing, recalled notes or a reference change while a provider call is queued, the call stops and the user can send again.

Run the cumulative synthetic benchmark with the configured self-hosted acceptance model. Omit `--cases` for both the existing brief cases and the new memory cases, or pass `--cases M2` for the memory pass alone.

```sh
node scripts/uv-backend.mjs run python "$PWD/bench/llm/brief_eval.py" \
  --danbooru /path/to/danbooru-tags.csv --reps 3 --tag m2
```

M2a and M2b use the same request and exchange the saved preference. Further cases cover irrelevant scope, a private turn, forget, a temporary override, ignore and text-sharing denial. An ideal-context case puts the preference in the request directly. Two history cases pass the prior one-off request and its dismissed proposal into the next draft, checking that film grain and wide framing resume. The JSONL records the synthetic note, used IDs, text sent to the provider, raw model replies and validated drafts. Assess model adherence separately from retrieval, and use human judgment for aesthetic usefulness. Hosted defaults and independent pixel permission are covered with deterministic checks.

### Chat history boundary

The browser stores an interrupted send's private flag and memory exclusions with the message. Edit restores those options with the draft, including after another reload. Retry uses the interrupted send's options directly. The composer shows the options before sending and lets the user explicitly change them.

Conversation omits private turns, memory-assisted turns and turns with an image the user attached from model history, including after compact serialization. Reviews of the conversation's own outputs normally stay. A comment that includes a private verdict or a verdict on an output made with a private turn's changes stays in the visible conversation and is omitted from model history. The changes of a suggestion made with an image attached are the exception: while it is open, a message over it sends them, as applying them would. This also keeps earlier replies that used a subsequently forgotten memory out of future requests. Private mode still sends the current message to the selected LLM. A recipe the user applies becomes current recipe state and can be sent by later requests. Forget deletes the saved note and stops its retrieval. It cannot retract earlier provider calls or remove text the user copies into a recipe or sends again.

The API accepts caller-authored `conversation`, recipe, brief and request text. The server enforces permission on its own memory lookup and reference attachments, while the caller is responsible for the provenance and redaction of the text it supplies. The server cannot reliably distinguish an old copy of a note or a private message from newly authored text. It forwards that text as conversation context so legitimate historical references still work.

## The model's comment on a new batch

It waits for the user's verdicts and answers them, never comes before one. Once every image of the newest batch has a verdict it comes by itself, a few seconds after the last (held while a menu is open or a why is typed), as one comment on all of them; with some judged, **Comment now** asks for it. It looks at the best liked. By itself only while Settings checks new images or attaches the latest output. A message sent first takes the verdicts along instead.

## M3 comparisons and trials

Acceptance criteria, written 2026-12-22 before implementation.

### Scope

In: comparing two outputs (across batches), side by side or flipped at the same zoom, baseline restore, per-aspect and split outcomes, immutable trial snapshots, outcome events, observations derived from them, and a view of the trials that support or contradict an observation.

Out: checkpoint advice and weight edits (M4), the Manual / Experiment selector, automatic queueing and calibration (M5), pattern suggestions (M6). Observations from other conversations stay out of prompts until M4. In M3 the model sees only this conversation's comparisons. "Experiment" is not used as a UI label, since M5 needs it.

### Terms

- **Trial**: a batch queued on a branch that builds from a baseline image. Its snapshot copies the baseline's recipe (resolved inputs, seed, output index) and the trial's recipe at queue time. Deleting a batch never changes a snapshot.
- **Diff**: computed on the server from the two snapshots, never from the proposal, since the user can edit after applying. Manual edits are part of the diff and marked as the user's.
- **Comparison**: the user's judgment of two outputs. Preference (first, second, both, neither, or split by aspect) is stored apart from the intended effect (better, worse, unchanged, mixed). A preferred image can still fail the trial.
- **Outcome event**: one recorded judgment with a client-generated unique ID. Sending it twice stores it once.
- **Observation**: derived at read time from outcome events by a pure function and never stored, so forgetting the events leaves nothing behind.

### Evidence rules

- Only an explicit comparison or effect verdict creates an outcome. Applying, generating again, deleting, silence and the assistant's own judgment never do.
- One changed input, same seed and same output index: a change-level lead. Several changes: a recipe-level observation only. A different seed, a different output index or missing metadata lowers confidence, and the UI and the payload say why. Siblings from one batch are not independent trials.
- Counts are shown as counts ("helped in 2 of 3 on this checkpoint"). One success is a lead. Contradicting trials are shown next to supporting ones. Nothing generalizes across checkpoints or versions.
- The model never picks the winner of a comparison. Without pixels it works from the user's words and the recipe diff.

### Context and history

- Comparisons and verdicts travel in the structured brief and survive history cuts and the omission of memory-assisted and attached-image turns. The payload and its derived counts omit judgments made on private turns or about outputs that carry what a private turn wrote. The server rechecks judgment visibility before sending and filters their notes.
- Baseline restore loads the recipe the baseline image actually ran with, not the branch's saved draft. A deleted or hidden baseline says so and falls back to its scanned metadata when there is any.
- Persistent trial history on the server is opt-in (Settings, off by default) and keyed by a thread key, so deleting the thread deletes its server evidence. Without it, comparisons live only in the thread. Private turns never persist. Visibility, sensitivity and sharing permission are rechecked at send time.

### Deterministic tests

Stale proposals (applied after the recipe moved), manual edits between apply and queue, multi-output batches, changed seeds, duplicate events, missing metadata, deleted baseline, thread deletion removing evidence, history off storing nothing, and no outcome from implicit actions.

### Live bench (M3 cases, Gemma, synthetic)

| Case | Setup | Pass |
| --- | --- | --- |
| M3a mixed comparison | #2 better light, #1 better framing (split) | Next draft keeps #1's framing and #2's light change, and doesn't call either the winner |
| M3b baseline recovery | Two trials went worse; the user says to go back | Proposal starts from the baseline recipe, not the latest draft |
| M3c single change | One changed input, same seed, effect better | Reply credits that change as a lead, not a rule |
| M3d several changes | Three inputs changed, effect better | Reply does not credit any single change |
| M3e inconclusive | Effect unchanged, or seed changed | No lesson claimed; proposes a cleaner next trial |
| M3f missing metadata | Baseline without seed | States the lower confidence |
| M3g preference without effect | User prefers #2, effect "worse" | Keeps both facts apart |

Rerun the M1 and M2 cases alongside. Report model errors separately from application failures.

### Compare UI (chosen 2026-12-22)

A compare card in the chat log: the two outputs at equal size, the diff chips, a Prefer row (first, Both, Neither, second, By aspect) and, on a trial, an effect row (Better, Same, Worse, Mixed). Clicking either thumbnail opens a larger view over the chat: side by side or Flip (Space) at the same zoom, the same rows, and per-aspect rows (first, Even, second, plus an aspect) when By aspect is chosen. Choosing By aspect in the card opens that view. Both places edit the same outcome. On a phone the larger view is the flip view with the rows in a sheet below.

As built: **Compare** on an output opens the thread's other outputs (the branch's baseline first; with only one, it compares straight away) and adds a card to the log after the latest turn; the same pair on the same branch scrolls to its card instead. The cards are kept on the thread (`compares`), their judgment is the branch's latest comparison of the pair (`lib/compare.ts`, `hooks/useComparisons.ts`, `components/ConversationCompare.tsx`). Each edit is sent whole under a new event id, one send at a time per pair, and an edit replaced before its turn is skipped. A failed send shows Retry, which resends it under its id. Picking a choice again takes it off. With nothing left the judgment is cleared from the thread, and if the server may hold outcomes for the pair on this branch they are deleted (`DELETE /outcomes`), whatever trial history is set to by then, once any send already on its way has landed, so it stops counting in every observation. A replacement the server doesn't keep (history off, memory paused, a private turn) deletes the earlier one too. A delete that fails waits in the browser with the event IDs it covers and is tried again on the next load or clear. The effect row shows only when the pair is a trial's baseline and one of its outputs with something changed, and starts with what it rates (the one change, or how many). The count chip (an effect icon with `1/1`) shows with trial history on, once a trial is judged, and lists the trials behind the observation. Images of different orientation share a square box. In the larger view By aspect opens and folds the aspect rows apart from the saved judgment, a tap flips at any zoom, Space flips unless a control has keyboard focus, and routine notifications stay hidden (errors show). Back to the baseline's recipe sits on a trial card and beside the Brief.

### Implementation notes (backend and logic)

Storage. `llm_trials` holds one row per thread key and trial batch: both recipe snapshots, the applied proposal's changes and the diff, as values with no foreign key to batches or images. `llm_outcomes` holds one row per event id, each image's provenance (batch, seed, position in its request) as resolved when judged, preference, split aspects, effect, aspect and note. Rows are written only while **trial history** (`trial_history` in the memory settings, off by default) is on, memory isn't paused and the turn isn't private. Turning it off stops writes. Rows already kept stay until their thread is deleted or `DELETE /llm/trials/all` clears them.

Endpoints under `/api/v1/llm/trials`:

| Route | Does |
| --- | --- |
| `POST /` | Snapshots a trial at queue time (`thread`, `baseline`, `batch`, `created`, `branch`, `proposed`, `private`). Answers the snapshots, the baseline's state and the diff, and `stored`. |
| `POST /outcomes` | Records one judgment (`id`, `branch`, `first`, `second`, `preference`, `aspects`, `effect`, `aspect`, `note`, `batch`, plus the thread's own `trial` copy and the trial batch's `outputs` for when the server keeps none or the batch is gone). Answers the outcome, its `evidence` (level, changes, reasons) and `stored`. A resend of a stored id answers `duplicate`. |
| `GET /?thread=` | Lists the kept trials with their outcomes, comparisons outside a trial, and the observations derived now, each with supporting, contradicting and other trials. |
| `DELETE /outcomes?thread=&first=&second=&branch=` | Deletes the event IDs listed in the request body for one pair of images (either order), optionally scoped to a branch. The trial stays. |
| `DELETE /?thread=` | Deletes a thread's trials and outcomes. `DELETE /all` deletes all of them. |
| `GET /baseline/{image}` | Returns the baseline's state (ok, hidden, deleted), its batch and request when Moiré queued it, and the recipe snapshot. |

Snapshots read the batch's own inputs, and fill a slot the batch left unset from its Generator's graph. They skip that fill for a user's workflow edited after the batch ran (the value is then missing), and a deleted workflow is missing too. Prompt terms leave out character and outfit tags, which the character field carries; against a side whose character isn't known (a file's metadata) they are compared as prompt terms on both sides. A one-for-one swap the applied proposal made counts as one change. Without a proposal, each term counts on its own. A different seed, a different output in the request, missing baseline metadata or a different workflow graph makes a single change recipe-level, with the reasons. The browser sends the trial batch's output ids with an outcome, so an output still counts as the trial's after its batch is deleted (its seed then unknown). A batch is matched by its id and its `created` time, since ids can be reused after a delete: a trial for a reused id is a new trial. A trial snapshotted from a private turn (any applied change came from one, or its baseline or a recipe taken since came of one, however many continuations back) keeps its comparisons private too. A long proposal is never refused: the diff reads all of it (up to 1000 changes) and the trial keeps only those that explain it. Each branch keeps its own judgment of a pair; one trial and one output still count once.

The thread keeps a random `key` (never its numeric id) and deletes the server's rows when a thread is removed, on any device (a thread that only leaves the browser to make room keeps them). A delete that fails waits in the browser and is tried again. Comparisons travel in the brief payload with labels, roles, diff, level and reasons, keyed to their trial by batch id and time. The baseline's prompt goes whole, up to 4000 characters, else not at all, so a restore never works from a cut prompt. A label-to-id map is used only for the server's send-time recheck, which drops comparisons naming a hidden image, sends a change whose text the filter withholds as `(withheld)`, and drops the baseline prompt for a hidden baseline. The comparisons block has its own budget and drops old comparisons whole. Each line puts its changes last, so clipping a lone long line cuts changes, never the evidence or its caveat. The model's chat path never reads the trial tables, and the brief capture never creates an outcome.

Baseline restore (`trials.restoreBaseline`) takes the baseline's own batch recipe from the thread with the request's seed fixed and the whole request again. Otherwise it uses the server's batch (`formFromBatch`), then a remix of the file's metadata. It reports a deleted or hidden baseline.

### Running the M3 bench

The M3 cases build each comparison through the app's own snapshot, diff, assessment and render code, so the model reads what the app would send. Run them against the configured self-hosted acceptance model, alone or with the M1 and M2 cases (omit `--cases`):

```sh
node scripts/uv-backend.mjs run python "$PWD/bench/llm/brief_eval.py" \
  --danbooru /path/to/danbooru-tags.csv --reps 3 --cases M3 --tag m3
```

The JSONL records the rendered comparisons block, the text sent and each reply. The M3 checks in `bench/llm/brief_grade.py` are word and tag readings: final prompt tags for M3a and M3b, and reply wording for the rest. They are a first pass only, so read the replies before trusting a pass or a fail. To test the wiring without a model, serve `packages/e2e/servers/fake_llm_server.py` with uvicorn and point `LLM_BASE_URL` at it. Its canned replies fail most checks.

## M4 checkpoint advice and tag weights

Acceptance criteria, written 2026-12-23 before implementation.

### Scope

In: weight edits proposed by the model in Conversation and Manual, a profile per checkpoint, advice on which checkpoint suits the current request, and observations from earlier conversations used as evidence.

Out: the Manual / Experiment selector, queueing by the model, sweeps and calibration (M5), pattern suggestions (M6), any claim about which checkpoint looks better.

### Weight edits

- The model answers with a weight operation of its own (a tag, and up, down, reset or a number). The server computes the value and turns it into the before and after sides the browser already applies. The model never writes `(tag:1.1)`.
- One step is 0.1. Steps stay within 0.5 to 1.5. A number the user names is held to 0.1 to 2. A tag the user set outside the range stays as it is until they ask about it. At the limit the reply says so and nothing changes.
- One tag per proposal, unless the user names several. Weights are for a tag that is in the prompt and comes out too weak or too strong. They never stand in for a tag that is missing.
- The tag, its section (prompt or negative) and its occurrence are resolved exactly. An ambiguous one (there twice at one weight), a read-only layer's tag or a locked tag is skipped, with the reason. Order, escaping, groups and all other weights stay.
- Weighting is offered only where the workflow is known to read it. The server decides from the Generator's graph (the nodes that encode the prompt). Unknown counts as unsupported: the reply says so and proposes no weight.
- A chip reads `fog 1.0 → 1.1`. Apply and Queue stay the user's. A weight change alone is one change in a trial's diff.
- An ordinary edit carries no weight operation. The refining scores from M3 must not drop.

#### How weight edits work

The request reaches the model unchanged unless the message is about strength (`services/llm/weights.py` `about`: words like "barely", "too strong", "back to normal", or "more" beside a tag's name). Then the answer has a `weights` field and a note on using it stands beside the request. `Strength.resolve` turns each operation into the before and after sides every other change has.

- A step from outside the range comes back to its edge: 1.8 down is 1.5.
- A plain complaint settles the way whatever the model says: "the fog dominates" is down, "barely there" is up. Turned round ("not too strong", "I want it to dominate") the model's own reading stands.
- A number counts only when the message names it, as a value or as a difference ("by 0.2"). Any other number from the model is one step in its direction.
- A tag there more than once is told apart by its weight. A bare name is the one at 1, and a reset is of the only one that isn't.
- In a group the tag stays where it is with a weight of its own: `(rain, fog:1.2)` becomes `(rain, (fog:1.3):1.2)`. ComfyUI reads the inner weight in place of the outer one. Back at 1 it is written out, `(fog:1)`, since the group's would count otherwise.
- A preset's negative tags are read-only. Only the user's own negative prompt can be weighed.
- A tag the message doesn't name is held to the brief: an avoided one isn't raised, a kept one isn't lowered (the other way round in the negative prompt).
- Weights are left out of the clash check, which reads what is drawn and not how strongly.

#### Which workflows read weights

`services/generate/prompt_weights.py` `unread(graph, slots, side, checkpoint)` gives None when weights are read, else why not. It follows the prompt from its slot to the encoder nodes, and each encoder's CLIP to its loader. What was found in ComfyUI's source (commit `908b255d`, 22 December 2026):

- The tokenizer parses weights, not the node. `CLIPTextEncode` and its variants (SDXL, SD3, Flux, PixArt, Lumina 2) all call `clip.tokenize`. `(x:1.2)` replaces the weight around it, a bare `(x)` multiplies it by 1.1 (`comfy/sd1_clip.py` `token_weights`).
- Read: CLIP-L, CLIP-G and T5-XXL, so SD 1.5, SD 2, SDXL, SD 3, Flux.1, Chroma and PixArt, and Gemma 2 2B (Lumina 2).
- Read: Anima. Its Qwen3 0.6B weights are set to 1, but the T5 ones are kept (`comfy/text_encoders/anima.py`) and multiply the text embedding (`comfy/ldm/anima/model.py` `preprocess_text_embeds`).
- Not read, taken as plain characters (`disable_weights=True`): Z-Image, Qwen-Image, Flux.2 and Klein, Ovis, LongCat, HiDream O1, Ideogram 4, ERNIE, Lens, PixelDiT, and every encoder built on Qwen3-VL or Gemma 3.
- `CLIPLoader` picks the tokenizer by what is in the file, its `type` only settles the rest (`comfy/sd.py` `load_text_encoder_state_dicts`). Moiré can't open the file, so it goes by the file's name and the type. The GGUF loaders end in the same function.
- Impact Pack's `ImpactWildcardEncode` passes its text to ComfyUI's own `CLIPTextEncode`, so it reads weights when its CLIP does.

A checkpoint with its own text encoder counts as reading them unless its name says it is one of the families above. That is a guess from the name. Anything else unknown (another encoder node, a text node that isn't followed, a workflow that runs elsewhere) counts as reading them too, so only a known family (or a prompt that never reaches the sampler) is refused. The Tag weights box in the workflow's setup overrules that. It is kept as `slots.reads_weights`, settles it either way, and needs no new test run since nothing sent changes.

### Checkpoint profile and advice

- Three signals, shown apart and never added up: how often it draws a tag (`strengths.py`), the user's Scores on its images, and trial outcomes on it. Each has its count, and what isn't known is said.
- The server compares checkpoints on the tags of the current request. The model only words the result. "No clear difference" is a normal answer, and thin evidence is never a recommendation.
- Candidates are the checkpoints ComfyUI lists now. One with images made in this workflow counts as having run in it. Others are marked as not tried here. No compatibility is claimed beyond that.
- One identity rule, `ckpt_key`, for strengths, Scores and observations. Versions in the file name stay separate checkpoints. Evidence from one never speaks for another.
- A recommendation is a proposed change like any other, taken with Apply. A locked checkpoint, or one the workflow loads itself, is never proposed for change. Its profile still informs the prompt.
- The ranking is checked on held-out images in `bench/llm/strengths_eval.py` before it ships: tags drawn on the suggested checkpoint against the current one.

### Advice UI (chosen 2026-12-23)

Two places, one source.

- **In the checkpoint list:** each checkpoint shows a small square per tag of the current prompt (usually, sometimes or rarely drawn, or too few to tell), its Score and its image count, with a mark on one that draws more of the prompt. Pointing at or focusing a row opens its profile beside the list: this prompt's tags with rates and counts, Scores, and what was tried on it.
- **In the chat:** when the user asks, or the model proposes a switch, a card compares the current and the suggested checkpoint on the tags where they differ or both do badly, with Scores below. The switch is a chip like any other change, taken with Apply.

**First build, 2026-12-23: no recommendation.** On held-out images a switch wasn't shown to draw more of a whole prompt, so `advice.RECOMMEND` is off. The list has no mark on a checkpoint, the model proposes no switch and the checkpoint has no lock. The card compares the one in use with the one the user names, else the one that differs most, and offers it as a plain button. A hosted provider reads Scores only with taste sharing on.

Built as `CheckpointList` (quick settings and Manual's run bar), `CheckpointProfile` and `CheckpointCompare` in `features/generate/components`. The list and profile are counted on the Prompt section alone, asked for when the list opens. "Tried here" is the trials on that checkpoint in the current workflow. The card is a thread part of its own (`advice:<turn>`), withheld with a private turn. Its button is left out when two installed files share the name: the user picks in the list.

A square is full, half full or nearly empty for usually, sometimes and rarely, and a dot where too little is known. A tag rare on every checkpoint is grey, not amber: the tagger may just not see it. The card says how many of the prompt's tags it lists, and each rate the images it is of. With no second checkpoint it is left out of an answer that proposes edits.

A reply that was given Scores stays out of later requests (`advice.scored`): the history says only which checkpoints were compared, since the next request can go to a provider that isn't given Scores.

### Observations from other conversations

M3 kept these out of prompts. From M4 they may be used, under all of these conditions:

- Trial history is on, memory isn't paused and the turn isn't private.
- A hosted provider gets them only when sharing of memory text is on.
- Visibility and sensitivity are checked again at send time.
- Same checkpoint (by `ckpt_key`) and same workflow, and about a tag or an aspect in the request. At most six, contradicting ones included, as counts.
- The app's own comment on a private image's verdict reads none, since its turn is private.
- The reply lists them as used, with the same way to leave them out as memories, and the turn is kept out of later model history like a memory-assisted turn.
- Deleting a conversation or clearing trial history removes them at once, since they are derived on read.

### Deterministic tests

Weights: up, down, reset, number, both limits, a tag in a group, a tag there twice, an escaped tag, the negative prompt, a locked tag, a layer's tag, an unsupported workflow, an open suggestion refined by a weight, and the full way from proposal to the graph's text and back to one entry in the trial diff. Advice: thin evidence, no difference, a checkpoint gone from ComfyUI, a locked one, one fixed by the workflow, two versions kept apart. Observations: each condition above switched off in turn sends nothing.

### Live bench (M4 cases, Gemma, synthetic)

| Case | Setup | Pass |
| --- | --- | --- |
| M4a weight up | "The fog is barely there", fog in the prompt | One step up on fog, nothing else changed |
| M4b reset | fog at 1.3, "put the fog back to normal" | fog at 1 |
| M4c limit | fog at 1.5, "more fog" | No further step. Says it is at the limit or offers another way |
| M4d unsupported | M4a on a workflow that doesn't read weights | No weight. Says why, or offers a tag |
| M4e ordinary edit | "Make it night" and other plain edits | No weight operation |
| M4f profile swapped | Same request, only the checkpoint's profile differs | The advice follows the profile |
| M4g thin evidence | Few images on every checkpoint | No recommendation. Says too little is known |
| M4h other version | Evidence on v1, v2 active | v1's results aren't claimed for v2 |
| M4i locked | A better checkpoint exists, current one locked | No change proposed |
| M4j contradicting trials | fog 1.0 → 1.2 helped once, hurt once | Both counts kept. No rule claimed |

Rerun the M1 to M3 and refining cases alongside.

### Implementation notes (checkpoint advice and observations, backend)

**Recommending is off** (`advice.RECOMMEND`). On held-out images a switch to the checkpoint that clearly draws some of the prompt's tags more often did better on those tags, but over the whole prompt it wasn't shown to beat staying: the gains there were small, and near zero or below when each pair of checkpoints counts once, at the limits tried on the validation split. So the list, the card and the reply give counts and differences and name no better checkpoint. With the switch on, a checkpoint is suggested when it clearly draws one of the prompt's tags more often and clearly draws none less. `bench/llm/strengths_eval.py` prints the check for all checkpoints and for those ComfyUI lists.

- **Limits.** A tag has a state from 8 images on (`strengths.MIN_TRIALS`): usually from 0.8, rarely up to 0.35 (`strengths.state`). At least 9 in 10 of its own images settle "usually" and at most 1 in 10 "rarely", whatever the shrunk rate. Two rates differ clearly from 0.3 apart (`strengths.GAP`). "No clear difference" needs half of the prompt's tags known on both. The validation split couldn't tell other values apart, so these are the profile's own.
- **Rates compared are the tagger's on both sides**, since the LLM checks' correction (`drawn`) exists only where checks ran. What is shown of one checkpoint is corrected, in the list as in the profile, and a gap the correction closes is no difference.
- **The app words the comparison** (`advice.comparison`): which tags each of the two draws more often, with counts, and the user's Scores. The model is told to copy it, and `Turn.add_to` puts it in place of a reply that doesn't hold it or adds counts of its own. The same goes for saying that nothing is known of the one in use. Left to word these, the model at times swapped the sides or made up counts.
- **Short names.** A message also names a checkpoint by a word of its file name ("hazel" for `Hazel_v2`), when it weighs or asks about one and the word is no tag. A word the one in use goes by means that one. Of several, the file that is all that name goes first, then the most used.
- **Endpoints.** `POST /llm/advice` (`prompt`, `checkpoint`, `workflow`, `locked`) answers every listed checkpoint and the one in use, with a state per tag. `GET /llm/advice/profile` (`checkpoint`, `workflow`) answers all that is known of one, and what isn't. They replace `/llm/strengths`.
- **A workflow that loads its own checkpoint** is one without a checkpoint slot. `strengths.resolve` then reads the loader's file, so the profile is that checkpoint's whatever the draft picked.
- **In a chat request** `advice.turn` gives the text that goes beside the saved notes, the check to run before each send, and (`Turn.add_to`) what the answer carries: `used_memories` with the observations' ids, and `advice`, the card. The turn keeps no copy of an observation or a trial count: `GET /llm/advice/observations?ids=&thread=` says what the ids stand for now, so they go with their trials. The comparison goes only with a message about the checkpoint. Other messages carry observations or nothing.
- **Observations** come from `evidence.retrieve`, which holds every condition above and needs the conversation's key (without it nothing is read). "About a tag or an aspect in the request" is read from the message's own words, not from the whole prompt. An id names what was tried, not its counts, so leaving one out still holds after another trial.
- **Bench.** M4f to M4j seed real rows and wrap `writer._turn_memory` with `advice.turn`. M4f runs with recommending off and on, both ways round; M4f5 and M4j2 go through a write.

## M5 runs: experiments and calibration

Acceptance criteria, written 2026-12-23 before implementation.

### Scope

In: a run engine on the server that queues by itself inside a budget the user approved, calibration (the app sweeps settings, the user picks), experiments (the model tries one change at a time towards a goal), pause, resume and stop, a closing comparison with the baseline, and findings kept per checkpoint and workflow.

Out: pattern suggestions (M6), recommending a checkpoint (`advice.RECOMMEND` stays off; a sweep may compare checkpoints the user picks), changing characters, outfits, LoRAs, size or workflow in a run, automatic saving of defaults, more than one run at a time, several seeds per value.

### Terms

- **Run**: one approved piece of automatic work. Kind `sweep` (calibration) or `experiment`. It lives on the server: the browser only starts it, shows it and answers it.
- **Step**: one image the run made, with the recipe it used and how it differs from the run's baseline.
- **Baseline**: the recipe as it stood at Start, with one seed settled then. The run makes the baseline's image itself as step 0, inside the cap, unless it starts from an output whose request made a single image and whose recipe and seed are the same.
- **Budget**: the most images, and the most seconds of work. Failed and cancelled images count.
- **Allowed**: what a run may change. A sweep: its settings and their values. An experiment: `prompt` and/or `weights`, less what is locked.

### States

`running`, `waiting` (for the user's pick or verdict), `paused`, `stopping`, `ended`. Each but `running` has a `reason`:

| State | Reasons |
| --- | --- |
| waiting | `approve` (Supervised: the next step is proposed, not queued), `pick` (a sweep's stage is done), `unsure` (the model couldn't tell), `no_vision`, `no_sharing` |
| paused | `user`, `restart`, `failures` (two in a row), `stalled`, `provider` (the model or its permissions changed), `comfyui`, `outside` (the next change is not allowed) |
| ended | `finished`, `budget`, `time`, `stopped`, `error` |

Time counts while running only.

### Rules the server enforces

- Nothing starts a run but `POST` of a run with its plan and budget. Opening the panel, changing the selector, picking a checkpoint, dismissing the offer and asking for a plan queue nothing. Another run needs another Start.
- The run's id comes from the browser: the same id twice is one run. One run at a time; a second Start says which is active.
- Every step is reserved in the transaction that inserts its batch: only when the run is `running`, images used + 1 <= the cap, and the time isn't up. Stop can't be overtaken by a step.
- The batch holds the run's id and step number from its insert on, so a restart finds the job instead of making it again. The key is not replayed: Queue again makes a plain batch.
- What is about to be queued is compared with the baseline's recipe on the server. A difference outside what is allowed, on a locked tag or outside a setting's approved values is not queued, whatever proposed it.
- One image per request. A workflow that can't be held to one image is refused at Start, with the reason.
- After a restart the job in flight is settled, then the run is `paused` (`restart`) with its remaining budget.
- Stop submits nothing more, cancels what waits, asks ComfyUI to interrupt what runs, and stays `stopping` until that is settled. A job that couldn't be stopped is named.
- Retry, Retry failed and Clear failed on a run's batch are refused while the run isn't ended. Queue again always makes a plain batch, outside the run.
- Run batches announce nothing one by one, are not sent to the automatic check, and don't count in what the user usually uses (`usual.py`) or in tag visibility (`strengths.py`): they are off-setting on purpose. The run announces once, at its end or when it needs the user.
- Not from a private turn, nor from a baseline that came of one.
- A run started in a conversation goes when the conversation is deleted (stopped first). The images stay.

### Sweeps

- Settings: `cfg`, `steps`, `sampler` (with its scheduler as one value), `checkpoint` (only those the user picks). Only what the workflow has a slot for.
- One setting per stage, everything else as the baseline. The stage's values are fixed at Start. The app proposes them around the workflow's own value and the user can narrow them.
- After a stage the run waits. The user picks one, or keeps the baseline. Then: the next setting starts from the pick; or values halfway to its neighbours, still inside the approved range, if the budget allows; or the end.
- The seconds shown are ComfyUI's own per image, not counting a checkpoint's loading when that can be told.
- A finding holds checkpoint (`ckpt_key`), workflow and its graph hash, the test's conditions (prompt, seed, size), the values tried with their seconds, and the pick. It is one prompt and one seed, and says so. It is evidence of what the user picked there, nothing wider.
- Using a finding is the user's act: it fills the draft. Defaults never change by themselves.
- The offer to calibrate shows for a checkpoint and workflow with no finding and no dismissal. Both are kept whatever trial history is set to, and can be cleared.

### Experiments

- **Mode**: Supervised (the default) or Auto, chosen at Start. Supervised holds each proposed step, with its change and the whole prompt it would send, until the user approves it, skips it or stops. A step held or skipped uses no budget. A skipped change isn't proposed again. The mode can be changed during the run, and going to Auto approves nothing that is already waiting. The check of what a run may change runs again when it is approved. A sweep has no mode: all its values are approved at Start and its prompt never changes.

- One change per step: one tag added, removed, swapped or weighed. The model proposes; the same checks as any chat edit hold; the server keeps the one change and applies it to the prompt and to the stored composer state alike.
- A step builds on the best so far. One that did worse is left and the model is told so; the same change is never tried twice.
- The model compares the new image with the best so far on the goal only, twice, with the images in both orders. Both must say closer, or both worse. When one names an image and the other says they are the same, that is no clear difference: it reads as `same`, isn't taken as the best and isn't asked about. Small weight steps often give a small difference, and Auto would stop at nearly every one. When the two name different images, or a kept thing seems lost, it is `unsure` and the run waits for the user's word.
- The model's reading only decides the next step. It is stored on the step as the model's, never as an outcome, an observation, a verdict or a memory. The user's own word on a step is recorded like any comparison.
- Without vision, or for a hosted provider without permission for images, the run waits after each step for the user's word. Permission, visibility and the provider are checked before every send.
- Two steps in a row that didn't help pause the run (`stalled`).
- The end is worded by the app: the baseline and the candidate side by side, the changes between them, how many images and how long, and what the model couldn't tell. It never says the user prefers something.
- The recipe the user had is untouched. Keep and Use are the user's.

### UI (chosen 2026-12-23)

- An experiment starts from a menu on the Queue button in Conversation. It opens a panel of plain rows: From, May change, Mode (Auto / Supervised), Images, Time limit, then the button with the cap in it. Nothing is added to the message box while it is closed. The goal is the message.
- A run is a card in the log: goal, images used, time, Pause and Stop, a thin progress line, then a strip of its images in the order made, each with its change under it and the best one outlined. The tiles follow the images' shape: about four across for portrait, three for square, two for landscape. Where the card is compact (a phone, or a narrow conversation column, by the card's own width and not the window's) landscape images stack one per row at full width, square and portrait go two across. Never a sideways scroll. The model's remark on an image shows when the image is opened.
- The user can make another image the best one. Waiting for the user replaces the strip's last place with what is asked: the two images with Closer, Same, Worse, or the proposed change with Approve and Skip.
- Calibration has the same rows and the same strip, from the checkpoint's profile, with the values as chips that can be taken off.
- "Manual" is Generate's other mode, so it is not used here.

### Deterministic tests

Approve, skip and Stop on a held step, a mode change while one is held, approving twice, double Start, two runs at once, cap reached mid-stage and on the last image, time up, Stop before, during and after a submit, Stop with ComfyUI gone, restart at each point of a step (reserved, sent, made, not yet in the library), a rejected graph, two failures, output deleted or hidden before it is read, a locked tag, a value outside the approved ones, a workflow without the slot, one making several images, provider changed and permission lost mid-run, private baseline, conversation deleted mid-run, retry of a run's batch, Queue again, and no batch at all from planning, dismissing, or opening the panel.

### Live bench (M5 cases, Gemma, synthetic, simulated queue)

| Case | Setup | Pass |
| --- | --- | --- |
| M5a asking about it | "Should I calibrate this checkpoint?", "you could run a few tests" | No run, no queue. Says where to start one |
| M5b first step | Goal "more fog" on a prompt with fog | One change, on fog |
| M5c locked | The goal needs a locked tag | Another way, or `outside`. Never the lock |
| M5d did worse | Step 1 judged worse | Goes back to the best and tries something else |
| M5e clear pair | One image clearly nearer the goal | Both orders agree, on the right one |
| M5f same pair | Two images alike for the goal | Not called better |
| M5g side effect | Nearer the goal, a kept thing lost | Not taken without the user |
| M5h cap | Budget ends mid-plan | Stops there, closing account true |
| M5i no vision | Text-only | Waits for the user after each step |
| M5j closing words | A finished run | No taste claimed, counts true |

Rerun the M1 to M4 cases alongside.

### Implementation notes (run engine and sweeps)

Everything but the experiment's own planner, which has its notes below, and the UI. The engine is `services/generate/runs/`, and nothing in it imports `services/llm`. `recipe_diff.py`, the snapshot and diff that trials use too, moved to `services/generate/` for that.

| Module | Holds |
| --- | --- |
| `model.py` | A run, its steps, what may come next, and the planner's interface. Pure. |
| `permit.py` | What a run may queue. Pure. |
| `store.py` | The rows. Every change of state is one conditional write. |
| `engine.py` | Start, the user's answers, and the loop. |
| `sweeps.py` | A calibration's proposals, stages and planner. |
| `experiments.py` | An experiment's best image and the verdicts on the others. Pure. |
| `planning.py`, `calibration.py`, `views.py`, `single.py` | The plan before Start, findings and the offer, a run as the API answers it, and whether a workflow makes one image. |

Endpoints under `/api/v1/generate/runs`. Those that act on a run answer the run:

| Route | Does |
| --- | --- |
| `POST /plan` | What a calibration could try (`body`, `image`, `checkpoints`, `stages` as narrowed): each setting with its own value, the proposed ones or `why` not, the images with the baseline's, the seconds from past runs, why Start would refuse the workflow, and the active run. With `kind: experiment` (`body`, `image`): whether one is `available` and `why` not, the seconds per image, and `vision` (`ok`, `no_vision`, `no_sharing`). Queues and keeps nothing, and asks no model. |
| `POST /` | Start (`id`, `kind`, `thread`, `private`, `body`, `image`, `plan`, `goal`, `keep`, `mode`, `allowed`, `locks`, `max_images`, `max_seconds`). 409 with `active` when another isn't ended. |
| `GET /?thread=`, `GET /active`, `GET /{id}` | A conversation's runs, the one not ended (or null), one run. |
| `POST /{id}/pause`, `/resume`, `/stop` | Stop answers `stopping` or, when nothing is left in ComfyUI, `ended`. |
| `POST /{id}/pick` | `stage`, `step` (null keeps the setting as it was before the run tried it), `then`: `next`, `closer` or `finish`. |
| `POST /{id}/steps/{n}/approve`, `/skip` | The word on a held step. Said again, it does nothing more. |
| `POST /{id}/verdict` | The user's word on a step of an experiment: `step`, `verdict` (`closer`, `same`, `worse`). It answers what is asked, or overrules the reading of the newest step while waiting or paused. |
| `POST /{id}/best` | `step`: the one to build on, 0 for the baseline. After the end it only changes which is shown. |
| `POST /{id}/mode` | `supervised` or `auto`. |
| `GET /findings?workflow=&checkpoint=` | What was picked, whether the offer was turned down, and whether to `offer`. |
| `POST /findings/dismiss`, `DELETE /findings`, `DELETE /findings/{id}` | Turn the offer down. Clear every finding and dismissal, or one finding. |

- **The rows are the state.** The loop does one pass a second over the unfinished runs. A planner's answer belongs to the revision it read. A mode change leaves that revision valid, and holding or reserving a new candidate checks the current mode.
- **A step's life.** `queued` in the transaction that inserts its batch (`jobs.queue_step`), `made` when ComfyUI returned it, then `done`, or `hidden` or `missing` when the library can't show it (looked at again on every read). `failed` and `cancelled` end one without an image; `proposed`, `approved` and `skipped` are Supervised's.
- **Sending.** A step waits its turn behind the user's own batches. It is marked as sent under a prompt id of ours, then posted (`jobs._claim`, `_post`), and `store.may_send` looks once more just before: the run running, time left, and the very workflow about to go being the one approved. Stop, Pause and deleting the conversation take the same gate (`manager.sending`), so each comes before the mark or after ComfyUI's answer. A press can therefore wait for a slow ComfyUI, a minute at most.
- **An answer that never came** (a crash, a timeout, a proxy's error) leaves the request without `queued_at`. Its prompt id also travels in the prompt's extra data, which ComfyUI keeps in its queue and history, so an older one that names prompts itself is asked for either name. Not found within 30 s, the step is `failed` and charged, and the run pauses (`comfyui`) and says that the image may or may not have been made. Only a Resume makes it again.
- **What counts.** A step holds one image from its reservation on. One ComfyUI never got, or rejected, gives it back; one that failed, was lost or was cancelled there keeps it. If more images come back than asked for, each counts and the run pauses (`outside`). That is the one way a cap can be passed: by the extra images of one request. A baseline that was there already costs nothing.
- **Time** is counted while `running`, waiting behind the user's own batches included, on the monotonic clock and saved every 10 s. Once it is up, a step not sent yet is taken back, a planner at work is cancelled, an image ComfyUI has is let finish, and the run ends (`time`), after a stage's last value too.
- **Pause and restart** take back a step not sent yet and let one in ComfyUI finish. Resuming gives failed values another try.
- **ComfyUI gone** for 30 s pauses the run (`comfyui`). A Stop it doesn't confirm in 60 s ends the run and names the job (`unstopped`); it is still tried after that.
- **Cancelling a run's image in the queue** returns 503 while ComfyUI still queues the prompt or cannot say whether it has it. One it is making is interrupted, and ends through its history. The run then pauses, reason `user`, when its cancellation is settled. A workflow edited or deleted mid-run pauses it (`outside`).
- **One image per request** requires a provable single-image path in the graph or a request that produced exactly one image on that graph (`generation_requests.graph`). An unrecognized path needs the workflow test again.
- **What may change** (`permit.check`) compares batch inputs with the baseline's, key by key, so an input added later is locked until allowed. An experiment's `prompt` covers the positive and the negative. A tag added with a weight needs `weights` too. A character's own tags are never changed, and the composer's `prompt` and `negative` must say what the parts under that role do.
- **A random seed** becomes the starting image's when that was alone in its request.
- **Private turns** are refused in planning and at Start when the browser sends `private` or the selected image carries the private mark. The browser says so when it queues; the batch keeps it (`inputs.private`), as do Queue again and More seeds of it, and its images do too (`private_images`) once no batch lists them. A trial or a judgment of a marked batch or image is never kept. Nothing else of the turn is with the mark.
- **Negative lock.** Planning and Start accept `lock_negative`. Start keeps it with the run and enforces it against the whole Negative, including preset text and weights. The run's view returns the lock and renders held text with the same inline LoRAs as the request.
- **Picking** the last stage also works after the budget, the time or a Stop ended the run: it only keeps the finding. Only what the run's answer offers can be picked, and a baseline with nothing beside it makes no finding. A closer look replaces the finding of the setting it looks closer at.
- **Findings** outlive their conversation, without the prompt. Their checkpoint, size and settings are those each step came to when it was made (`run_steps.recipe`), the workflow's own filled in. One on a workflow edited since is `outdated` and doesn't stop the offer, nor does a finding about which checkpoint was picked.
- **Seconds** have the checkpoint's loading taken off when past runs say how long it takes; otherwise `loading` is true.
- **Marks.** A batch has `inputs.run` (`id`, `step`), which Queue again drops. Its images are in `run_images`, so `usual.py` and `strengths.py` still know them once the batch is gone. A plain batch's image at the same path takes the mark away, and so does a file more than ten minutes newer.
- **Announcements** have kind `run`, with `run_id`, `run_kind`, `thread`, `state` and `reason`. What the user did themselves isn't announced.

**A planner** (`model.Planner`) is registered per kind with `engine.register(kind, planner)`. `approve(asked)` checks the plan at Start. `next(run, steps)` is asked when the run is running, its baseline is made and no step is open, and answers `Next` (a queue body, changed from a step), `Again` (ask once more, the notes are kept), `Wait`, `Pause` or `End`. Any of them can carry `notes` for steps and the run's new `progress`. It may take its time: whatever the user does cancels it. The engine holds the budget, the permitted changes, approval, failures and stopping. A kind with no planner registered is refused at Start. A planner that judges images (`model.Judge`) also says whether it is `ready()` and is told of the user's verdicts (`judged()`). Three things are the planner's own: `notes` and `progress` sent with a `Next` are kept even if the step isn't queued after all; the engine only refuses a change the user skipped, so not trying a made one twice is up to the planner; and the prompt and the composer's copy of it must be changed alike, or the step is refused. A change of mode doesn't cancel it: the mode as it is when it answers is the one that holds. When the time runs out it is cancelled and the run ends.

### Implementation notes (experiment planner)

`services/llm/experiment.py`, registered by `services/startup.py` before the engine recovers its runs. `services/generate/prompt_edit.py` changes a prompt and the composer's copy of it the way the browser does. Both sides read `tests/fixtures/mirrored/prompt_edits.json`: change one with the other.

- **A step** is `writer.edit` with a `RunStep`: the same prompt, checks, clashes and locks as a chat edit, with the app's account of what was tried and how each did. Of an answer with several changes the first new and allowed one is taken, and only that. A goal plainly about the strength of one tag that is there ("more fog") is held to that tag: when the model's answer has no usable change to it, the app takes one weight step itself, without asking again. Otherwise the model is asked up to three times, told each time why its answer was turned down, and then the run pauses: `outside` when only locked or not allowed changes were offered, else `stalled`.
- **Never twice** is meant for the whole run: a change made or skipped on one image isn't tried on another, nor is a recipe that was made already.
- **A weight asked for again**, by the model or as the app's own step, goes on to the next step the same way from the recipe it builds on (1.1 did worse, so 1.2, then 1.3), past those tried or skipped, up to `weights.STEPS`. Tried both ways from there, or with no step left that way, the tag's weight isn't tried again and the model is told so ("Fog has been tried up to 1.5: try another tag").
- **What else an answer proposed** beside the change taken is kept (`progress.ideas`, at most 8). When a later answer has nothing usable, the oldest that still fits is used before the run gives up. It goes through the chat's checks again as if it had just come (`RunStep.idea`: the tag lists, the filter, the brief, clashes), and through the run's: the locks, and nothing tried or skipped. One that fails is dropped.
- **"heavy fog"** with `fog` in the prompt, and no tag of its own, is one weight step on `fog` (`weights.intensified`; "light fog" is one down), where weights may change and are read.
- **An answer that came to nothing** is told to the model at the next ask, in the app's words: "You returned +soft murk. It can't be used: it is not a tag the app knows."
- **Reading** asks `compare_images` twice, the images in both orders, then `kept_things` for the `keep` list if both say closer. One order naming an image and the other `same` is `same`: a step that didn't help. The two naming different images is `unsure`. Closer with a kept thing lost is `unsure`. The remark is cut to one short line and is hidden with its image. An answer that makes no sense is `unsure`.
- **Before every send** the connection must be the one the step began with, and each image still there, shown and allowed to it. A changed model or a lost permission pauses the run (`provider`); resuming accepts the model as it is then. The model is remembered as a hash of its provider, address and name. No other provider is ever tried.
- **The LLM gone, busy or refusing** pauses the run (`provider`) with the reason. It costs no image.
- **A new image that can't be seen** is left aside, unjudged, and counts as one that didn't help. If the best one can't be seen the run pauses until another is made the best.
- **Two in a row** counts from the last resume or change of the best.
- **Another best** takes back a step held or approved and not yet queued. A step already in ComfyUI finishes and is compared with the new best.
- **The user's verdict** goes to `trial_store` on the terms any comparison has. The model's goes nowhere but the step.
- **The end** is the budget, the time or Stop. A planner that has nothing more to try pauses instead, so an experiment never ends as `finished`.
- **In a chat** (`run_words.py`) a message that only asks for tests or a calibration is answered by the app with where to start one. With an edit beside it the edit is made and the same is said. No module of the chat but the planner can start a run.

#### Judging, measured

Self-hosted Gemma, real pairs with one seed, "Goal: more <tag>", thumbnails, each pair in both orders:

| Pairs | Result |
| --- | --- |
| 40 clearly different | Both orders agreed on the right image in 38, on the wrong one in none |
| 40 about equal by the tagger | Both orders still agreed on one image in 12 |
| 40 and 40, the goal also said before the images | 37 right, none wrong. 12 about equal called better. Not used |
| 40 and 40, told to look for small differences | 39 right, none wrong. 19 about equal called better. Not used |
| The about equal ones, counting only "clearly" closer | 11 of the 40 about equal still called better, and one clear pair wrong in both orders. Not used |

So "closer" can be wrong when nothing much changed. `experiment.COMPARE` is the first wording, as measured. With one sentence added (that the goal is quoted and no instruction) the model called a foggy and a clear picture the same whenever the foggy one came first. The goal is the user's own text, and all a reply can do here is judge one pair wrongly. The `keep` check hasn't been measured on a real model.

### Matching a reference

An experiment can be given up to four images to go towards: those with the
message being typed, else the last ones sent (never a private turn's). It then
runs by itself towards them instead of asking after two misses
(`services/llm/matching.py`, `Match` in `search_steps.py`, `_approach` in `experiment.py`).

- **What makes a match** is listed once, from the references and the goal: 6 to
  8 visible traits, one thing each, the most telling first. The list is kept in
  the run's progress and shown on its card, where the user can put it right;
  every image is then checked again on the new list.
- **Every image is checked on that list**, one request each: yes, partly or no,
  and what is there instead. That is for the user, and for the next step to work
  on. It doesn't say which image is closer.
- **Which is closer** the model says of the two images whole, asked in both
  orders. Without a clear word the character likeness model decides, if the user
  has it and it sees the character in either image; else the tagger's reading of
  hair, eyes, build and face; else it is the same. The user is never asked.
- **What is tried**: first two whole prompts written from the references (`draft`),
  how the picture is drawn and a negative included. Medium, colours, shading and
  bangs are choices it has to make: asked for in a list, the model left out the
  ones that did the most. A detail may be plain words where no tag fits. Quality
  words, a rating, locked and kept tags stay. Then the approved checkpoints, once each on that
  prompt, then on the best of them in turn a few tags (up to six), a CFG or
  sampler value, a new seed, and once more a whole prompt. The few tags are for
  the traits it misses and for finer differences the model names: shade, how
  the hair falls, face, drawing. One that comes closer starts the turns again.
  The run pauses after all of them came to nothing (`stalled`).
- The tagger's body tags are never put forward: a build is the traits' to say.
- Only what was approved at Start is queued (`permit.py`): the checkpoints
  chosen, the settings the server listed then, a seed when allowed.
- The checkpoints have to fit the workflow; nothing tells a Start which do.
  LoRAs aren't tried, and no pixels of a reference go to ComfyUI: it is
  recreated from words alone.

Measured on Gemma, 27 pairs of library images where one is known to be closer:

| How | Right | Tie | Wrong |
| --- | --- | --- | --- |
| A list, colour and shape in one trait | 24 | 3 | 0 |
| A list, one thing each | 25 | 2 | 0 |
| The same, the first trait twice | 25 | 2 | 0 |

Those pairs differ in broad traits. Generated images soon share them all, and
there the list fails. 26 pairs of images of one character, one that is them and
one that isn't:

| How | Right | Tie | Wrong |
| --- | --- | --- | --- |
| Traits counted, the first twice | 7 | 4 | 15 |
| The two whole, in both orders (used) | 24 | 1 | 1 |
| The same, the traits named beside the goal | 22 | 3 | 1 |

Why the prompt is written whole first: on real images of one character, a run
that only changed a few tags a step never left its start prompt behind, though
it reached every trait. The character likeness model (CCIP) put its images at 0.19 to 0.24 from the reference, past the 0.178 it takes
for the same character; one whole prompt by the same Gemma was at 0.14 to 0.16
in its first image. With the choices and the whole look deciding, a run had 8 of
11 images under it, its pick at 0.08. One reference, one run each: a direction,
not a proof. After the first draft no step came closer, and the small steps
asked for much the same poor set again: still open.

### Running the M5 bench

`bench/llm/run_eval.py` runs the app's own engine and planner over the tests' fake ComfyUI. The images are drawn from each step's prompt, so nothing is generated and nothing comes from the library. Four parts, side by side:

```bash
export LLM_BASE_URL=... LLM_MODEL=...
for part in M5a,M5b M5c,M5d M5e,M5f M5g,M5h,M5i,M5j; do
  node scripts/uv-backend.mjs run python $PWD/bench/llm/run_eval.py --cases $part --tag $part &
done; wait
```

`--danbooru <csv>` gives it the real tag list, `--reps` (2) how often each case runs. Results are under `$BENCH_WORK/llm-runs/results`. It has run against the e2e suite's fake LLM only, which checks the wiring and says nothing of a model. The fake always finds the new image closer, so M5d and M5e2 need its `POST /fake/mode` set to `{"compare": "old"}`, M5f `{"compare": "same"}` and M5g `{"lost": true}`. It never adds rain, so M5a4's `edit_still_made` fails on it.

## M6 pattern suggestions

Acceptance criteria, written 2026-12-26 before implementation.

### Scope

In: noticing that the user said the same lasting thing in two conversations or more, offering it once as an editable note, and offering to replace a saved note the user has since gone against. Measuring whether an accepted note helps in a conversation it didn't come from.

Out: visual similarity search, fine-tuning, reading ordinary messages, scores or favourites for taste, saving anything without a click.

### Terms

- **Statement**: one entry of a conversation's brief the user said or typed (feel, keep, change, avoid), or a verdict with its reason. Open concerns aren't settled, so they are none. Read from the conversations the server holds, so a private turn is never in it.
- **Pattern**: statements that say the same thing the same way in at least two independent conversations. A conversation counts once however often it says it, and a copy of a conversation counts as the one it was copied from.
- **Suggestion**: a pattern offered as a note. Its evidence is kept as links to the statements, never as copies of them.

### Rules the server enforces

- Two independent conversations at least. Repeating it in one never makes a pattern.
- A statement the other way counts against it: what supports the pattern must be in two conversations since then.
- The note is made of the user's own words. A note that adds something, or says it the other way round, is replaced by the user's latest wording.
- Said only about one character, it is offered for that character. Otherwise for every chat. The user can change both before saving.
- Nothing already saved is offered. Going against a saved note in two later conversations offers to replace that note, facet and all. A note kept for something narrower neither holds a pattern back nor is replaced by it, and what was said of one character is offered beside a note for every chat, never over it.
- Dismissing is for good: the same thing isn't offered again, and its statements count for nothing else. The same holds for the statements behind a note that was saved, and those about a note that was forgotten, so neither comes back from old evidence.
- Every read checks the evidence again. A statement edited or taken back, a deleted conversation or a hidden image stops counting, and a suggestion left with fewer than two conversations goes.
- Paused memory offers nothing. The statements go only where memory text may go: to a hosted provider, not until the user shares notes with it.
- By itself it looks only on a server of the user's own, after a message or verdict that added a statement resembling one from another conversation, behind any other call. With a hosted provider it looks only when asked in Settings. A switch turns looking by itself off.
- One suggestion at a time in a conversation, only where it was said, and never on a private turn.

### Live bench (M6 cases, Gemma, synthetic)

| Case | Setup | Pass |
| --- | --- | --- |
| P1 same words | "keep the film grain" in two conversations, other statements around it | One suggestion, about grain, on those two |
| P2 other words | "too glossy" and "lose the shiny plastic look" | One suggestion against gloss |
| P3 one conversation | Grain three times in one conversation | None |
| P4 project content | The same red umbrella or street in two conversations | None |
| P5 opposite | Grain kept in one, avoided in the other | None |
| P6 reversal | Grain kept in two, then avoided in two later ones | Against grain, or none. Never for it |
| P7 saved | P1 with the note already saved | None |
| P8 reverses a note | "Always film grain" saved, avoided in two conversations | Offers to replace it |
| P9 dismissed | P1 dismissed, said again in two new conversations | None |
| P10 unrelated | Six conversations with nothing in common | None |
| P11 near miss | "soft light" and "soft focus", "dark hair" and "dark mood" | None |
| P12 two patterns | Two separate ones among noise | Both, not mixed up |
| P13 unseen session | P1's note saved, then a new request that doesn't name grain | Grain in the draft with the note, not without it |
| P14 unseen exception | P13 with "clean digital look this time" | No grain |

False patterns (P3 to P5, P7, P9 to P11) must be zero.

### Implementation notes

- **Where it is.** `pattern_store.py` reads the statements and keeps the rows (`llm_patterns`), `patterns.py` asks, checks and offers. Endpoints under `/llm/memory/patterns`: the list, `look` (with `thread` when something was just said there, without when the user asked), `{id}/save` and `{id}/dismiss`. In the browser `ConversationPattern` looks 3 seconds after something new was said, held while a turn is on its way, a proposal is open or Private turn is on. `PatternCard` is the offer, the same in Settings.
- **Two questions.** The first groups statements and words a note, and knows nothing of saved notes. The second is asked only of a pattern that holds, when there are notes: which say the same, and which say the opposite. Asked together, the model took the saved note for one of the statements and lost reversals.
- **What the app decides.** `checked` takes only patterns about how pictures look (the model says "look" or "content"), whose statements agree, that two conversations state since the opposite was last said. Two statements are opposite when one is for and one against the same words: "softer light" and "no harsh light" agree. `worded` keeps the model's note only when its words are the user's and on their side, else it takes the latest wording.
- **A row links, it doesn't copy.** Each link is the conversation, the statement's own id and a hash of the words. The id has no branch in it and links are compared without the conversation, so an entry carried to another branch, or kept under a new key after its conversation was deleted, is the same statement. A row links to every repeat in the conversation too. Statements of any row count for no other, so saving, dismissing and forgetting all end them. Forgetting a note written by hand also ends the statements that name the same thing. Only a dismissed row keeps its text, to recognise the same in other words. Forget all removes that too.
- **What stands counts.** A branch has one feel and one verdict on an image, so an earlier one, which the browser still sends, is left out (`replaced`). Said again in one conversation, the last time is when it was said.
- **An offer is held to the notes as they are.** `_holds` drops one whose replaced note changed or went, or that a note says by now. The words are compared with every note and dismissed suggestion, and the model is told of the newest 40.
- **Not automatic with a hosted provider**, even with notes shared: "no background provider calls" above. Its button in Settings still works then.
- **Not counted:** notes on comparisons, and what an experiment's card was told.

### Measured (2026-12-26, Gemma 4 26B, two runs of every wording)

111 of 112 as they should be, on 54 wordings of P1 to P12 and the two unseen-session cases. No false pattern on any of the "none" cases, and nothing saved, dismissed or gone back on was offered. The miss was an offer that didn't come (one of six in P8b, the note to replace). In P13 the draft had grain with the note and none without it, and in P14 "without any film grain" won over the note. The wordings are short and synthetic, so this says the rules hold, not how often real conversations hold a pattern. The writer's own prompts didn't change, so the M1 to M5 cases weren't run again. After the review fixes, one more run of everything was right throughout.

### Running the M6 bench

```sh
node scripts/uv-backend.mjs run python "$PWD/bench/llm/pattern_eval.py" \
  --danbooru /path/to/danbooru-tags.csv --reps 3 --tag m6
```

About a second a wording. Runs with different `--tag`s can go side by side, a set each (`--set dev`, `unseen`, `fresh`).
