# M2 memory verification

Two evaluations of the same self-hosted `google/gemma-4-26B-A4B-it` model, with one variant per turn (write temperature 0.7, edit temperature 0.2). The repository benchmark creates its own SQLite database, thumbnails and synthetic fixtures. It uses no personal examples, hosted models or generation queue, and it does not record token usage.

| Run | Turns | Scenarios x repetitions | Turn errors | Mean turn |
| --- | ---: | ---: | ---: | ---: |
| Independent, pre-fix | 87 | 29 x 3 | 0 | 4.29 s |
| Closeout, post-fix | 90 | 30 x 3 | 0 | 4.22 s |

Both ran on revision `7aae2232` with uncommitted M2 changes. The closeout backend and benchmark diff has SHA-256 `454a2130c66054bc1cfefac821decd5500d085329ad39e3d1e9342126d2a2011`.

## Result

Retrieval, sharing controls and privacy checks passed. **A saved default does not reliably come back after a one-off in the conversation history.** This misses the 95% target in [the plan](llm-memory.md#review-before-advancing) and is left open.

## Memory adherence

"Raw" is the model's first proposal. "Validated" is what the app returned.

| Check | Baseline raw | Baseline validated | Post-fix raw | Post-fix validated |
| --- | ---: | ---: | ---: | ---: |
| Film grain default | 2/3 | 2/3 | 3/3 | 3/3 |
| Backlight default | 3/3 | 3/3 | 3/3 | 3/3 |
| Explicit backlight override without grain | 3/3 | 3/3 | 3/3 | 3/3 |
| Film grain in explicit ideal context | 3/3 | 3/3 | 3/3 | 3/3 |
| Film grain resumed after a one-off | 2/3 | 2/3 | 0/3 | 0/3 |
| Wide shot resumed after a close-up | 0/1 | 0/1 | 1/3 | 1/3 |

Retrieval matched expectations in 30/30 baseline and 33/33 post-fix M2 turns. The right note reached the model in every miss, so the misses are model adherence.

The last two rows are not same-fixture comparisons. The baseline grain resumption fixture made two calls without passing the first turn to the second, so it measured the plain default again. The closeout fixture passes the earlier turn in the wording the app uses for a dismissed proposal. With that history the model treats "without film grain this time" as still in force, and sometimes says in its reply that it left the grain out as asked. The baseline framing figure is a single unseen probe. No stale close-up returned in the 3 post-fix framing turns, and the earlier close-up had landed in 2 of 3.

Other measurements of the two resumption cases, all with the closeout history wording unless noted:

| Variant | Grain resumed | Wide shot resumed | Kept |
| --- | ---: | ---: | --- |
| Earlier history wording, same prompts | 0/3 | 3/3 | n/a |
| Saved notes moved next to the request, run 1 | 0/3 | 3/3 | No |
| Saved notes moved next to the request, run 2 | 0/3 | 3/3 | No |
| The same plus a reworded expiry sentence | 0/3 | 1/3 | No |

Neither generic change moved grain, and framing swings between 1/3 and 3/3 on the same prompt, so both were reverted. No rule about particular tags or lighting was added.

In the app this history is narrower than in the benchmark. A turn that used a memory is left out of later history, so a global note only meets an old one-off when the earlier turn did not use it, for example after **Ignore for next turn** or before the note was saved.

## Branch and exception variation

The independent run found three scenarios below the M1 baseline. Later three-repetition runs kept moving, so the current code and the committed revision without these changes were run side by side with 10 repetitions each (60 turns, no errors).

| Check | M1 baseline (3) | Independent (3) | Closeout (3) | Committed code (10) | Current code (10) |
| --- | ---: | ---: | ---: | ---: | ---: |
| E5a warm branch, validated | 2/3 | 1/3 | 0/3 | 6/10 | 6/10 |
| E5a warm branch, raw | 2/3 | 1/3 | 1/3 | 6/10 | 7/10 |
| E5b no warm or lamp, validated | 3/3 | 1/3 | 2/3 | 9/10 | 8/10 |
| E5b no warm or lamp, raw | 3/3 | 2/3 | 3/3 | 9/10 | 10/10 |
| E6 adds people, validated | 3/3 | 2/3 | 2/3 | 5/10 | 8/10 |
| E6 adds people, raw | 3/3 | 2/3 | 3/3 | 5/10 | 8/10 |

At 10 repetitions this finds no regression from the M2 changes: the three-repetition figures were too small to read. The absolute rates for E5a and E6 are still well below target on both revisions. In the independent cold-branch run one raw edit used a tag that validation normalized to a lamp tag, which the stricter check flags.

## Privacy evidence

- Before the fix, Edit on a reloaded interrupted turn moved only the text back to the composer and cleared the send record, so private mode and exclusions were lost. The independent review found this. Retry kept them.
- Edit now carries private mode and exclusions into the saved draft, where they survive another reload. A failed typed send restores them, and editing a settled turn carries them too. Image attachment resets to opt-in. Unit tests cover the failed send and the settled turn, and `llm-memory.spec.ts` covers the two reloads.
- The independent history probe checked full and compact serialization and found none of six synthetic markers in either. The independent live probes withheld the stored-note marker for scope mismatch, ignore, private and forget. The private request's own text still went to the model. When an API caller replayed both markers in its own conversation text, both reached the model although nothing was retrieved. [Chat history boundary](llm-memory.md#chat-history-boundary) records the caller's responsibility.
- The closeout found that the uncommitted changes stopped the app's request from carrying the image and its prompt on the automatic review of a new output. The request carries both again, private turns carry neither, and a unit test covers it. The backend still passes the pixels to the model only when reference pixel sharing allows it.

## Limitations

- Small samples: three repetitions per scenario, one model, synthetic requests. Checks read explicit tags, not whether the picture is better.
- Saved defaults do not reliably return after a one-off (above). The follow-up request in the grain fixture repeats the one-off's subject almost word for word, so carrying "this time" over is a defensible reading.
- A global note matches every turn, and turns that used a memory are left out of history. With one saved, later requests carry little conversation history beyond the recipe and brief, and an open suggestion is not sent as open for refinement.
- Turns with an image the user attached are left out of history too.
- In chat, image pixels go to the model only when reference pixel sharing is on for that connection and memory is not paused. This covers the review of a new output as well as attached images. Hosted sharing is off by default, so a hosted model reviews from text alone until it is switched on.
- The composer always starts with attachment off, so **Attach the latest output to assistant requests** no longer ticks it in Conversation. The setting still drives automatic reviews and the Describe box.
- Private mode still sends the current message to the chosen model. Forget cannot retract earlier calls or text copied into a recipe.
