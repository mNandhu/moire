# feature/llm review tracker

Status of every finding of the 2026-12-26 review (branch at 5cbc91ed). Details per ID in `catalogue.md`, themes and reasoning in `README.md`.

Legend: `[ ]` open, `[x]` done (commit hash), `[-]` dropped (reason). Tags: kind, severity, size S/M/L, leverage L1-5; *checked* = the coordinator confirmed it in the code or on the screen. Update the line in the same commit as the fix.

Fixes started 2026-12-27: P0 to P6 are done.

## Decisions needed first

- [x] **D1** Does turning on 'Check new images' allow sending those images to a hosted model? Recommended: yes, said in Settings, but never for a private batch. (B1.2) **Decided 2026-12-27:** Yes, and never for a private batch.
- [x] **D2** Does Pause memory also stop pictures the user attaches by hand? Recommended: no, attaching one is asking for it to be seen; Pause is about memory. (Q1.1) **Decided 2026-12-27:** No.
- [x] **D3** Is an OpenAI-compatible address outside the home network treated as hosted? Recommended: yes, unless the user says the server is theirs. (C.3) **Decided 2026-12-27:** No: the user typed the address themselves. README says where images and text go.
- [x] **D4** Should the assistant's search find private images when the model is local? Recommended: no, leave them out everywhere; a reply built on one is kept in a synced conversation. (B1.1) **Decided 2026-12-27:** Went with the recommendation (not answered).
- [x] **D5** Migrate character LoRA picks from v0.1.0 or drop the migration? 'No backwards compatibility' covers URLs and APIs; this is the user's own curation in a released version. Recommended: migrate. (R.1) **Decided 2026-12-27:** Went with the recommendation (not answered).
- [x] **D6** Uncalled routes and the memory revision history: delete, or was a screen planned? Recommended: delete. (Q1.14) **Decided 2026-12-27:** Going with the recommendation (not answered).
- [x] **D7** 'Missing' prompt parts are older than the branch: change them for prompts without a person? Recommended: yes. (U.5) **Decided 2026-12-27:** Going with the recommendation (not answered).

## P0. Privacy

Before `feature/llm` goes to `main`. A test that fails first for each.

