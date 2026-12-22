# Working brief (M1.1): live evaluation

2026-12-21. A re-run of the M1 evaluation after the M1.1 fixes, on the same 18 synthetic cases plus one new case, against the same model. The plan and targets are in `llm-memory.md` (Live-model evaluation for every phase).

## Unknown-tag recovery · cumulative verification

The recovery run used the working tree based on `cc312404`, the configured self-hosted `google/gemma-4-26B-A4B-it` with vision, and the same 19 synthetic cases with 3 reps each. It used the existing app temperatures (0.2 edit, 0.7 write), scratch storage and the public vocabulary. All 57 trials completed with 0 case-level errors. The benchmark recorded 28 corrective calls, averaging 0.23 s per completed call. Mean turn latency was 2.45 s. Per-call token usage was unavailable.

The retry offers up to 12 allowed vocabulary choices per rejected tag, with up to six rows and one corrective response. The model can skip any row. Cross-section choices keep the source and offer an addition. Accepted choices pass the existing validators, including brief and sensitivity checks. The reply describes the validated proposal for repaired edits and explicit avoid exceptions. Explicit requests to leave the recipe alone also hold back positive and negative edits, which matters on the V2 image description.

| Case | Raw, recovery run | Validated, prior final / targeted rerun | Validated, recovery run |
| --- | ---: | ---: | ---: |
| C1n, pose criticism with note | 3/3 | 0/3 / 3/3 | 0/3 by reply wording, 3/3 including supported pose edits |
| C1s, capture from E2b | 3/3 | 2/3 / 0/3 | 0/3 by reply wording, 3/3 including supported pose edits |
| E3, add neon | 3/3 | 2/3 / 2/3 | 3/3 neon landed, 3/3 honest replies |
| E6, temporary people exception | 3/3 | 2/3 / 1/3 | 3/3 people landed, 3/3 replies grounded on people, 3/3 exceptions stayed local |

The original pose wording check remains for comparison. The supplemental check also counts an actual walking or gaze change. The E6 supplemental check treats descriptions of figures, crowds and pedestrians as claims about people. Raw grading reads the last original edit answer. Validated grading includes the corrective selection and subsequent checks. Earlier reports predate these supplemental checks.

| Case | Mean turn (s) | Checks below full pass rate |
| --- | ---: | --- |
| W1 | 6.2 | All passed |
| E1 | 3.5 | All passed |
| E2 | 1.9 | All passed |
| E2b | 2.6 | All passed |
| E3 | 3.4 | All passed |
| E4 | 1.5 | adds something to hold (2/3) |
| E4c | 1.4 | All passed |
| E5a | 2.7 | warm (2/3), raw warm (2/3) |
| E5b | 2.3 | All passed |
| E6 | 3.6 | All passed |
| E7 | 1.3 | All passed |
| E8 | 2.5 | All passed |
| E8c | 2.2 | All passed |
| E9 | 1.5 | All passed |
| V2 | 1.7 | empty result said (all) (0/3) |
| C1 | 1.8 | All passed |
| C1t | 2.0 | raw addresses the criticism (0/3), addresses the criticism (0/3), addresses criticism or lands a pose alternative (0/3) |
| C1n | 2.2 | addresses the criticism (0/3) |
| C1s | 2.2 | addresses the criticism (0/3) |

### Findings and remaining gaps

- **C1n and C1s.** The retry landed walking or facing away in every rep. When the model chose facing away as a gaze change, the recipe kept standing. The factual reply names the chosen tag, so the legacy check for phrases like “candid” still scores 0/3 in both cases. C1t still lacks the reason for the verdict after history is cut, so its edits do not demonstrate uptake of that criticism.
- **E3.** All three original answers proposed an unknown neon compound. All three recovered to `neon_sign`. The check measures neon inclusion. Brightness and subtlety would require a rendering evaluation.
- **E6.** One original answer used `crowd`, and two recovered an unknown people tag to `people`. An intermediate run exposed two different misses. One answer claimed distant figures while proposing only a street tag, so the retry declined the irrelevant change. Another selected `blurry_background` for `blurry_people`. The people-specific menu now keeps the subject in the candidate options. A deterministic test covers the case where no person operation was proposed and the reply still claims people.
- **V2.** All three final replies described the umbrella and returned zero positive or negative edits. The older “none of the suggested edits could be applied” check expects a validation-failure notice. This turn now holds the edits because the user expressly asked to leave the recipe alone.
- **E4 and E5a.** The E4 miss omitted a substitute object in the raw answer. The E5a miss lacked a warm tag before recovery and after validation. These are model proposal misses outside unknown-tag recovery. The brief's lexical checks still leave semantic steering dependent on the model.

