# M4 report: tag weights and checkpoint advice

2026-12-23. Criteria and implementation notes are in [llm-memory.md](llm-memory.md), "M4 checkpoint advice and tag weights". Model: self-hosted `google/gemma-4-26B-A4B-it`, synthetic isolated data, no image generation.

## Result

| Part | State |
| --- | --- |
| Weight edits in Conversation and Manual | Built |
| Checkpoint list, profile and chat comparison | Built |
| Trials from other conversations as evidence | Built |
| Recommending a checkpoint | Built, off (`advice.RECOMMEND`) |

**Why recommending is off.** Fitted on earlier images and checked on later ones, a switch draws more of the tags it was picked for. Over the whole prompt it wasn't shown to beat staying. Few images were available for the checkpoints in use. `bench/llm/strengths_eval.py` repeats the check.

## Live bench, merged code

| Set | Reps | Passed |
| --- | ---: | ---: |
| M4a to M4e, weights and plain edits | 10 | 160/160 |
| M4f to M4j, checkpoint questions and earlier trials | 10 | 98/100 |
| Refining, Conversation | 3 | 166/177 |
| Refining, Manual | 3 | 146/168 |

- The two misses in M4j2 were the grader's: "a lead rather than a rule" counted as claiming a rule. Fixed, and checked on both replies.
- Before the weight field, M4a to M4d passed 6 of 160 runs.
- Refining is in line with the code before M4 (10 reps: Conversation 551/590, Manual 479/560).
- M3d, several changes at once: 8 of 10 replies say which one helped can't be told. The others credit all of them together, none a single one.
- M3e1, no effect seen: 7 of 10 offer a cleaner next trial. None claims a lesson.
- M1 and M2: only the known gaps in the [M3 report](llm-memory-m3-report.md).

## Review, 2026-12-23

A code review and a design review of the merged code, each by an agent that didn't build it. Fixed, each with a test where it can have one:

- **Privacy:** a removed tag, or one with a qualifier, got past the sensitivity filter in trials from other conversations. The filter's text check missed both everywhere it is used. A reply that worded Scores stayed in the history a hosted provider could read. The comment on a private image's verdict read other conversations' trials.
- **Weights:** "reduce by 0.2" could raise a tag, percentages were read as weights, naming the present weight blocked the step, `fate (series)` was dropped in silence, and the reply could claim a value past the limit.
- **Cost:** looking up trials walked every image (0.18 s at 200,000). It now reads only the images they name.
- **UI:** the squares for "rarely" and "too little known" read the wrong way round, a resting pointer could move what Enter picks, and a long prompt pushed Scores out of view.

Left: a cut name can show a small gap at the cut, and the unfolded profile on a phone repeats the name under its row.

## A real library, 2026-12-23

Run on a copy of a real library with prompts and workflows from it, no generation. The synthetic cases had passed; these failed and are fixed:

- **Weights were refused in every workflow of the user's own.** A text encoder's file name wasn't recognised, and a workflow that runs elsewhere can't be followed. What can't be told now counts as reading them, and the workflow's setup has a box to say otherwise.
- **"Would X be better for this?"** wasn't read as a question about the checkpoint when X was only part of a file's name, and the model answered from hearsay.
- **The list said "rarely" where the profile said "usually"**, for tags the tagger misses and the image checks had found.
- **A tag drawn in 14 of 14 images read "sometimes"**, pulled down by the other checkpoints.
- **The reply gave a tag to the wrong checkpoint**, now and then, however the prompt put it. The app words the comparison itself now, and a reply that doesn't keep to it is replaced.

Known: images moved after they were made no longer count as made in their workflow.

## Limits

- Whether a workflow reads weights is told from its nodes and file names. A checkpoint with an encoder of its own and an unusual name can be judged wrongly.
- Some phrasings aren't read as being about strength ("lighten the rain", "push the fog a bit more") and get an ordinary edit.
- A negative preset's tags can't be weighed.
- Trials from other conversations match the words of the message, not the prompt: "a bit more" finds none.
- Bench replies vary little between reps, so ten runs carry less than ten independent samples.
