"""Runs (docs/dev/llm-memory.md, M5): work the user approves once and the
server then queues by itself, one image at a time, inside a budget. A **sweep**
(calibration) tries a setting's values and the user picks; an **experiment**
changes a prompt towards a goal.

- :mod:`.model`: the states, a run and its steps, and the **planner** seam:
  what a kind of run answers when asked what comes next. Pure.
- :mod:`.permit`: whether a recipe about to be queued is one the user
  approved. Pure.
- :mod:`.store`: the rows and every change of state, each one transaction.
- :mod:`.engine`: Start, and the loop that queues, settles and stops.
- :mod:`.sweeps`: the values to try, and the sweep's planner.
- :mod:`.experiments`: an experiment's best image, and the verdicts on the
  others. Pure.
- :mod:`.calibration`: what was picked, and the offer to calibrate.
- :mod:`.views`: a run as the API answers it.

Nothing here knows of an LLM: a kind that needs one registers its planner
(:func:`.engine.register`) from outside.
"""