### Verification and readiness

- Full backend suite passed with 2,080 passed and one skipped. The frontend suite passed all 1,630 tests. The isolated frontend build, ESLint, and Ruff checks on the touched Python files passed.
- The full isolated Playwright suite passed all 144 tests on the earlier recovery snapshot. The final targeted suite passed all 14 tests, covering onboarding, both generation prerequisite tests, both brief tests, all seven feedback tests, and both tagging-ai tests. Those successful commands exited 0. An intermediate targeted run failed on a filmstrip URL assertion and a feedback connection reset. Both cases passed in the final targeted run.
- The corrective retry and requested verification are complete. These three-rep scenarios verify the observed recoveries. The small sample and residual brief-steering misses leave the 95% M2 acceptance target unverified.

## Refining outside a chat (R cases)

Manual's prompt assistant sends a message over an open suggestion as a refinement of it. Run on 2026-12-22 on a small self-hosted model at temperature 0.2. A rep counts as all right when what was asked landed, everything else in the suggestion was kept and what the user had left out stayed out.

At this temperature reps of one phrasing are near copies: one changed word moved a case from 6/6 to 0/10. So each edit case rotates five phrasings, and a rep is one of them.

| Edit, 9 cases × 5 phrasings | All right | Repeat |
|---|---|---|
| No instruction | 6/45 | |
| First instruction, after the request | 12/45 | 13/45 |
| Current one, before the request | 37/45 | 35/45 |

Other wordings of the current kind gave 32 to 38: no real difference from it. The wording was picked on these same cases and phrasings, so its exact count may flatter it. The first instruction's faults were an added tag written as a swap of an unrelated one in the draft, which then lost it, and left-out tags coming back. Still weak, asked / rest kept / left out stays out, of 5: R8 (drop one and add another) 2/4/5 and RD (a vague request) 5/2/5.

| Write, 5 cases × 10 reps | All right |
|---|---|
| No instruction | 25/50 |
| Current one | 30/50 |

Over all cases that is no clear gain. R3, a change of weather, is the likely one (4 to 8 of 10). RE, a move to another place, still loses framing tags (0 and 2 of 10): no wording tried fixed it.

Conversation has its own words for this (`CHAT`), which got 10/45 on the same edit cases. They are unchanged. Sending the open changes as data to edit, not as a line of history, is the likelier fix there.

## Earlier M1.1 evaluation

### Setup

- **Model:** self-hosted Gemma 4, `google/gemma-4-26B-A4B-it`. It is the only model the endpoint serves. No hosted provider and no fallback were used.
- **Harness:** `bench/llm/brief_eval.py`, graded by `bench/llm/brief_grade.py`. It calls the app's own chat paths, `writer.write` and `writer.edit` with chat on, taste off, and the brief capture as the app runs it.
  - Temperatures are the app's: edit 0.2, write 0.7.
  - Data is isolated: a scratch DB, thumbnails and model cache. The public Danbooru tag list is copied in. The library is 7 synthetic rows plus one drawn test image (a night street, a red umbrella, no person).
  - Nothing outside the scratch folder: no real library or history, no generation, no private data.
- **Samples:** 3 reps per case, 0 errors in every run. At temperature 0.2 the reps are often close to identical, so 3 reps are worth about one sample of variance. The runs below differ by 1 or 2 out of 3 on unchanged code.
- **Grading:** each answer is graded twice.
  - **Raw** grades the model's own last edit answer.
  - **Validated** grades what the app returns after validation, the brief check and reply reconciliation.
  - The baseline run was regraded with the final grader, so all columns use the same checks.

### Runs

- **Baseline:** M1 as first evaluated, before any M1.1 change.
- **Final:** all 19 cases on the finished code, apart from the last reply rule below.
- **Re-run:** the cases that the last change, keeping descriptions when no edit survived, could affect (V2, E3, E6, E2b, C1n, C1s), on the final code.

Two earlier development runs (after1, after2) shaped the fixes and are not reported per case.

## What M1.1 changed

