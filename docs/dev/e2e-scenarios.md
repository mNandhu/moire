# E2E scenarios to cover

Scenarios worth testing end to end, for the Playwright suite in `packages/e2e` (how it runs: CONTRIBUTING.md, "E2E"). Add one entry per scenario: where, steps, expected. Once a spec covers it, say which under the heading.

## Covered

- Onboarding: welcome flow adds a folder and connects the fake ComfyUI, the scan indexes every image (`onboarding.setup.ts`)
- Gallery: scrolling pages in the rest of the feed; a searched tag filters the gallery and survives a reload from the URL, its chip naming its tag group; the search's partial match (every tag holding the text, first when no tag is spelled so), a suggestion section folding from its header, and its Files row filtering by file name; mid-word, Enter taking the tag the text starts and Shift+Enter the partial match (its keycap showing); a named workflow found by its name and setting the Workflow filter; the search as one boolean query: OR, NOT and brackets combining a tag and a file name from the URL, typing one with a space ending each term, an unfinished query marked while the last one stays applied, and a chip clicked open as text (Escape putting it back, Enter committing the edit); a file name running on past a space while only file rows match, and staying one term when the box loses focus; a search the server refuses (an unknown outfit) going back to the last one with a toast and the box keeping it marked, and a link with one saying why in the empty state; Prompt contains finding images by words of their prompt, its row showing them in context; selection mode from the toolbar and the phone View options menu; Ctrl+K finding an image by file name and opening it, and its All files matching row opening the gallery filtered to every match; the Shuffled order and pressing Shuffle again dealing a new one; at tablet width the image view's Previous and Next staying clickable with the details panel open and shut; Random image (and R) opening a random image that steps through more random picks, and R in the image view (opened from a tile) picking again in place with Escape still going back to the gallery; Edit tags adding and removing a manual tag on a whole Select all; pointing at a tile and pressing 3 to score it or X to quarantine it (its toast naming it) without opening the image, and X restoring one in the quarantined view; the filter panel staying open while a Made custom range (From by keyboard, To by Today) are picked, and the Made chip; an empty gallery in a library offering Clear filters, Search all libraries and Clear search in turn; an unknown address showing Page not found with a link back (`gallery.spec.ts`)
- Gallery drag select: a mouse drag across tiles selecting them and turning selection mode on without opening the image it ends on, Escape mid-drag putting the selection back, a drag from a selected tile taking tiles out, and a plain click still toggling one (`gallery-drag-select.spec.ts`)
- Generate: every Clear and Undo scenario below (`generate-clear-undo.spec.ts`); Ctrl+Up/Down weigh the tag under the caret, a group with the caret on its own weight, and in a preset's text, and a face (@_@) added in Tags by part keeps its underscore (`generate-prompt-keys.spec.ts`); a run on the fake ComfyUI lands its images in the output library, with the Images stepper and the batch name's rename, Escape and auto name on the way, then a rename on its batch page; the same prompt queued twice, the second while the first runs, is two batches: the viewer's This batch strip holds only the image's own batch and links its page, the stage's batch row under the filmstrip (the feed row showing the batch as one tile) takes the arrows on Down and gives them back on Up, and with Settings, Appearance on In the feed (reached by the old Image View link) the batch sits in the feed row instead, and the gallery's stack of the prompt drills in with grouping still on and comes back with Back to All Images (`generate-run.spec.ts`); Ctrl+Z / Ctrl+Shift+Z on a board removal, Ctrl+Enter queueing from the prompt, keeping a batch still running when the output column is cleared, Clean up and Use canonical tags on the Prompt, arrow keys after a stepper's + (`generate-shortcuts.spec.ts`); an image made while the tab is hidden, rejecting and Clear undone with Ctrl+Z, a cleared column still empty after a reload, clearing a batch's rejected and failed images, a switched-off style LoRA, a Danbooru alias suggesting its tag (`generate-work-output.spec.ts`)
- Viewer: prompt weights on the Tags tab, a ComfyUI prompt escaped twice, adding manual tags from the tab bar with the typed tag completed (Enter takes a match, Escape hides the list) and removing one, setting a score, a score set landing on the image's corner and fading, the panel open or shut, a path too long for two lines unfolding on a click, arrow keys through the feed, also pressed back to back, the phone details sheet dragged up and off, quarantining the open image (its toast naming it, a bar across the stage marking it Quarantined image, its Restore taking it back out) and stepping on past it and back, pointing at a character to light up their identity tags in the prompt and the Tags tab, the tag part key leading the Tags tab and picking a part, the filmstrip (click, drag and wheel scrub opening on release, F to hide, kept on reload), an image opened while the view's code is still loading closed with Escape, the view's code failing to load shown over the gallery and loaded by Try again (`viewer.spec.ts`)
- Discover: the sidebar link, a top rated pick, a strip image stepping through its strip, View all opening the shuffled gallery with the filter chip, a rare tag opening its gallery, Shuffle dealing every shelf again, Not seen in a while leading with favorites, dropping an image once opened and its View all chip, the featured character banner opening their page, an image quarantined from a shelf leaving it (`discover.spec.ts`). The Workflow row is not covered: the fixtures carry no ComfyUI workflows (backend test only)
- Image view context: the name of what an image was opened under beside Back, from Discover's Top rated (kept stepping on and across a reload) and from a filtered gallery (its tag), none from the unfiltered gallery (`view-context.spec.ts`). The character page, a tag's panel and Overview's sessions are not covered
- Overview: the latest session's View session and a shelf image opening the image view and Escape coming back, the activity calendar and Last 30 days, the library panel's libraries link, a calendar day opening the gallery of that day with its Made chip, Who you've been making opening a character's page (`overview.spec.ts`). Earlier sessions is not covered (it needs fixture images with mtimes hours apart)
- Workflow setup: the test run starts on the workflow's own checkpoint and takes a picked one (`workflow-setup.spec.ts`)
- Outfits: New outfit on the Outfits page for a picked character, shared; Generate's Outfit picker listing another character's outfit; a starter outfit worn in Generate then saved as the character's own, and one saved as a copy from the Outfits page's Starter outfits and opened in the gallery by name (`outfits.spec.ts`)
- Tags page: a tag's panel and its Open in gallery link, closing the panel (`tag-panel.spec.ts`)
- Tag and character pages: a tag's images in the gallery grid flowing round the sidebar, the zoom packing larger tiles, the pin on hover making one its cover, a tile opening the image view; a character's Open in gallery filling the search with their Character chip (`tag-page.spec.ts`)
- Avatar crop: the viewer's avatar pin opening the crop dialog on that image, zooming and moving it by keyboard, Use as avatar pinning it with its framing; Edit character showing the cropper and the name as text until its pencil opens a box (`avatar-crop.spec.ts`)
- Character merge: Edit character's Merge into picks another character, the confirm counts the images that move, the merged page is gone with its images on the other, and the other's Edit character lists it under Merged into, where Make main turns the merge round and Unmerge splits it off again (`character-merge.spec.ts`)
- New character: identity tags complete from the library's tags and a typed one is kept without Enter; arrowing down the suggestions keeps the highlighted row in view; a picture link to a private address is refused; a link pasted in the Tag field goes to the tagger; Generate's Edit tags dialog opens the character page; a picked character no character has shows Not found and Queue says Character not found until it is removed (`new-character.spec.ts`)
- Sensitivity filter: the header shield hiding images above the level, the shield opening again straight after a change while the lists still refetch, the "hidden until AI-tagged" banner, its Tag them swapped for the job's progress and Cancel while it runs, the sidebar's background work list cancelling the job, a direct link to a hidden image saying so, and back to everything; adding, changing and removing a tag level in Settings; the viewer's Negative prompt starting folded (Prompt open, its Copy kept when folded) and a prompt word above the level blurred until clicked, also after a filter change with the image's document cached; Settings turning that blur off; the filter panel's Level buttons and a typed `level:` term showing only those levels, and a name that is no level refused (`sensitivity.spec.ts`)
- AI tagging: the real WD tagger on one library's row from the AI Tagging page, cancelled after three images, and on a picture in New character, filling identity and Default outfit (`tagging-ai.spec.ts`); the run box's count becoming the run's limit, none for every image left, no time estimate before a measured rate but a Time 25 images run in its place, and Settings saving the auto-tag switch (`ai-tagging-page.spec.ts`); the onboarding AI tagging and face model switches turning on and off (`onboarding.setup.ts`)
- Update notice: the sidebar's Update available row with the command and What's new link, Later hiding it across a reload, Settings > About showing the version, the update and the last check, the check switch, and a source checkout showing no check (`update-notice.spec.ts`)
- Settings menu and tabs: the menu opening a section at its top and jumping to a part clear of the header; on a phone the tabs past the row's width under More, More naming the open one; an old tab's link opening the section it moved into, at its part; Prompts saving a setting and a boilerplate entry (two stores) with its one Save; unsaved Prompts letting a jump between its parts through, asking on leaving, and Leave dropping the edit rather than leaving it for Tagging's Save (`settings-tabs.spec.ts`)
- ComfyUI settings: saving one output folder keeps what is typed in the other, and a saved folder shows the stored spelling even when the stored value didn't change; the section takes no typing until its settings load; the Images default there seeds a new Generate draft (`comfy-settings.spec.ts`)
- LLM settings: an OpenAI-compatible server saved and tested with no server there (Can't connect), a typed model name, a saved output token limit, Calls at once held to its bound of 32, all still there after a reload; a hosted provider's model picked from its listed models, Save and test past the one-time warning that it gets the images, its taste setting starting off, and the saved key coming back masked and kept when its field is focused and left empty; a second connection beside the first (renamed, a TLS certificate pasted for an https address and shown folded once saved), switched between and still there after a reload (`llm-settings.spec.ts`)
- Generate → Conversation uses the fake LLM to write a draft, applies it, generates four images on fake ComfyUI from the turn's Generate, checks that all four receive AI Insights and that the model takes a turn of its own once one is picked with Review this one (dismissed, its words kept as Suggested), selects the second image and verifies it stays active after a reload, logs a hand edit of the prompt as one note at the next turn, gets a question answered with nothing to apply (the message shown at once) and retried in place of its reply, edits the prompt (the reply kept after Apply) and takes the image's prompt, settings and seed back through Use image, then asks for its best image: the model searches the library (shown under Looked up), shows the image (opened over the conversation, Back returning to it), and its settings and seed are taken through Use image; last, a sent message is taken back to edit, its proposal gone (`llm-feedback.spec.ts`).
- On a small phone, the title menu offers history, rename and delete. A long conversation name keeps the selector in view. Reading older messages centers Chat and Recipe in a single row. The overflow button restores the controls. Swipe left to Recipe and right to Chat or use the buttons. The composer stays in view, compacts while reading earlier messages and expands on focus or return to the bottom. Vertical scrolling moves settings out of the way and the unsent message survives switching.
- Generate → Conversation proposals and threads: edit diagnostics show the validated operations, three drafts shown as Option 1 to 3, a change unticked on one option left out of Apply while another option starts with every change ticked; a locked Prompt section, then a lock on the one tag, holding a change (the chip Locked, Apply off) and unlocking it again; the recipe changed by hand under a proposal turning Apply off with a tooltip saying why, and Dismiss keeping it as Suggested; a message sent over an open proposal refining it (the old one marked refined) and a question sent over one leaving it not applied; a new conversation starting empty with its greeting, two renamed, switched between with each keeping its own draft, locks and turns, and one deleted from its menu in the list, the other opening and still so after a reload; the quick settings' Steps cell stepping the steps and its dot putting the workflow's back, the Images cell changing Queue's count, the Seed cell set to a fixed seed, an empty negative shown as Not set on its tile, and no part of Tags by part called missing until the prompt has a tag (`llm-conversation.spec.ts`)
- Generate → Conversation's working brief: what the user's message says to keep added to the Brief (an entry quoting nothing they wrote dropped), still there after a reload and carried by the next request whatever the history holds, removed by hand so the next request no longer has it, and the removal undone; on a phone, an output's controls (Use image, Review this one) on one line each, a verdict with its reason (the verdict menu and its aspects shown whole with the history at its end), Build from this, the composer's model switch clear of Attach image at 320, 360 and 412 px, and a long unbroken brief entry wrapping rather than widening the recipe, edited in place at 320 and 360 px and the edit undone (`llm-brief.spec.ts`)
- Generate → the Describe box: Write new with an empty prompt (Edit prompt off), Write 3 drafts, Add appending a draft and the box turning to Edit prompt, Write and Use prompt replacing the prompt; Preview 3 edits shown as options and dismissed; a previewed edit whose clash check (the fake's `read_back`) drops the tag it would add and removes one already there, applied with the removed tag shown; Remove the smile previewed and applied (`llm-describe.spec.ts`)
- Image feedback against the fake LLM server (`servers/fake_llm_server.py`): Check asks the model and the answer is kept across a reload; a failing server shows its error and Try again asks once more; a text-only model gets no Feedback tab; what a check found drawn answers a `drawn:` search; Remix with fixes (one unticked, then ticked again) opens Generate on the remix with the fix listed and the assistant on Edit prompt (Write new beside it), and the queued output says it can't tell yet (untagged in the sandbox); Use as reference in the viewer opens Generate's Write new with the image attached, and it can be removed; a check made before the image's prompt changed on disk (a library of its own, rescanned) shown as an Outdated check, its Check now asking again (`llm-feedback.spec.ts`)
- Notifications: a rescan's notification once it has finished, clicking it going to the libraries; Settings > Appearance turning the toast off (a finished scan then shows none), and with system notifications turned on, a scan finishing while the tab is hidden showing one instead of a toast (the browser's notifications faked: headless Chromium reports them denied) (`notifications.spec.ts`)
- Conversation on a phone at 320, 360 and 412 px: the finished-batch toast short, low and gone soon; Review this one in line with the other output controls; the verdict menu and About list staying by their trigger as the history scrolls, closing once it is out of sight, and Clear verdict shown and working; a long history holding still at and near its end, a menu open there too (`phone-chat-overlays.spec.ts`)
- Settings → LLM → Memory opens from its direct link. Local sharing starts enabled and hosted sharing starts disabled for notes and example images. All four switches and Pause persist across reloads. Scoped notes with aspects can be added, edited, forgotten and cleared. A concurrent change survives a stale save after the list refreshes, and long notes and scope labels fit at 360 px. Saved visual examples can be edited and forgotten after their linked image is quarantined or purged, as well as while it is visible. Reloads preserve edits and deletions, hidden and missing rows omit thumbnails, and forgetting preserves surviving originals (`llm-memory.spec.ts`).

- Conversation memory on desktop and phone in `llm-memory.spec.ts` covers explicit saves, sharing preview, used memories, retry with exclusions, private preview and Undo, and Edit on an interrupted private turn keeping private mode and exclusions across reloads. The phone brief test in `llm-brief.spec.ts` also saves a generated output with an aspect and reason, then undoes the save.

## Still to cover

Removing and renaming tags, the library tabs counting only what the sensitivity filter shows (the sandbox has one library, so no tabs; `test_sensitivity_filter_integration.py` covers the counts), the gallery search's character, library and checkpoint rows (the sandbox's characters need the tagger's word list), rules, the rest of the Outfits page (editing, deleting, hiding a shared one), the Generations page and the rest of the batch view, Remix, the rest of phone width (swipes on the viewer stage, the gallery), the empty library (Overview's Add library and Generate; the sandbox always has a library, so only `LatestSession.test.tsx` covers it), the Tags page grid filling its last row before Show more (only `gridFill.test.ts` covers the rounding), the image view's Boilerplate group opening and folding (no sandbox image carries a boilerplate tag). In Conversation: the "use #N" jump, Refine with fixes, Check again and Ask again on a review, and the storage error. The AI tagging notification, the generate batch one off a phone, and clicking a system notification (`notifications.test.ts` covers their wording). Conversation's Use #N's seed in the quick settings' Seed control (`ConversationQuick.test.tsx`), and Use your usual on an empty Negative or Style section (needs earlier batches with saved presets; `test_generate_usual.py` and `Conversation.test.tsx` cover it). Conversation's list ordered by each conversation's latest turn (unit-tested in `conversationState.test.ts`). Conversation's lookups listed live while an answer streams (unit-tested in `Conversation.test.tsx` and `test_llm_auto.py`). Conversation's Stop on an answer on its way, the deadline, Retry on a sent message shown as interrupted after a reload, a proposal held still while a refinement comes, a refined proposal opened again when its message is taken back, and a library image's take holding the conversation (unit-tested in `Conversation.test.tsx`). A long conversation showing its latest 40 turns with Show earlier, its older batches loaded only for them or a "use #N" jump (unit-tested in `Conversation.test.tsx`). Conversation's Build from this on an output, going back to the start with its own draft and brief, a verdict on an output without a vision model, Reset brief and its Undo, a message taken back or asked again dropping what its answer added to the brief, and an edit of the brief made while an answer is on its way (unit-tested in `ConversationBrief.test.tsx`, `brief.test.ts` and `test_llm_brief.py`). The brief holding a proposed edit against its keep or avoid lists, a later message taking an entry back or reversing it, a reason kept from the user's own words, and the reply's Left out note (unit-tested in `test_llm_brief.py` and `brief.test.ts`; against a real model in `bench/llm/brief_eval.py`).

