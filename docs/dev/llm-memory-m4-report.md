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

## Limits

- Whether a workflow reads weights is told from its nodes and file names. A checkpoint with an encoder of its own and an unusual name can be judged wrongly.
- Some phrasings aren't read as being about strength ("lighten the rain", "push the fog a bit more") and get an ordinary edit.
- A negative preset's tags can't be weighed.
- Trials from other conversations match the words of the message, not the prompt: "a bit more" finds none.
- Bench replies vary little between reps, so ten runs carry less than ten independent samples.