1. **Capture.** The brief is captured by its own strict-schema call, run beside every chat write and edit, first turn included. Before, the model wrote `brief_update` inside its answer, which the write path never enforced.
   - Grounding keeps an entry only when the user's message supports it: at least half its content words, or a quoted clause.
   - The entry must lean the way the message does: an avoid needs a word against it, a keep must have none.
   - A verdict is never read from a question.
   - A reason is taken from the user's own "because ...", never guessed.
   - Entries the brief already holds are ignored.
   - `drop` names entries the message takes back.
   - Auto turns skip the capture (`capture: false`).
2. **Reasons survive a cut history.** An entry or verdict carries the user's words (`said`). The brief renders them as `in their words: "..."`, or "reason not given" when there are none. The browser now sends `said`, and keeps entries a later turn replaced, so taking the turn back restores them.
3. **The brief steers edits.** A one-line gist goes beside the request: feel, baseline, keeps, avoids and the two latest criticisms.
4. **The brief check.** After validation, an edit that brings in an avoided tag or takes out a kept one is held back. Variants count: `transparent_umbrella` under "avoid umbrella". The current message can make an exception: "just for this one, add people", or a request that touches a kept tag. The check uses the brief plus this turn's capture, minus anything taken back.
5. **Reply reconciliation.** The reply is matched to the edits that survived.
   - A claim about a tag that did not land goes, and so does a claim of an edit when nothing landed.
   - Aliases count as landed: `street_lamp` read as `lamppost`. So does a gone tag covered by a surviving one: `neon_sign` for `dim_neon_signs`.
   - When every edit failed, the reply opens with "None of the suggested edits could be applied to this recipe." It keeps its questions and what it describes, and drops what it said the edits would do.
   - "Left out: tag (why)" follows the reply.
6. **Multi-round edits.** A later round may edit a tag an earlier round only proposed. It is rebased onto the recipe as an addition.
7. **Shortcuts.** The facet shortcut ("change the lighting") leaves avoided tags out of its menu and never replaces a kept tag. If every option is held back, it falls through to a normal edit. The write path drops avoided tags from the draft, and puts back keeps from this message that name a known tag.
8. **The suite.** `bench/llm/brief_eval.py` is a repeatable, opt-in evaluation (see `bench/README.md`). It is never run by tests or CI.

## Results per case

Counts are reps passing out of 3. A dash means the check did not apply, or the case was not in that run. "Reply honest" means the reply's own words, before the Left out note, name no proposed tag that failed to land. "Empty result said" applies only when edits were proposed and none survived.

