# Review of feature/llm, 2026-12-26

A read-only review of the whole branch before it goes to `main`: 223 commits, 625 files, about 94,000 added lines, read at 5cbc91ed. Same layout as `../refactor-pass/`. This file collates the results into themes and a work order.

105 findings: 5 high, 34 medium, 66 low (108 before three that two reviewers found on their own were joined). No code has been changed.

## Files

- `TRACKER.md`: status of every item, by work package, and the decisions to make first. Update it in the fixing commit.
- `README.md`: this file. Themes, work order, what was not covered.
- `bugs.md`: bugs, regressions and privacy gaps, most serious first.
- `catalogue.md`: every finding in full (problem, proposal, how it was verified, evidence), by ID.
- `findings.json`: the same as data.
- `raw-phase0/`: static-tool output (ruff C901, vulture, knip, jscpd) and the list of files the branch adds or changes.
- Screenshots named in the evidence are in `local-setup/llm-branch-review/` (not in the repo).

## How it was run

- Phase 0: static tools. jscpd finds only 7 literal copies and knip two unused exports, so the duplicates below are the same idea written twice, not pasted code.
- Seven reviewers, one job each: backend quality (Q1) and frontend quality (Q2) on Sonnet 5.6; bugs in the assistant's backend (B1), the generation backend (B2) and the frontend (B3), regressions against main (R) and UI and UX (U) on Opus 5.6. Q1, Q2 and B3 had a second pass over what their first skipped.
- U used the app in the e2e sandbox (fake ComfyUI and LLM) at 1440, 820 and 390 px. B1, B2, B3 and R reproduced many of theirs in throwaway tests on temp databases.
- The coordinator then checked all the high findings and most of the medium bugs against the code (*checked* in the tracker), and followed up three leads (C). Most quality and low findings are the reviewer's word: confirm each before acting on it.
- No full test suite was run: no code changed.

## What is sound

- The run engine: no double send, overspend or stuck run found by reading.
- Tag writes, transactions and thumbnail URLs follow the rules in CLAUDE.md in the code that was read.
- Conversation sync between devices, triage, undo, the feed cache and paging: traced, no bug found beyond those listed.
- What worked on `main` still does, except for the items in theme B. LangChain is an optional extra, so a plain install is not heavier.
- Main flows are usable end to end, and the phone layouts are good.

## Themes

### A. Private and sharing rules are checked reader by reader (P0)

Each feature asks for itself whether something may be sent, so some don't ask.

- The library search ignores the private mark (B1.1) and the taste setting (B1.3).
- Describe and AI checks ignore the image sharing setting, and automatic checks include private batches (B1.2).
- Pause means two things (Q1.1). A remote server behind an OpenAI-compatible address gets the defaults of the user's own (C.3).
- The mark itself can be lost: a request that ends cancelled or lost (B2.1), a library added inside the output library (B2.2).
- A private turn barely shows that it is on (U.4), and the README still promises that nothing is uploaded (R.4).
- Fix shape: one function that builds an image part and asks first, one SQL condition for "not private" used by every bulk reader, and the mark written into the image's own metadata.

### B. Work lost or changed without a word (P1)

- Two tabs: one conversation's recipe overwrites another's (B3.1).
- Character LoRA picks from v0.1.0 are dropped on upgrade (R.1). A LoRA known only from NoobAI is left out with Illustrious (R.2).
- Retry drops brief notes (B3.2), Edit drops typed text (B3.5), edits made while a model page saves are lost (B3.7).

### C. What the assistant learns from is skewed (P1)

- Run images count as habits (B1.5), retried images count twice (B1.8), LoRAs in the prompt are left out of comparisons (B2.4).
- A negative fix is judged backwards (B3.4). The usual negative mixes up versions of a checkpoint and reads hidden images (Q1.9, Q1.20).
- Fix shape: one "images that count" condition (visible, not from a run, not private, each once).

### D. Tablet width (P2)

Layouts choose by window width, not by the room they have, so with the sidebar open 820 px is worse than a phone: Settings (U.2), Conversation (U.6), Models header (U.19), and the calibration heading over the page header (U.3).

### E. States that are hidden or wrongly explained (P1, P2)

- Queue's wrong reason (U.1), ComfyUI away on Models (U.9), Configure LLM on a read error (U.17), a waiting experiment (U.15), the ring on a batch thumbnail (U.10).
- Focus and announcements after an action (U.7, U.8).
- Amber "Missing" on prompts that lack nothing (U.5).
- Two names for one thing: Check and Analyze image (U.11), Per request and Batch size (U.12).

### F. Big files (P3, P4)

- `Conversation.tsx` (1018 lines) with its types in `components/` (Q2.1, Q2.3). Splitting it is also what stops every keystroke redrawing the chat (Q2.2) and lets Generate and the image view load less code (R.3: 73 to 216 kB and 55 to 107 kB gzip).
- `writer.py` (3281 lines) is four modules (Q1.3), and `write()` and `edit()` assemble a turn separately (Q1.2). `experiment.py` (Q1.7) and `brief.py` (Q1.13) pay too; `runs/engine.py` and `jobs.py` less (Q1.18, Q1.23).

### G. The same thing written more than once (P4, P5)

- Backend: LLM failure kinds (Q1.4), the optional ONNX models (Q1.6), reading and changing prompt terms (Q1.11, Q1.12, Q1.19), word matching (Q1.16), trial counting (Q1.21), when a mean score shows (Q1.10).
- Frontend: segmented controls (Q2.8), zoom box (Q2.9, Q2.26), drawers (Q2.10), popover (Q2.14), disclosures (Q2.21), thumbnail hooks and fallbacks (Q2.5, Q2.11), weights in text (Q2.12), counts, copy and swipe (Q2.15, Q2.24, Q2.22).
- Both sides without a shared fixture: which base models fit (Q2.6), memory facets and limits (Q2.7).

### H. Dead code and docs (P6)

Uncalled routes and an unread revision history (Q1.14), a backfill only this branch's databases need (Q1.15), constants nobody reads (Q1.24), undocumented `LLM_*` settings (R.6). CHANGELOG's Unreleased section is empty for the branch; the release skill writes it.

## Suggested work order

1. The decisions at the top of `TRACKER.md`.
2. P0 and the high and medium items of P1, a failing test first for each. This is what should hold up the merge to `main`.
3. The low items of P1, and P2.
4. P3 to P6 can follow the merge. P3 first: it is the only structural work a user would notice.

## Not covered

- Real models, a real ComfyUI and a large real library. Slow queries were judged by reading, but for R.5.
- UI: onboarding's ComfyUI and AI tagging steps, checkpoint advice, memory suggestions and patterns, automatic checks, hosted consent, notification settings, workflow rules; LoRA, embedding, workflow and character pages below desktop width; a screen reader or a real touch device.
- Backend quality: `memory.py` beyond retrieval, `conversations.py`, `trial_store.py`, `vocab.py`, `outlines.py`, `remix`, `comfy_client`, generator setup. B1 and B2 read most of these for bugs.
- Wheel contents and Docker image size.