- [x] **B1.1** The library search hands prompts of private images to a hosted model (bug, high, S, L5, *checked*) Fixed 2026-12-27.
- [x] **B1.2** Images are sent to a hosted provider with 'Sending images' off: Describe box and AI checks (bug, high, M, L5, *checked*) Fixed 2026-12-27. Pressing Check on a normal image still sends it to the model in use: pressing it is asking. A private one is refused on a hosted model.
- [x] **B2.1** A private batch's image has no private mark when its request ends cancelled or lost (bug, high, M, L5, *checked*) Fixed 2026-12-27. Left: a request cancelled while ComfyUI is unreachable is closed at once, and an image ComfyUI saves without metadata carries no mark.
- [-] **C.3** An OpenAI-compatible address on the internet counts as the user's own server (invariant, med, S, L4, *checked*) Dropped: see D3.
- [x] **B1.3** The library search gives a hosted model the user's Scores and taste with taste sharing off (bug, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **B2.2** Adding a library inside the output library drops the private mark and the batch link of its images (bug, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **Q1.1** Picture sharing is decided by two rules that disagree while memory is paused (drift, med, S, L4, *checked*; same as B1.9) Fixed 2026-12-27.
- [x] **U.4** A private turn looks almost the same as a normal one (ux, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **R.4** README still says nothing gets uploaded, though a hosted LLM receives images and prompts (drift, med, S, L4, *checked*) Fixed 2026-12-27.

## P1. Bugs and regressions

High and medium first. A test that fails first for each.

- [x] **B3.1** Two tabs: a reload puts one conversation's recipe in another's place (bug, high, M, L4, *checked*) Fixed 2026-12-27.
- [x] **R.1** Character LoRA picks made on main are dropped on upgrade, and the migration is marked done (regression, high, S, L5, *checked*; same as B2.3) Fixed 2026-12-27.
- [x] **B3.2** Retry drops the brief notes the message gave (bug, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **B3.5** Edit on a sent or interrupted message throws away what is in the message box (bug, med, S, L3, *checked*) Fixed 2026-12-27.
- [x] **B1.4** A null prompt in a chat answer becomes the tag 'none', or an unasked-for prompt (bug, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **U.1** Queue is off while a suggestion waits, and gives the wrong reason (bug, med, S, L5, *checked*) Fixed 2026-12-27.
- [x] **B3.4** A fix that takes a tag out of the negative is judged the wrong way round (bug, med, S, L3, *checked*) Fixed 2026-12-27.
- [x] **B1.5** Images made by runs count as the user's habits in the taste profile (bug, med, S, L3, *checked*) Fixed 2026-12-27.
- [x] **R.2** A LoRA only ever used on NoobAI is no longer sent with an Illustrious checkpoint (regression, med, S, L4) Fixed 2026-12-27.
- [x] **B2.4** LoRAs written in the prompt are left out of recipe comparisons (bug, med, S, L3, *checked*) Fixed 2026-12-27.
- [x] **B3.3** Model picker offers the old server's models after a connection is changed (bug, med, S, L3, *checked*) Fixed 2026-12-27.
- [x] **U.3** A calibration card's heading covers the page header when Generate is one column (bug, med, S, L4, *checked*) Fixed 2026-12-27.
- [x] **U.10** The thumbnail outlined in a batch isn't always the active image (ux, med, S, L3) Fixed 2026-12-27.
- [x] **Q1.9** usual.py names checkpoints by its own rule, which cuts a version off a name without a file extension (bug, low, S, L4; same as B2.5) Fixed 2026-12-27.
- [x] **Q1.20** The usual negative is read from images the sensitivity filter hides and quarantined ones (invariant, low, S, L2) Fixed 2026-12-27. Private batches and images are left out too.
- [x] **Q2.13** LoRA names in the recipe summary are cut by hand, wrong for backslash paths (bug, low, S, L2) Fixed 2026-12-27. runs.ts keeps its own longer list: `model_stem` not knowing .gguf and .sft would need a reprojection to change.
- [x] **B1.6** Parallel options fail when a model refuses a temperature (bug, low, S, L3) Fixed 2026-12-27.
- [x] **B1.7** A trial can be kept for a conversation deleted meanwhile, and still counts (bug, low, S, L3) Fixed 2026-12-27.
- [x] **B1.8** Advice counts an image once per request that returned it (bug, low, S, L2) Fixed 2026-12-27. Tests and runs are left out too.
- [x] **B2.6** Deleting a preset leaves model defaults pointing at it, which hides the base model's own default (bug, low, S, L3) Fixed 2026-12-27.
- [x] **B2.7** A character's uninstalled LoRA hides an installed one for the same base model (bug, low, S, L2) Fixed 2026-12-27. Installed ones come first; a missing one still shows for a base model none of them covers.
- [x] **B3.6** A conversation can be named after the app's own prompt (bug, low, S, L3) Fixed 2026-12-27.
- [x] **B3.7** Edits made on a Models page while Save runs are lost (bug, low, S, L2) Fixed 2026-12-27.
- [x] **B3.8** Applying a second fix offers the first one again (bug, low, S, L2) Fixed 2026-12-27.
- [x] **B3.9** A More seeds batch stays on the original while another of its images is active (bug, low, S, L2) Fixed 2026-12-27.
- [x] **C.1** Describe refuses a prompt over 4,000 characters that Edit accepts (bug, low, S, L2, *checked*) Fixed 2026-12-27. The same limit as Edit's: 4,000, more with an open suggestion.
- [x] **C.2** An error while resuming runs would keep the app from starting (bug, low, S, L2, *checked*) Fixed 2026-12-27.

## P2. UI and UX

Before and after screenshots; Playwright specs and `docs/dev/e2e-scenarios.md` in the same change.

- [x] **U.2** Settings on a tablet: the LLM page's controls run off the screen (ux, med, M, L4, *checked*) Fixed 2026-12-27.
- [x] **U.6** Conversation at tablet width: the chat is squeezed until its actions are cut off (ux, med, M, L3, *checked*) Fixed 2026-12-27. `useNarrowPage`: the page's own column decides, not the window.
- [x] **U.5** Parts are called Missing in amber for prompts that don't need them (ux, med, S, L4) Fixed 2026-12-27.
- [x] **U.8** Keyboard focus is lost after Send, Apply, a verdict, Check image, and Edit or Cancel on a model page (a11y, med, M, L3) Fixed 2026-12-27. After Apply the focus goes to the change's line, not the message box: there Ctrl+Z would undo typing, not the change.
- [x] **U.7** Replies, errors by toast and finished checks aren't announced to a screen reader (a11y, med, S, L3) Fixed 2026-12-27. Conversation's history itself is the live region, only while an answer comes: a hidden copy of the reply would be read twice.
- [x] **U.9** The Models page doesn't say ComfyUI is unreachable, and Refresh answers with a raw message (ux, med, S, L3) Fixed 2026-12-27. Shown over the list, not in the header, which has no room for it on a tablet.
- [x] **U.11** One check has two names: Check image and Analyze image (naming, low, S, L3) Fixed 2026-12-27.
- [x] **U.12** The same setting is Batch size in Manual and Per request in Conversation and Settings (naming, low, S, L3) Fixed 2026-12-27.
- [x] **U.13** Settings, LLM: a caption under a field, a status pill and switches that move (ux, low, S, L3) Fixed 2026-12-27.
- [x] **Q2.17** Helper caption under the reply limit field, with a server default repeated in prose (invariant, low, S, L2) Fixed 2026-12-27.
- [x] **U.14** A comparison never says what it is asking (ux, low, S, L3) Fixed 2026-12-27.
- [x] **U.15** An experiment waiting for the user shows no sign outside its conversation (ux, low, S, L3) Fixed 2026-12-27. `/background` names the run going on.
- [x] **U.16** Every edited reply carries an Edit diagnostics fold (ux, low, S, L3) Fixed 2026-12-27. Behind a button beside Retry.
- [x] **U.17** When the app can't read the LLM setup it says Configure LLM (ux, low, S, L2) Fixed 2026-12-27.
- [x] **U.18** Deleting a conversation doesn't say what goes with it (ux, low, S, L2) Fixed 2026-12-27.
- [x] **U.19** Models header on a tablet cuts the last tab and wraps to three rows (ux, low, S, L2) Fixed 2026-12-27.
- [x] **U.20** Model settings in edit mode leave the workflow's own values out (ux, low, S, L2) Fixed 2026-12-27.
- [x] **U.21** The placeholder while an image is checked is barely visible (ux, low, S, L2) Fixed 2026-12-27.
- [x] **U.22** Small tap targets on a phone in Models (a11y, low, S, L2) Fixed 2026-12-27.

## P3. Conversation split and speed

One piece of work: the moves in Q2.1 and Q2.3 are what make Q2.2 and R.3 possible.

- [x] **Q2.1** Conversation types and rules live in components/, imported by the lib layer, with a runtime import cycle (boundary, med, M, L4) Fixed 2026-12-27.
- [x] **Q2.3** Conversation.tsx is 1018 lines with about 19 state variables and 11 effects (split, med, L, L3) Fixed 2026-12-27.
- [x] **Q2.2** Every keystroke in the conversation composer updates thread state and re-renders all of Conversation (perf, med, M, L4) Fixed 2026-12-27.
- [x] **R.3** Opening Generate or an image loads two to three times the code, also with no LLM set up (perf, med, M, L3) Fixed 2026-12-27.
- [x] **R.5** The workflow signature list ranks every image on each request (perf, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.27** A sent picture that no longer exists is polled once a minute for as long as it is mounted (perf, low, S, L1) Fixed 2026-12-27.

## P4. Backend structure and duplicates

Pure moves in their own commits. Q1.2, Q1.3 and Q1.5 touch the same code: one lane.

- [x] **Q1.2** write() and edit() each assemble a chat turn (memory, advice, pictures, send check, brief capture) on their own (dedupe, med, M, L4) Fixed 2026-12-27.
- [x] **Q1.3** writer.py holds four modules; the split pays (split, med, M, L4) Fixed 2026-12-27.
- [x] **Q1.5** _Edit.proposal and _Edit.finish are two very long state machines driven by loose flags (simplify, med, M, L3) Fixed 2026-12-27.
- [x] **Q1.4** Whether an LLM failure is the server's is decided four ways, two of them by matching message text (dedupe, med, S, L4) Fixed 2026-12-27.
- [x] **Q1.8** Models tiles count images the sensitivity filter hides; the model's own page does not (drift, med, S, L3) Fixed 2026-12-27.
- [x] **Q1.6** The three optional ONNX models are three copies of one module, and api/ai.py three copies of its routes (dedupe, med, M, L3) Fixed 2026-12-27.
- [x] **Q1.7** experiment.py is a judge, a change model, a search and a run planner in one file (split, med, M, L3) Fixed 2026-12-27.
- [x] **Q1.10** The Models page and the checkpoint list disagree on when a mean Score is shown (drift, low, S, L3) Fixed 2026-12-27.
- [x] **Q1.12** A change of a prompt is applied three ways (dedupe, low, S, L3) Fixed 2026-12-27.
- [x] **Q1.16** How words are matched between a message and a tag is written three times (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q1.19** A prompt's terms and weights are read by four normalisers (dedupe, low, S, L2) Fixed 2026-12-27. No fold-case flag: the parser lowercases already.
- [x] **Q1.21** results.py groups and counts trials again, not as trials.observations does (dedupe, low, M, L2) Fixed 2026-12-27.
- [x] **Q1.11** prompt_edit rebuilds prompt_parse's piece cleaning from a dozen of its private names (boundary, low, M, L3) Fixed 2026-12-27.
- [x] **Q1.13** brief.py is five modules in one (split, low, M, L3) Fixed 2026-12-27.
- [x] **Q1.17** generate.jobs calls into llm.auto, closing a seven-module import cycle (boundary, low, S, L2) Fixed 2026-12-27.
- [x] **Q1.23** jobs.py mixes the connection, output recording, the run-step send protocol and batch actions (split, low, M, L2) Fixed 2026-12-27.
- [x] **Q1.18** runs/engine.py mixes the tick loop with every user action and pure recipe helpers (split, low, M, L2) Fixed 2026-12-27.
- [x] **Q1.22** weights.Strength and strengths.Strengths are unrelated things with one name (naming, low, S, L2) Fixed 2026-12-27.

## P5. Shared frontend parts

Small and mechanical. Q2.8, Q2.10, Q2.14 and Q2.21 add to `components/ui`, so do those first.

- [x] **Q2.8** Segmented radio controls are written many times (dedupe, low, M, L3) Fixed 2026-12-27. `Segments` stays for buttons that toggle or act (`aria-pressed`); the captions, thumbnails, Sort and Gender keep their looks over the shared arrow keys.
- [x] **Q2.10** Two side drawers are hand-built from the same parts as Dialog (dedupe, low, M, L3) Fixed 2026-12-27.
- [x] **Q2.14** Generate has its own anchored popover beside useAnchoredPlace (dedupe, low, M, L2) Fixed 2026-12-27.
- [x] **Q2.21** Disclosure headings with a turning chevron have no shared component (dedupe, low, M, L2) Fixed 2026-12-27. Headings with the chevron in front use its `FoldChevron`; the plain "Show details" ones stay `<details>`.
- [x] **Q2.9** The zoomable image box is built twice, with the same full-screen dialog classes (dedupe, low, M, L3) Fixed 2026-12-27.
- [x] **Q2.26** Recipe's enlarged image is its own dialog lightbox without the shared zoom (dedupe, low, S, L1) Fixed 2026-12-27.
- [x] **Q2.11** A library image with a gone or broken fallback is written four ways (dedupe, low, S, L3) Fixed 2026-12-27.
- [x] **Q2.5** Second thumbnail URL hook with its own cache key beside useThumbUrl (dedupe, low, S, L3) Fixed 2026-12-27.
- [x] **Q2.12** The name:weight term and the (word:weight) prompt spelling are each written three times (dedupe, low, S, L3) Fixed 2026-12-27.
- [x] **Q2.6** Base model 'fits' rule is written in Python and TypeScript with no shared fixture (drift, low, S, L3) Fixed 2026-12-27.
- [x] **Q2.7** Memory facet vocabulary is spelled three times and mirrored by nothing (drift, low, S, L3) Fixed 2026-12-27. One TS list, read by `test_mirrored_vocab.py` like the other vocabularies, so no fixture.
- [x] **Q2.19** LLM query keys are spelled as raw literals across files (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.20** Active run fetcher is re-spelled inline in Conversation (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.23** The model profile draft key is re-spelled in four files (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.15** 'N images' text helper is re-declared in many files (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.16** Phone and touch media queries are string literals in several files (dedupe, low, S, L2) Fixed 2026-12-27. `ImageView` and the tag board keep their own 639px (their classes go by `sm`), named `SMALL`.
- [x] **Q2.18** Three hand rolled persisted pending lists bypass lib/localPref (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.22** Horizontal swipe is hand-written three times with three thresholds (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.24** Copy to clipboard with a 'Copy failed' toast is repeated five times (dedupe, low, S, L2) Fixed 2026-12-27.
- [x] **Q2.25** Picker carries about 90 lines of side-panel behaviour for one caller (split, low, M, L2) Fixed 2026-12-27.
- [x] **Q2.28** Defensive readers of stored JSON are redefined per module (dedupe, low, S, L1) Fixed 2026-12-27.
- [x] **Q2.4** llm and generate features depend on each other in both directions (boundary, low, M, L3) Fixed 2026-12-27. `AssistantProvider` moved too, so `TURN_DEADLINE` stayed.

## P6. Dead code and docs

- [x] **Q1.14** Uncalled routes, and a memory revision history nothing shows (dead, low, S, L2) Fixed 2026-12-27. `DELETE /generate/runs/findings` stays: `generate-sweep.spec.ts` starts from it, a caller the finding missed.
- [x] **Q1.15** A backfill for llm_seen serves only databases that ran earlier commits of this branch (dead, low, S, L2) Fixed 2026-12-27.
- [x] **Q1.24** Vocabulary constants defined and never read (dead, low, S, L1) Fixed 2026-12-27.
- [x] **R.6** The LLM_* settings are in no .env example, and Docker Compose drops them (drift, low, S, L2) Fixed 2026-12-27.
