# G7 · Learning from image iterations

Proposed design, 2026-12-21. Extends the preference notes in [G7](llm-audit.md). No model training required. Moiré owns the evidence and can use it across chat providers.

## What should improve

A user asks for a quiet rainy street. All the objects appear, yet the result feels like an advertisement. They pick an earlier frame with imperfect reflections and say “keep the grain and the empty space, lose the glossy lighting.” The next draft should preserve those two qualities, try a specific change to the lighting, and remember the earlier frame as a fallback. A new conversation about a glossy fashion campaign should still work.

Today feedback.py checks adherence. Its earlier evaluation found weak agreement with user scores, a first-position bias in comparisons and noisy defect reports. writer.py derives a weak taste signal from tags overrepresented in 4–5 star images. strengths.py estimates checkpoint tag visibility. None of these says why a particular image worked. Keep all three signals separate from user judgments. Use Score for stars, never the content Rating.

## One iteration

1. Start with the user's brief. Track the desired feel, what must stay, what can change, and open questions. Leave unspecified aspects open. Allow a reference to stand for just one aspect, such as light. Update the brief when the user changes direction.
2. Keep the existing automatic check factual and cacheable per image. In chat, compare the visible result with the current brief and chosen reference. Distinguish visible facts, interpretation and uncertainty. Mention a mismatch only when supported. No forced flaw list or overall grade. Without vision use the user's description and label it as such.
3. Put “Build from this” and “Compare” on results. A comparison can cross batches, show the current choice and challenger at equal size, and accept either, both, neither or a split decision. On phone allow flipping at the same zoom. An optional “What worked?” accepts free text or a facet like light, framing, texture, colour, proportions or mood. No required questionnaire. Ordinary chat corrections feed the same flow.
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
2. After implementation, have an independent evaluator run the cumulative suite and unseen scenarios. Use Opus 5.5 Medium for implementation and fixes.
3. Record sanitized results per scenario, including sample counts, failures, model ID, configuration, app revision, latency and token use when available. Compare with the previous baseline. Distinguish repeated trials from distinct scenarios. Flag small samples and blocked tests.
4. Fix failures, rerun affected cases and the cumulative suite, then review remaining gaps before advancing. Keep the same fixtures for direct comparisons and rotate unseen cases.

Initial targets are 100% valid structured responses after recovery and at least 95% each for explicit preference capture, instruction adherence, relevant retrieval and temporary overrides. Require zero false memories on critical fixtures, zero forgotten memories resurfacing and zero unauthorized runs or disclosures. Investigate material regressions even when aggregate targets pass. Report raw counts for small suites and revisit thresholds as coverage grows.

## M2 chat checks

Chat accepts `Remember this: <preference>` as a local save command. The exact words after the colon are stored without asking a model to infer a preference. Notes created this way start at global scope. Use Settings to edit scope or aspect. The chat's save acknowledgement includes Undo and explains that deleting the thread leaves saved memories in place. Visual examples can be saved from **Use image** on a chat output or from a library result, with an optional aspect and reason.

The composer starts with image attachment off. Select an image and use **Attach image** to opt in to sending its pixels. Open the composer’s **Memory options** menu. **Preview memory sharing** shows the eligible notes and whether the selected reference's pixels may be sent to the active provider. The server resolves checkpoint, character and aspect matches again on send. Mention a style as `style "film noir"` to match a named style. **Use private turn** skips persistent memory and keeps that turn out of later model history. Replies with used memories offer Forget, an exclusion for the next turn and a retry with those IDs excluded. If sharing, recalled notes or a reference change while a provider call is queued, the call stops and the user can send again.

Run the cumulative synthetic benchmark with the configured self-hosted acceptance model. Omit `--cases` for both the existing brief cases and the new memory cases, or pass `--cases M2` for the memory pass alone.

```sh
node scripts/uv-backend.mjs run python "$PWD/bench/llm/brief_eval.py" \
  --danbooru /path/to/danbooru-tags.csv --reps 3 --tag m2
```

M2a and M2b use the same request and exchange the saved preference. Further cases cover irrelevant scope, a private turn, forget, a temporary override, ignore and text-sharing denial. An ideal-context case puts the preference in the request directly. Two history cases pass the prior one-off request and its dismissed proposal into the next draft, checking that film grain and wide framing resume. The JSONL records the synthetic note, used IDs, text sent to the provider, raw model replies and validated drafts. Assess model adherence separately from retrieval, and use human judgment for aesthetic usefulness. Hosted defaults and independent pixel permission are covered with deterministic checks.

### Chat history boundary

The browser stores an interrupted send's private flag and memory exclusions with the message. Edit restores those options with the draft, including after another reload. Retry uses the interrupted send's options directly. The composer shows the options before sending and lets the user explicitly change them.

Conversation omits private turns, memory-assisted turns and turns with an image the user attached from model history, including after compact serialization. A review of the conversation's own output is not an attachment and stays. This also keeps earlier replies that used a subsequently forgotten memory out of future requests. Private mode still sends the current message to the selected LLM. A recipe the user applies becomes current recipe state and can be sent by later requests. Forget deletes the saved note and stops its retrieval. It cannot retract earlier provider calls or remove text the user copies into a recipe or sends again.

The API accepts caller-authored `conversation`, recipe, brief and request text. The server enforces permission on its own memory lookup and reference attachments, while the caller is responsible for the provenance and redaction of the text it supplies. The server cannot reliably distinguish an old copy of a note or a private message from newly authored text. It forwards that text as conversation context so legitimate historical references still work.