## Generate: Tags by part, Clear and Undo

Covered by `generate-clear-undo.spec.ts`.

### Undo leaves text typed since untouched

Where: Generate page, Prompt card with "Tags by part" open.

1. Write a Prompt with tags in one box, e.g. `1girl, red hair, blue eyes`.
2. Hover the Hair box and click its eraser icon. `red hair` leaves the Prompt; a "Cleared Hair" toast shows with Undo.
3. Before pressing Undo, type more into the Prompt (e.g. append `, smile`).
4. Press Undo.

Expected: the Prompt keeps `smile` and does NOT get `red hair` back (only an untouched Prompt is restored). Any character or outfit tags struck by the same Clear are still restored.

### Undo on an untouched Prompt restores it exactly

Same setup, press Undo straight away. Expected: the Prompt text is back byte for byte, and struck character/outfit tags show un-struck.

### Clear then Undo with a character and outfit

1. Pick a character with an outfit; the Attire box shows their outfit tags.
2. Clear Attire. Expected: their outfit tags are struck, the row fades, and tags the user added to the outfit for this batch are gone.
3. Undo. Expected: struck tags worn again, this batch's additions back, tags already struck before the Clear stay struck.

### Undo after the toast expires

Expected: no Undo available, no error; Clear stays applied.

## Generate: keys and Clear

