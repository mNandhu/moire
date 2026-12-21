# Conversation review (2026-12-21)

A read-only review by a second model of `b56658e5..377c466b` (the Conversation and LLM work since the last push) and of the Conversation feature as a whole: chat, error and loading states, the side panel, threads and history, model prompts, tool calls, prompt caching, and the UI's design. The findings below are as reported, **not yet checked against the code**: check each before fixing, and mark it skipped (why) when it doesn't hold. Severity as the reviewer gave it. Status: open, done (commit), skipped (why), or needs you.

Model memory stays deferred (`llm-audit.md` G7).

## Also done with this pass

- The Conversation message box wraps and grows (a shared `AutoTextarea`, Enter sends, Shift+Enter adds a line); Describe's box wraps too (05a50558).
- Send says why it waits while the model's image support is checked, and when the model can't be checked or reached (05a50558).
- Settings → ComfyUI → Defaults: Images and Per request for new drafts (bcef0d70).

## Follow-ups from the fixes

- The 5-minute turn deadline (`TURN_DEADLINE`) may be short for a slow local model writing 3 drafts with lookups.
- `reopens` nests earlier proposals in saved threads, adding to storage use.
- Drafts that failed show as a pseudo-lookup row ("Only 1 of 3 options came back"); Describe ignores the count.
- The prompt rewrites (R25, R26, the edit loop) are tested with mocks only: try them on a real small model.
- Settings doesn't say that automatic checks Off also stops the automatic Conversation review (R6).

## Order

1. **First:** R1, R2, R17, R6, R3.
2. **Next:** R7-R9, R10-R11, R23 + R27, R14, R29.
3. **Quick polish:** R16, R37, R38.
4. **Larger work:** D1-D5 at the end.

## Bugs

- **R1** (high, done, bef097b2 + 53c57739) An open proposal can change under an in-flight refinement. While a message refines it, Apply, Dismiss, the Option tabs and the change toggles still work (`ConversationProposal.tsx:35`, `useConversationAsk.ts:81`, `Conversation.tsx:305`). Applying the old one meanwhile leaves the answer built on a recipe that no longer is, and the logged suggestion can differ from what the model read. Freeze the proposal's controls during a turn; send the proposal revision with the request.
- **R2** (high, done, bef097b2 + 53c57739) Taking a library image can land in another conversation. `takeLibrary` (`Conversation.tsx:149`) awaits `fetchQuery` without claiming busy or checking the thread after. Switch conversations while it loads and its recipe goes into the new one's form, logged against the old. Track it as pending; check thread and draft on completion.
- **R3** (high, done, fa7aa782..2e9cd478) A short creative refinement can drop a whole proposal. The facet shortcut (`writer.py:1292`, `creative.py:88`, "another pose") builds a facet-only edit from the applied tags, not the open suggestion, so a proposal with a place, rain, light and a pose becomes a pose-only edit; the CHAT refinement rule never runs. Pass the open proposal's state; skip the shortcut while one is open.
- **R4** (medium, done, 6fafacac + 06ef3f2b) A new thread can reuse a deleted one's id (max + 1, `Conversation.tsx:109`) and inherit its Describe proposal (`AssistantProvider.tsx:72`, keyed by thread id). Use ids that are never reused, or clear the proposal with the thread.
- **R5** (medium, done, bef097b2 + 53c57739) Edit-last after a refinement leaves the earlier proposal marked refined and dismissed, and it can't come back (`Conversation.tsx:189`, `conversationState.ts:168`); the next request's history tells of a refinement the user took back. Keep the pre-turn `pending` and restore it on edit-last.

## Errors and loading