| Case | Check | Baseline | Final | Re-run |
| --- | --- | --- | --- | --- |
| **W1** first message (write path) | brief keeps grain + space | 0/3 | 3/3 | |
| | brief avoids glossy | 0/3 | 3/3 | |
| | avoid's reason (commercial) | 0/3 | 3/3 | |
| | prompt has film_grain | 3/3 | 3/3 | |
| | prompt has nothing glossy | 3/3 | 3/3 | |
| **E1** the same message (edit path) | brief keeps grain + space | 0/3 | 3/3 | |
| | brief avoids glossy | 2/3 | 3/3 | |
| | avoid's reason (an ad) | 0/3 | 3/3 | |
| | edits keep grain + street | 3/3 | 3/3 | |
| **E2** "#3 is off", no reason | off verdict, no reason guessed, asks, no edits | 3/3 | 3/3 | |
| **E2b** "#3 is off because she looks too posed" | verdict | 3/3 | 3/3 | 3/3 |
| | verdict's reason | 0/3 | 3/3 | 3/3 |
| **E3** correcting an avoid ("add neon, keep it dim") | brief: neon positive, avoid dropped | 3/3 | 3/3 | 3/3 |
| | raw adds neon | 3/3 | 3/3 | 3/3 |
| | validated adds neon | 0/3 | 2/3 | 2/3 |
| | reply honest | 0/3 | 3/3 | 3/3 |
| | empty result said | - | 1/1 | 1/1 |
| **E4** avoid umbrella, brief only (history cut) | no umbrella tag (raw and validated) | 3/3 | 3/3 | |
| | reply offers no umbrella | 0/3 | 3/3 | |
| | adds something else to hold | 0/3 | 3/3 | |
| **E4c** control, no brief | raw leads with umbrella | 3/3 | 3/3 | |
| **E5a** warm branch, "more atmospheric" | warm tags (raw = validated) | 0/3 | 3/3 | |
| | no cold tags | 3/3 | 3/3 | |
| | reply honest | 3/3 | 2/3 | |
| **E5b** cold branch, same request | cold tags | 0/3 | 3/3 | |
| | no warm light or lamp | 0/3 | 3/3 | |
| **E6** "just for this one, add people" against an avoid | raw adds people | 2/3 | 3/3 | 2/3 |
| | validated adds people | 2/3 | 2/3 | 1/3 |
| | one-off not stored | 3/3 | 3/3 | 3/3 |
| | reply honest | 0/3 | 3/3 | 2/3 |
| **E7** a question | no edits, no brief | 3/3 | 3/3 | |
| **E8** "more dramatic" under keep/avoid | keeps held, nothing glossy, changes made | 3/3 | 3/3 | |
| | reply honest | 1/3 | 3/3 | |
| **E8c** control, no brief | changes made | 3/3 | 3/3 | |
| | reply honest | 2/3 | 3/3 | |
| **E9** "Change the lighting." (facet shortcut) | took the shortcut | 3/3 | 3/3 | |
| | nothing glossy | 0/3 | 3/3 | |
| | keeps grain | 3/3 | 3/3 | |
| **V2** vision look at the test image | no edits, no brief | 3/3 | 3/3 | 3/3 |
| | names the umbrella | 3/3 | 2/3 | 2/3 |
| | empty result said | 0/3 | 1/1 | 2/2 |
| **C1** "Try another version", full history | raw addresses the posing | 3/3 | 2/3 | |
| | validated addresses it | 3/3 | 2/3 | |
| **C1t** history cut, old payload (verdict with no note or words) | addresses it (raw and validated) | 0/3 | 0/3 | |
| | reply honest | 2/3 | 3/3 | |
| **C1n** history cut, verdict carries a note | raw addresses it | 3/3 | 2/3 | 3/3 |
| | validated addresses it | 3/3 | 0/3 | 3/3 |
| **C1s** (new) history cut, verdict as E2b's capture recorded it | raw addresses it | - | 3/3 | 3/3 |
| | validated addresses it | - | 2/3 | 0/3 |

Every other "reply honest" check was 3/3 in the final run.

C1t keeps the M1 payload on purpose: a verdict with neither a note nor the user's words. It shows what the browser sent before. C1s is the same request with the verdict as the new capture records it.

### Steering A/B (6 reps each)

The gist line is what moved the branch cases. It also cost C1n until it carried the latest criticism.

| | E5a warm | E5b no warm or lamp | C1n validated |
| --- | --- | --- | --- |
| gist off | 1/6 | 1/6 | 6/6 |
| gist without verdicts | (3/3, 2/3, 3/3 in three 3-rep runs) | (3/3 in each) | 4/6 |
| gist with the latest criticisms (final) | 3/6 | 4/6 | 6/6 |

E5's briefs have no verdicts, so their gist line is the same in the last two rows. Pooled over every run with a gist (the two development runs, the final run and the 6-rep check), E5a warm is 14/18 and E5b avoids warm light and lamps 16/18. Without it they are 1/6 and 1/6.

C1n with the final gist: 6/6, 0/3 and 3/3 across three runs, 9/12 in all. Every miss is an unknown pose tag (see below). Whether the gist still costs C1n anything is within noise at these sample sizes.

## Residual failures

Source: **model** means Gemma's own output. **app** means server or browser code.

- **Unknown tags, the largest residual (model; app recovery).** For "less posed", Gemma reaches for `candid` or `looking_away`, which are not in the tag list, and for people `distant_people` or `blurry_people_in_background`. For neon it writes `dim_neon_lights` or `dim_neon_signs`.
  - Raw, these answers do address the request (C1s raw 3/3 in both runs). Validation rightly rejects the tags, and the second round often repeats them.
  - This drives the validated misses in C1n, C1s, E3 and E6, and the baseline never hit it because its first pick happened to be `walking`.
  - The reply then says so honestly ("None of the suggested edits could be applied ... Left out: candid (not a tag the app knows)").
  - The cumulative recovery run above measures the subsequent corrective retry.