Covered by `generate-shortcuts.spec.ts`.

### Ctrl+Z after a board removal

Remove a tag on the Prompt board, click off the text field, press Ctrl/Cmd+Z. Expected: the tag is back in the Prompt and on the board; Ctrl/Cmd+Shift+Z takes it out again. In a text field, Ctrl+Z is the field's own.

### Ctrl+Enter queues

With Queue enabled, press Ctrl/Cmd+Enter in the Prompt. Expected: the batch is queued; the Prompt is unchanged.

### Clear the output column

Click Clear under the output batches. Expected: they leave the column (Generations still lists them), it stays empty after a reload, and the next batch queued shows there. A batch still running or queued when Clear is pressed stays, also once it's done.

### Clean up the Prompt

Write a Prompt with a tag twice and doubled or trailing commas; click Clean up in the Prompt card's header. Expected: the second copy and the stray commas go (weighted or grouped copies count too and the kept one takes the heaviest weight; a group in a chunk split by AND stays), the button goes away, and Ctrl/Cmd+Z brings the text back.

### Arrow keys after a stepper's + or -

Click + on Images (or a LoRA's strength), then press Right / Up and Left / Down. Expected: each press steps the value on.

## Generate: the viewer steps through the output column

Covered by `generate-viewer.spec.ts`.

### Arrow keys walk only what Generate shows

Clear the output column, generate one image and open it. Expected: Previous and Next are off and Left / Right stay on it. Generate two more and open the first one: Right goes on to the two new ones in the order they were made, then Next is off; Left comes back.

## Generate: output column and LoRA switches

Covered by `generate-work-output.spec.ts`.

### An image made while the tab is hidden

Queue one image, then hide the page (another window over it). Expected: the image shows in the output column while the page is still hidden, without coming back to it first.

### Clear rejected

Queue two images and reject one. Expected: the batch shows a "1 rejected" pill; Ctrl+Z takes the rejection back (the pill goes) and Ctrl+Shift+Z rejects it again; the pill clicked, the rejected image leaves the column (the strip goes) and stays gone on reload, while the batch still has both. Restored, it shows again.

### Ctrl+Z after Clear

With batches in the output column, click Clear output, then press Ctrl/Cmd+Z. Expected: the batches are back; Ctrl/Cmd+Shift+Z clears them again.

### Clear failed

Have the fake ComfyUI fail the next prompt and queue one image. Expected: the failure shows with a "1 failed" pill on its batch; clicking it removes it, and a batch with nothing else is deleted.

### A switched-off LoRA

Add a style LoRA and untick it. Expected: queueing sends no LoRA; after a reload it is still there, still off.

### A Danbooru alias suggests its tag

Type `smiling` in the Prompt. Expected: `smile` is offered first, and Tab puts it in.