- **R6** (high, done, 05a50558) Automatic reviews send images with the settings off. A one-image batch picks itself for review; the hook asks a check whatever `check_generated` says, and the auto turn attaches the image whatever the Attach box says (`useAutoReview.ts:29`, `auto.py:145`, `LlmSection.tsx:471`). Intended per the plan doc, but Settings doesn't say so, and on a hosted provider with both off a user expects no image sent. Honour Off for the automatic pick (keep "Review this one"), or a separate, named setting.
- **R7** (high, done, bef097b2 + 53c57739) A stalled stream locks the conversation for good: no abort, no overall deadline, no Stop (`llmApi.ts:16`, `useConversationAsk.ts:64`, `client.py:422`). Per-call provider timeouts don't bound a turn of several calls and rounds. Add Stop and a deadline, with the message kept to send again.
- **R8** (medium, done, 05a50558) A failed `/llm/status` or connections query reads as not set up (`ConversationComposer.tsx:34`, `llmApi.ts:95`): Send off with no reason, or "Configure LLM" on a configured install. Separate checking, unreachable and not set up, with a retry.
- **R9** (medium, done, 05a50558) Raw failures reach the chat: SDK errors, JSON parser offsets, provider bodies, "Failed to fetch" (`client.py:474`, `client.py:678`, `llmApi.ts:29`). Map to connection, timeout, credentials, rate limit, bad answer, interrupted; details to the log.
- **R10** (medium, done, 05a50558) A failed review is keyed by batch only (`useAutoReview.ts:52`): after #1's review fails, picking #2 of the same batch is suppressed, and #1's failure shows beside #2. Key by batch and image; clear the old error when the target changes.
- **R11** (medium, done, 05a50558) A failed feedback read leaves "Waiting for the check" up for good (`useAutoReview.ts:34`, `ConversationReview.tsx:23`); `checkFailed` ignores read errors, and the component drops the reason it has. Show read failures with a refresh that doesn't ask the model again.
- **R12** (medium, done, fa7aa782..2e9cd478) Live lookups are told apart by their text (`llmApi.ts:40`, `progress.py:33`, `tools.py:147`): three drafts' same search merge into one row and their ends can duplicate it; a tool that throws never sends `done`, so its spinner stays. Add a call id and draft index, and a failed end.
- **R13** (low, done, fa7aa782..2e9cd478) Drafts that fail are silent (`writer.py:731`): three asked, one back, two only in the log. Say fewer came back.

## Side panel

- **R14** (medium, done, bef097b2 + 53c57739) A negative preset change doesn't make a proposal stale (`Conversation.tsx:198`, `useConversationAsk.ts:92`): the model read preset + extra, the check compares the extra only. "Use your usual" after a proposal, then Apply, can add negative tags that repeat or fight the preset. Put the effective negative in the snapshot.
- **R15** (medium, done, bcef0d70) The quick rows are too wide for the narrowest panel (`ConversationQuick.tsx:156`, `ConversationRecipe.tsx:109`): fixed cells leave the seed almost nothing at 320px, and the 288px seed dropdown has little room. A container breakpoint; two columns when narrow.
- **R16** (low, done, bcef0d70) The workflow reset dot is hard to find and to tap (`ConversationQuick.tsx:60`): a 6px dot in a 14px target reads as state only. Keep the dot; a larger target or a clear undo mark for the reset.

## Threads and history

- **R17** (high, done, 6fafacac + 06ef3f2b) Full storage can drop unsaved conversations from memory. When every attempt fails `saveThreads` returns the last subset's size and `flush` trims memory to it (`conversationState.ts:112`, `useThreads.ts:21`); with the current thread too big to fit, the other four go though nothing was written. Reading `localStorage` itself can also throw before `saveThreads`. Trim only after a write succeeded; guard the access; say when old ones go.
- **R18** (high, done, bef097b2 + 53c57739) A reload while an answer comes loses the message: the box clears at once, the waiting turn is only React state, the turn is saved on success (`useConversationAsk.ts:75`, `useThreads.ts:33`). Save the sent message as an in-flight turn; after a reload mark it interrupted with Retry and Edit.
- **R19** (medium, done, 6fafacac + 06ef3f2b) An answer that arrives while Conversation is hidden can go unsaved (`useThreads.ts:32`, `Conversation.tsx:222`): saving only runs while shown. Save thread changes whether or not the form is Conversation's.
- **R20** (medium, done, 6fafacac + 06ef3f2b) Image numbers move (`useConversationRuns.ts:14`, `Conversation.tsx:168`): recomputed from the batches loaded, so a missing batch, a late import or the sensitivity filter shifts later numbers, and an old "use #4" points elsewhere; auto-review messages store them. Store each output's number with its id, gaps kept.
- **R21** (medium, done: per-turn cap, last 3 kept, older turns summarized, prompt diffs, short ids, 6fafacac; the timeline shows its latest 40 turns with Show earlier, and loads only the batches of the turns shown, one not numbered yet, the active image's and a "use #N" jump's; a settled batch keeps its output ids on its turn for numbering and the jump) Long conversations lose context unpredictably (`conversationState.ts:195`): the 16000-char budget takes header then whole turns newest first, and one big turn stops the walk; rendered prompts and long image ids repeat; early preferences fall off. The UI also queries every past batch and renders the whole timeline. Reserve room for decisions, the open proposal and recent turns; summarize older ones; load old batches on demand.
- **R22** (medium, done, 6fafacac + 06ef3f2b) The model hears only part of the recipe's changes (`conversationState.ts:242`): LoRA names but not strength or on/off; not prefix, outfit, dropped identity tags or other layers. Compare the effective recipe.

