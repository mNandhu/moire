# M5 progress (2026-12-24)

What M5 is and its acceptance criteria: "M5 runs" in [llm-memory.md](llm-memory.md). This file says how far it is and what comes next. Delete it when M5 is merged.

## State

| Part | Where | State |
| --- | --- | --- |
| Run engine, sweeps, planner and interface, joined | `t3/m5-experiment-calibration-ui-1` (this branch) | Works. The backend and frontend suites and the linters pass (2026-12-24). Full Playwright: 208 of 210; `avatar-crop` timed out and `discover` (the banner) failed, both pass on their own |
| Backend fixes from the review (list A) | this branch | Done. The server refuses a private image it knows of; the browser refuses the rest (B1) |
| Interface fixes from the reviews (list B) | this branch | Done and checked item by item; private marks live in the browser only |

Nothing is merged into `feature/llm` or pushed.

The older branches `t3/m5-run-engine-sweeps`, `t3/m5-experiment-planner` and `t3/m5-experiment-calibration-ui` are contained in this one.

The live M5 bench passes in every case after the list A fixes (3 or 5 runs each). On the planner at `ba95bc90`, before them, M1 to M4 showed no measurable change against the code before M5.

## Next steps

1. Fix list C below when the owner says so, each with a test, then repeat those cases on the library copy.
2. Write the M5 report, then merge into `feature/llm` and push when the owner says so. A full Playwright run once more before that.

Done 2026-12-24: the live M5 bench again (every case passes, 3 or 5 runs each), and the trial on a copy of a real library with a fake ComfyUI that answers with library images.

## List C: found in the trial

1. `writer.validated_changes` compares `before` with the prompt's tags letter for letter. The planner's history names tags with spaces, so from the second step on the model often answers with "dynamic angle" for `dynamic_angle`, is told it isn't a tag that can be changed, and the run pauses with "nothing new to try" after one image. Read `before` with `canonical_name`.
2. An answer's cleanup of clashing tags (`-snow` beside `+night`) is kept as an idea and later tried by itself, without the change it belonged to. It can take away something the goal never mentioned, and Auto may then keep it.
3. On a phone the "Experiment needs you" notice covers the run's header while the user is looking at that very run, and stays after the run ended.
4. Where a tile's change takes two lines, "Best" drops to a line of its own.

By design: a workflow whose graph doesn't show that it makes one image needs its test run once more, since requests made before M5 don't say which graph made them. One test clears it.

## List A: backend fixes (done; line numbers at `ba95bc90`)
Reproduce each with a test first, then fix. Line numbers are at ba95bc90.

1. runs/single.py:54: a batch-size slot alone isn't proof of one image: ImageBatch into one SaveImage gives two. Accept only a provable single-output path (from the graph itself, or this same graph having made exactly one image before). Otherwise answer as today's "needs a test run first", not a dead end. Common real workflows (KSampler, VAEDecode, SaveImage, with upscalers, LoRAs, detailers) must still pass.
2. runs/engine.py:410: a plan that comes back late saves over a user's "make best" done meanwhile. Tie the plan to the revision it read; only a mode change may be let through. Check pick, verdict, skip and approve for the same kind of race.
3. llm/experiment.py:97: the guard before images are sent checks the connection before the last awaited lookup. Recheck connection and sharing after it, inside the send slot. Check the other image senders for the same pattern.
4. llm/experiment.py:193: an incomplete or contradictory answer about the keep list must wait for the user, not pass. One valid answer per keep entry.
5. runs/views.py:101, llm/experiment.py:609: a hidden or missing image's remark must not be returned, nor go into the next model request.
6. generate/jobs.py:1029: a cancel is a success only when the prompt is gone from ComfyUI's queue; otherwise the existing 503.
7. runs/views.py:149, generator_graph.py:433: the held step must show exactly the prompt text that will be sent, LoRA text included. Use one renderer for both.
8. generate/jobs.py:485: after a restart, a finished remote image that wasn't downloaded yet is never fetched. Make the download resume.
9. runs/engine.py:869: a verdict saved before a restart but without its outcome record. Save both together or finish it on recovery; once only.
10. llm/run_words.py:51, writer.py:2737: ordinary messages ("What does 'run tests' mean in this screenshot?", 'The sign should read "RUN TESTS BEFORE OPENING"', "What does it mean to calibrate a monitor?") are answered with the app's run words. Only a request to start or plan generation runs may be; quoted text and other questions go to the model as usual. The M5a cases of the bench must keep passing: "Should I calibrate this checkpoint?", "you could run a few tests", and an edit that comes with such a remark still gets made. Prefer missing a rare phrasing over replacing an ordinary reply.
11. bench/llm/run_grade.py:147: M5i must require the expected number of candidate images and a wait for each.
12. New: a lock on the whole Negative. Add `lock_negative: bool = false` to the plan and start bodies, keep it with the run, and refuse any change that alters the full negative sent (additions, removals, weights, preset tags). The interface will send it.
13. If the server already knows that an image or batch came from a private turn, planning or starting from it must be refused there too. If it doesn't know, don't invent storage for it; say so in the report (the interface is being fixed on its side).

