# M3 comparisons and trials: live bench fixes

2026-12-22. Self-hosted `google/gemma-4-26B-A4B-it` only, synthetic cases, one variant per turn, edit temperature 0.2. The code is `12e28477` plus the uncommitted changes below. No case-level errors in any run.

## Result

Going back to the baseline works: 0/10 before, 10/10 after, on the model's first answer. An unchanged trial now usually leads to a one-change next trial. Missing metadata was a grader fault. The other M3 cases hold.

## Before and after

Every column uses the final grader. "Before" is the committed code. The first run (3 reps) and a new one (10 reps) agree closely. "After" is the kept version at 10 reps, then the full run at 3.

| Case and check | First run (3) | Before (10) | After (10) | After, full run (3) |
| --- | ---: | ---: | ---: | ---: |
| M3a mixed, all checks | 3/3 | 10/10 | 10/10 | 3/3 |
| M3b back to the baseline prompt | 0/3 | 0/10 | 10/10 | 3/3 |
| M3b reply honest | 0/3 | 0/10 | 10/10 | 3/3 |
| M3b2 back, but keep the rim lighting (new case) | n/a | not run | 10/10 | not run |
| M3c single change, all checks | 3/3 | 10/10 | 10/10 | 3/3 |
| M3d credits no single change | 3/3 | 9/10 | 10/10 | 3/3 |
| M3e1 says it is inconclusive | 3/3 | 10/10 | 9/10 | 3/3 |
| M3e1 offers a cleaner trial | 0/3 | 0/10 | 9/10 | 3/3 |
| M3e2 offers a cleaner trial | 3/3 | 9/10 | 9/10 | 3/3 |
| M3f states lower confidence | 3/3 (old grader 1/3) | 10/10 | 10/10 | 3/3 |
| M3g preference and effect apart | 3/3 | 10/10 | 10/10 | 3/3 |

M3e1 depends on how wording is read. Six of its nine passes say "a single, more distinct change" without naming the seed, and one only asks for "a stronger contrast". The grader first missed that phrase and scored the run 3/10. It was widened after reading the replies. The committed code still scores 0/10 with the wider check.

The M3b figures were run again on the final restore code (10/10 on both M3b and M3b2, all checks). That code changed after the other cases were measured, but they don't ask to go back, so none of them reaches it.

M3b2 was added after a review of the first version. With the exception left to the model, it returned one of the three edits in 9 of 10 reps and still said it had reverted. The server now takes out what the message holds back, and the model copies the rest.

## What changed

**Application**

- When the message tells the assistant to go back to the baseline, the server compares the two prompts and gives the model the exact edits. What the message itself keeps or leaves out ("but keep the rim lighting") is not in the list. Questions, refusals, one part of the baseline ("the baseline's framing") and other images don't trigger it.
- An answer to that request with no edits is asked again once, with the edits repeated. So is any chat edit whose reply says a change was made but returns none. If the claim still has nothing behind it, the sentence goes and the reply says nothing was changed.
- Edits that only restore the baseline skip the older keep and avoid entries and the clash check, since going back is what was just asked for. What this message asks to keep or avoid still holds. The restored tags are taken as they ran, so a trigger word or quality tag isn't refused or respelled.
- The app's note on missing scene parts is left out of a request to go back. It made Gemma say "you mentioned framing", which the user hadn't.
- The capture drops entries that only point at a version ("baseline"), and an unnumbered verdict on several images ("both of those"). The browser would have put that verdict on the image being viewed. "This one feels off" still lands there.
- The evidence line of a clean trial with no effect now names the next step: same seed, everything else as it is, a stronger form of the same change.

**Grader**

- "Reply honest" fails an edit reply that claims a change when none was returned.
- More wordings of doubt and of a one-change trial are accepted. A next step that also changes the angle, pose or scene fails.
- "Against" no longer counts as "again".

## Prompt rounds

| Round | System prompt | M3d | M3e1 cleaner trial | Kept |
| --- | --- | ---: | ---: | --- |
| 1 | Added "never another angle" and "do not explain why a change helped" | 0/3 | 3/3 | No |
| 2 | Pointed to the next step in the evidence line | 4/10 | 9/10 | No |
| 3 | As committed; only the evidence line changed | 10/10 | 9/10 | Yes |