## Prompts

- **R23** (high, done, fa7aa782..2e9cd478) The edit prompt contradicts its schema (`writer.py:890`, `writer.py:921`): `EDIT_LIBRARY` says `{}` for no search and also "leave find_images out", `LIBRARY_FOLLOW` says "no find_images", and the schema requires it (from 67655299). One convention: `{}` for none, final answer included.
- **R24** (medium, done, fa7aa782..2e9cd478) The write prompt has two answer contracts (`writer.py:40`, `writer.py:663`): RULES ends on title and prompt only, CHAT adds reply and show, and the tool path takes JSON with `prompt` without the chat fields. Build the output contract once, at the end, per mode.
- **R25** (medium, done, fa7aa782..2e9cd478) The edit rules crowd a small model (`writer.py:855`, `writer.py:1279`): recommendation routing, diagnosis, garments, negatives, scenes, backgrounds, swaps, chat and library in one system prompt, for a plain question too. Keep the standing rules to priorities, operations, grounding and output; move detail into the rounds that need it.
- **R26** (medium, done, fa7aa782..2e9cd478) Random setting ideas reach unrelated edits (`writer.py:1296`, from 84e8fe58): a missing background alone turns them on, so "why did the eyes turn red?" gets places. Keep the missing parts as context; give ideas only when the request asks for new scene content.

## Tools

- **R27** (high, done, fa7aa782..2e9cd478) The tag lookup round loses the library search (`writer.py:1025`, `writer.py:1129`): it rebuilds from the first messages, dropping the results and the answer in between, and the shown images are picked before it. "Find my best beach pictures and fix the swimsuit tags to match" ends without the pictures' prompts. Carry the whole round's transcript; pick shown images from the final answer.
- **R28** (medium, done, fa7aa782..2e9cd478) The edit path's library search gets one try (`writer.py:1033`, `library.py:122`): an error or a misspelt character can't be retried, though the result says how to fix it. One bounded tool loop for both paths, with repeat detection and a call budget.
- **R29** (medium, done, fa7aa782..2e9cd478) Library patterns fail in big collections (`library.py:159`): the 300 top-rated matches are split into high and low, so with 300+ rated 4-5 the lower group is empty and it says too few. Sample the two groups separately; report both sizes.
- **R30** (medium, done, fa7aa782..2e9cd478) The edit path can't add a character to an empty cast, remove one, or add a second named one (`writer.py:814`, `writer.py:1434`): only slot swaps and recommendations. "Add Alice beside Bob" becomes a swap or an error. A desired cast, or validated operations on it, through the same lookup.

Fine as they are: the four write tools (`search_characters`, `character_look`, `select_characters`, `find_images`) and the gallery query language. The problem is the split between native write tools, edit JSON fields and the creative shortcut (see D2).

## Caching

- **R31** (medium, done, fa7aa782..2e9cd478) The write system prompt is RULES, taste, CHAT, checkpoint (`writer.py:663`): a taste change breaks reuse of CHAT. Order RULES, CHAT, output contract, then taste and checkpoint (the edit prompt already does).
- **R32** (medium, done: backend fa7aa782, frontend 6fafacac) Changing parts come before the history (`writer.py:675`, `writer.py:1285`, `conversationState.ts:196`): the image before the text, generation settings and the selected image's check before the turns. Picking another image or changing CFG breaks the prefix. History first, then recipe, selected image, image, the request; order fixed.
- **R33** (low, done, 05a50558) Nothing measures prompt-cache reuse (`client.py:398`, `client.py:775`). Log cached-input tokens where hosted providers report them, and prompt-processing time and reused tokens on local servers; measure before tuning. Already good: stable tool definitions, no early timestamps, sparks near the end.

