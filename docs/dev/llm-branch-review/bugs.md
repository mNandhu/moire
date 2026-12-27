# Bugs found by the feature/llm review

Bugs, regressions and broken privacy rules, most serious first. *Checked*: confirmed by the coordinator in the code or on the screen; the others are the reviewer's claim (many were reproduced in throwaway tests: see *Verified* under the ID in catalogue.md). Strike a line through when it is fixed, with the commit.

## High

- **B1.1** The library search hands prompts of private images to a hosted model (conf high, S, *checked*)
- **B1.2** Images are sent to a hosted provider with 'Sending images' off: Describe box and AI checks (conf high, M, *checked*)
- **B2.1** A private batch's image has no private mark when its request ends cancelled or lost (conf high, M, *checked*)
- **B3.1** Two tabs: a reload puts one conversation's recipe in another's place (conf high, M, *checked*)
- **R.1** Character LoRA picks made on main are dropped on upgrade, and the migration is marked done (conf high, S, *checked*)

## Medium

- **C.3** An OpenAI-compatible address on the internet counts as the user's own server (conf high, S, *checked*)
- **B1.3** The library search gives a hosted model the user's Scores and taste with taste sharing off (conf high, S, *checked*)
- **B2.2** Adding a library inside the output library drops the private mark and the batch link of its images (conf high, S, *checked*)
- **Q1.1** Picture sharing is decided by two rules that disagree while memory is paused (conf high, S, *checked*)
- **B3.2** Retry drops the brief notes the message gave (conf high, S, *checked*)
- **B3.5** Edit on a sent or interrupted message throws away what is in the message box (conf high, S, *checked*)
- **B1.4** A null prompt in a chat answer becomes the tag 'none', or an unasked-for prompt (conf high, S, *checked*)
- **U.1** Queue is off while a suggestion waits, and gives the wrong reason (conf high, S, *checked*)
- **B3.4** A fix that takes a tag out of the negative is judged the wrong way round (conf high, S, *checked*)
- **B1.5** Images made by runs count as the user's habits in the taste profile (conf high, S, *checked*)
- **R.2** A LoRA only ever used on NoobAI is no longer sent with an Illustrious checkpoint (conf high, S)
- **B2.4** LoRAs written in the prompt are left out of recipe comparisons (conf high, S, *checked*)
- **B3.3** Model picker offers the old server's models after a connection is changed (conf high, S, *checked*)
- **U.3** A calibration card's heading covers the page header when Generate is one column (conf high, S, *checked*)
- **Q1.8** Models tiles count images the sensitivity filter hides; the model's own page does not (conf high, S)

## Low

- **Q1.9** usual.py names checkpoints by its own rule, which cuts a version off a name without a file extension (conf high, S)
- **Q1.20** The usual negative is read from images the sensitivity filter hides and quarantined ones (conf medium, S)
- **Q2.13** LoRA names in the recipe summary are cut by hand, wrong for backslash paths (conf high, S)
- **B1.6** Parallel options fail when a model refuses a temperature (conf high, S)
- **B1.7** A trial can be kept for a conversation deleted meanwhile, and still counts (conf high, S)
- **B1.8** Advice counts an image once per request that returned it (conf med, S)
- **B2.6** Deleting a preset leaves model defaults pointing at it, which hides the base model's own default (conf high, S)
- **B2.7** A character's uninstalled LoRA hides an installed one for the same base model (conf med, S)
- **B3.6** A conversation can be named after the app's own prompt (conf high, S)
- **B3.7** Edits made on a Models page while Save runs are lost (conf high, S)
- **B3.8** Applying a second fix offers the first one again (conf high, S)
- **B3.9** A More seeds batch stays on the original while another of its images is active (conf high, S)
- **C.1** Describe refuses a prompt over 4,000 characters that Edit accepts (conf high, S, *checked*)
- **C.2** An error while resuming runs would keep the app from starting (conf med, S, *checked*)