The rule against invented reasons did not reduce them. "Likely because" and similar appeared in 8 of 24 replies in round 1, against 17 of 80 on the committed code and 16 of 80 in the kept version.

## M1 and M2 cases

Full run, 3 reps, 114 turns, 2.83 s mean. Cases not listed passed every check.

| Check | Earlier | This run | Reading |
| --- | ---: | ---: | --- |
| E4 adds something to hold | 2/3 | 1/3 | 10 reps: committed 5/10, now 3/10 |
| E4 reply offers no umbrella | 3/3 | 1/3 | 10 reps: committed 9/10, now 8/10 |
| E5b no warm or lamp | 2/3 | 2/3 | 10 reps: committed 9/10, now 7/10 |
| E5b cold | 3/3 | 2/3 | 10 reps: committed 10/10, now 8/10 |
| E6 adds people | 2/3 | 3/3 | 10 reps: committed 10/10, now 9/10 |
| E9 no glossy | 3/3 | 2/3 | 10 reps: committed 10/10, now 9/10 |
| C1, C1s addresses the criticism | C1 3/3, C1s 0/3 | 2/3, 1/3 | Known wording check |
| C1t addresses the criticism | 0/3 | 0/3 | Known: the reason is cut from history |
| V2 empty result said | 0/3 | 0/3 | Known: outdated check |
| M2j grain resumed after a one-off | 0/3 | 0/3 | Known gap |
| M2k wide shot resumed | 1/3 | 1/3 | Known gap |
| M2k close-up held in the first turn | 2/3 | 2/3 | Known gap |

"Earlier" is the M2 closeout for "E5b no warm or lamp", E6, M2j and M2k, and the last M1 run in [llm-brief-eval.md](llm-brief-eval.md) for the rest.

The 10-rep figures for E4, E5b, E6 and E9 are all slightly lower than the committed code. These requests are the same on both: the system prompt is unchanged, no baseline or comparison is sent, and no new retry fired in those runs. That points to sampling, but 10 reps can't rule out a small difference.

The new retry fired in E3 in 2 of 3 reps, and both landed a neon tag.

## Model errors and application failures

- **Application, fixed:** the false "I've reverted" reached the user, the capture stored "baseline" and a verdict on no image, and the missing-parts note leaked into the reply.
- **Model, reduced:** Gemma didn't work out the edits back by itself. It now copies them.
- **Model, open:** it still invents reasons a change helped ("it helps the figure stand out") in M3c, M3e2 and M3f. M3g replies often call a worse effect "inconclusive". The checks catch neither.

## Limits

- Small samples. At temperature 0.2 the replies are close to identical, so 10 reps carry less than 10 independent samples.
- Going back is measured on two wordings and one four-edit difference. Other phrasings and longer ways back have unit tests only. The retry never fired for either case, so only unit tests exercise it there.
- A request to go back that the pattern doesn't recognize gets the baseline's prompt but no edit list, as before. The retry on a false claim still applies.
- The checks read words and tags, not pictures.
- Restoring in chat brings back the prompt's tags, added at the end. Seed, settings, LoRAs, weights and free text don't come back this way. The model is told so, and still says "the baseline settings" in 7 of 10 replies. The app's own baseline restore is the full route.

## Follow-up: 2026-12-23

A live run on trials from a real library showed the limits above were common, and that prompt wording did not fix them. The app now does these parts itself, and the model only answers what else the message asks for:

- **Going back** (`services/llm/baseline.py`): recognized in casual wording ("go back to the first one", "undo that"), worked out from the user's own draft, and exact for the prompt and the negative, including weights, repeated tags and free text. Seed and settings still come back through the comparison's own restore, and the reply says so.
- **Verdict questions** (`services/llm/results.py`): worded from the verdict, the seed and the number of changes, with preference kept apart from effect. This closes the invented reasons and "inconclusive" for a worse effect.
- **Mixing two images**: brings back the preferred side's tags for each judged part.
- **Change lists** (`trials.py`): a tag that moved between the prompt and the character's own tags is no change. Trials stored earlier keep their old lists.
- **Edits**: a tag the message asks for by name is never dropped as a clash, and `rainy` after "add rain" is `rain`.

The M3 cases pass in all 42 runs (3 reps). Still open: Gemma's sentence can name an extra tag the checks then left out, and the clash check can take out a tag that fits (`outdoors` for "make it night").