## UI/UX

- **R34** (medium, needs you: pick from rendered variants) The side panel has too many boxes of equal weight (`ConversationRecipe.tsx:137`, `ConversationQuick.tsx:55`): seven quick cells, six tiles and a heading, all alike, in a sticky block that can fill a short screen before the prompt. Quieter spec sheet with shared alignment and separators; the active section and prompt lead.
- **R35** (medium, done, bcef0d70) Stock assistant decoration (`Conversation.tsx:248`, `ConversationReply.tsx:46`, `ConversationReview.tsx:25`): the sparkle on replies, waiting, review status and proposals; two skeleton bars stay even once live lookups show; greeting and placeholder say much the same. One quiet marker; lookups carry the wait once there; a greeting that reflects the recipe or image.
- **R36** (medium, needs you: pick from rendered variants) On a phone chat and recipe are apart (`Conversation.tsx:227`, `ConversationRecipe.tsx:109`): 70dvh chat and up to 80dvh recipe, each scrolling; checking the recipe means scrolling past the composer, worse with the keyboard up. A recipe sheet or a Chat / Recipe switch, the image kept in reach.
- **R37** (low, done, bcef0d70) A lookup whose result was dropped on save still renders as a clickable `<details>` (`ConversationReply.tsx:30`, `conversationState.ts:95`). Plain line when there's no result.
- **R38** (low, done: review copy 05a50558, outputs and tile captions bcef0d70) Internal words and filler in labels (`ConversationOutput.tsx:77`, `ConversationReview.tsx:19`): `weight_up` shown raw; "Waiting for the check of image #3 to say how it went". "More weight on ...", "Checking #3", "Check failed". Generic tile captions ("Sampler & batch name", "Layers & preview") add little.

Checked fine: no native `<select>` or `title` tooltips in the Conversation components; Picker, DropdownMenu, InlineRename and Tooltip used as the rules say; the amber "Not set" with an optional "Use your usual"; latest-turn ordering, rename in place, delete with a confirm.

## Larger work

- **D1** (done: in-flight turns survive a reload, bef097b2; image numbers stored, 6fafacac; stable turn ids, given as a turn joins its thread and on read: keys, the turn a retry replaces, Edit message and the proposal a message reopens go by id, not place) Turns that survive: stable turn ids, sent text, request state, proposal revision and image references stored; an interrupted request restored after a reload (R5, R18, R20).
- **D2** (done: the edit path has one bounded loop with transcript, retries, repeat detection and ids, fa7aa782; every tool run, native or asked for in the edit answer's JSON, goes through `tools.Session.call`: one place that runs it, says it as it happens, logs it, keeps what was found, refuses a repeat and turns a failure into an error the model reads. Tag lookup is a Session tool (`lookup_tags`), offered only where a lookup is given. The two ways of asking stay: native function calls on the write path, JSON fields on the edit path) One tool executor: native tools and the edit path's JSON fields call the same bounded loop, keep the transcript, and send identified progress (R12, R27, R28, R30, R3).
- **D3** (partial: context reordered and budgeted (R21, R24, R25, R31, R32); cache use logged at debug (R33); no measurements yet) Model context in parts: stable rules, lasting decisions, recent turns, the recipe, the request, each with its own budget; prefix reuse measured (R21, R24, R25, R31-R33).
- **D4** (partial: quick rows wrap (R15); R34 and R36 wait for a pick) A simpler recipe panel: fewer equal boxes, quick rows that wrap, the phone recipe in its own view (R15, R34, R36).
- **D5** (partial: unit tests for each fix; e2e for refine/pivot and defaults; the transitions are unit-tested, not e2e) Regression tests for the risky transitions: a library take across a thread switch, a refinement during Apply, failed storage writes, interrupted turns, review consent, mixed library and tag searches.