Not wanted: the review's "pre-migration calibration" finding (no such rows exist; no compatibility code).
Also update docs/dev/llm-memory.md or CONTEXT.md only where behaviour written there changed.

## List B: interface fixes (done; line numbers at `b88c1598`)
Reproduce the code findings with a test first.

### Code
1. Conversation.tsx:530: an experiment can start from a private turn's image while Private is off, because the check looks at the branch baseline and not at the image chosen in the panel. Check the source really used, at plan and at start.
2. Conversation.tsx:487, useConversationRuns.ts:46: a slow Start saves its card in whichever conversation is open when the answer comes, and clears that one's message. Capture conversation, place in the log and message at Start. Clear the message only if it is still that text. Recover runs missing from the saved log from `GET runs?thread=` after a reload.
3. runs.ts:489: a locked Negative must be a field lock: send `lock_negative: true` in plan and start (the backend adds it), not tag by tag.
4. runs.ts:255: a read begun before an answer can overwrite the answer's result. Cancel reads before writing it, or drop older revisions.
5. runs.ts:158, Conversation.tsx:298, RunCard.tsx:75: ended cards go stale: refresh runs on run events and when an image is quarantined, deleted or its visibility changes; leave hidden or missing run images out of Compare; on a 404 show the card as gone and stop polling.
6. RunCard.tsx:200, runs.ts:511: Use on a calibration fills its checkpoint and values into a draft on another workflow. Use must switch to the run's own workflow, or be unavailable with a Tooltip saying why if it is gone.
7. Popover.tsx:28: Escape in the Time limit picker closes the whole panel; the innermost open control takes it first.
8. CalibrationHere.tsx:18: Manual mode polls every 4 seconds with nothing running. Use the shared background activity poll to notice a run.

### Screens (agreed with the owner's brief; keep the visual language, no new pills, captions or cards)
A. Verdict: no second pair of images. The strip stays in order, the two tiles are labelled Best and New, and right after the last tile comes one question in amber: "Is #4 closer to your goal than #3?" with Closer, Same, Worse filling the width. Beside it Compare opens the larger view of the two, where the same answers can be given. Drop the separate "Couldn't tell which is closer" line.
B. Approval: the held tile leads with the change in body size (Add "low visibility", Remove "x", "fog" 1 to 1.2, Replace "a" with "b"), then Approve and Skip, then "Full prompt" which opens the exact text to be sent with the change marked. No change line repeated below the buttons. Must read well in a narrow portrait tile and on a phone: let the held tile span two columns, or the full row when compact.
C. The run's header (goal on one line, count, mode, Pause, Stop, progress line) stays pinned at the top of the conversation while its card is in view. Slim, opaque, one row where it fits. Images keep their size and order.
D. Ended: one summary only, in place of the header counts: "Best #3 · 5 images · 1 failed · 2m 12s". Attempts and images aren't mixed and there is one time. Same source for the running count. An undecided comparison is "1 comparison undecided" or left out.
E. Ended: no repeated Start and Best pair. The winning changes with Use recipe, Continue from this and Compare with start stand right under the summary, before the strip. More than 6 images on a compact card: show Start, the best and the last two with "Show all 8 images"; order kept.
F. Phones: about 44 px touch height for verdict answers, header actions, approval buttons and viewer icons, without making them look heavier.
G. Calibration: "Choose a CFG" stands with the values it asks about and stays visible with the controls; the whole tile and its value row selects; the selected one has the experiment's outline; the button is "Choose steps" rather than "Next: steps".
H. The tile being made: "Generating #4 · 45%" in ordinary secondary text contrast.
I. Larger view: "Compare with best" instead of "Beside the best"; the other compare action gets a distinct name if it does something else.
J. Calibration's start button carries its cap: "Run up to 11 images".

Update the Playwright specs, component tests and docs/dev/e2e-scenarios.md to match. Retake the screenshots with the same names into the folder shots2/ beside shots/ (same script and states), look at every one yourself, and fix what looks wrong.