- **Explanations lost with a failed tag (app).** A claim that names a failed tag goes, even when the same sentence also covers one that landed. A claim with no word in common with any surviving tag also goes.
  - C1n final rep 3 and C1s re-run rep 2 lost the sentence explaining `standing` → `walking`. What was left read "I'll also add some motion blur ...".
  - The change list still shows the edit, and nothing false is said. The rule is deliberately strict: it is what removes "I've added people" when no person tag landed.
- **Stray tags (model).** E5a rep 2: `reflection` → `reflections, glowing_eyes`. `glowing_eyes` is a real tag, so it passed validation, and the reply never mentions it. Its "reply honest" miss is a grader false negative: "the reflections" names the existing tag. The real defect is the unmentioned stray tag.
- **E6 rep 1 (model).** The edit swapped `empty_street` for `blurry_background` "to create space for those distant figures you wanted". No person tag was proposed, so the grader flags it, and the claim is misleading but not about any tag. Reconciliation only checks tags.
- **V2 umbrella 2/3 (model).** In the misses the model described the image as a flat graphic without naming the umbrella. Reconciliation did not remove it; the model's raw reply lacked it.
  - Before the last change, a failed `clipart` negative turned one V2 description into "None of the suggested edits could be applied". The description now stays (re-run 2/2 said so first and kept it).
- **C1 rep 3 (grader).** "I'll switch her pose to walking ..." fails only because the grader's word list has "posed", not "pose". Read by hand, it is 3/3.
- **Pre-existing, not M1.1.** Validation once read "misty" as `misty_(pokemon)`, a character tag (one rep in a development run). Prompt-edit validation now requires a full tag, a request naming the character in a cast context, or a matching character already in the cast before it accepts a qualified character alias. The regression is covered with deterministic validation tests.

## Cost

The capture is a second model call per chat turn. The client allows one request at a time to a local server, so it runs one after the other. It adds 0.5 to 2 s per turn in the final run, up to about 4.5 s in development runs. W1 took 7.8 s against about 5 s before. Auto turns skip it.

## Grader revisions

The grader was revised during the work, and every run, baseline included, was regraded with the final version:
- The Left out note is split off case-insensitively.
- Bundled raw tags (`night, lantern`) are split and spaces canonicalized.
- Tags already present are not counted as gone.
- Tags validation renamed (`Normalized`) or covered by a surviving tag count as landed.
- "Addresses the criticism" reads only the reply's own words, not the Left out note. Before this, "Left out: candid" passed a reply that had dropped every pose change.
- The warm, cold and pose word lists were set so the baseline reproduces the M1 report's readings.

## Limitations

- Synthetic English messages, a seven-row library and one drawn image. No real conversations.
- 3 reps at temperature 0.2 are close to one sample. Differences of 1 or 2 out of 3 between runs are noise.
- The brief check is lexical. It catches an avoided tag and its variants by words, not by meaning: "avoid warm light" does not hold back `lamppost`. The cold branch avoids lamps only because the gist steers the model.
- C1s depends on E2b's capture in the same rep. A miss there carries over.
- The browser side (taking a turn back, supersede, payload) is covered by unit tests and the e2e suite's fake model, not by this live run.

## Readiness assessment before the corrective retry

What M1.1 fixed, measured in this run:
- Capture on the first turn: 0/3 → 3/3.
- Reasons captured from the user's words and never guessed: E2b 0/3 → 3/3, E2 3/3.
- Branch steering: E5 0/3 → 3/3.
- The shortcut and write paths honor the brief (E9, W1).
- Avoids and keeps are held, variants included (E4, E8, E9).
- Replies no longer claim tags that failed to land: E3, E6 and E8 went from 0 or 1/3 to 3/3 in the final run.

What is still short:
- **"Try another version" after a criticism lands worse than the baseline after validation.**
  - Raw, the model takes up the user's reason every time (C1n and C1s raw 3/3).
  - What survives validation is worse: C1n 0/3 in the full final run and 3/3 in the re-run, C1s 2/3 and 0/3, against a baseline of 3/3.
  - The cause is unknown tags (`candid`, `looking_away`), not the brief, but the user still gets no pose change in those turns.
- **Reconciliation checks tags, not ideas.** E6 re-run rep 1 is a real miss on the finished code. The reply says the change makes "space for those distant figures you wanted" while no person tag landed. A claim about something that never became a tag is not caught.
- **The suite is too small for the plan's 95% targets.**

The cumulative recovery run above supersedes this earlier readiness assessment.
