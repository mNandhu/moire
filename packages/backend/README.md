<!-- Made from the root README.md by scripts/package-files.mjs: edit that one. -->

# Moiré

![Moiré on desktop and phone](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/hero.webp)

**A local gallery and ComfyUI studio for your AI art, built around characters, outfits and Danbooru tags.**

Point Moiré at the folders your ComfyUI or Automatic1111 output lands in. It reads every image's prompt and settings, tags it with a local AI tagger, works out which characters and outfits are in it, and gives you a fast gallery to sort through thousands of generations. Hook it up to ComfyUI and you can generate straight from your library.

Everything runs on your machine as a single process with an embedded database, and nothing gets uploaded unless you connect it to an LLM or a ComfyUI that runs somewhere else.

<p align="center">
  <a href="https://github.com/mNandhu/moire/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/mNandhu/moire/ci.yml?branch=main&label=CI" alt="CI"></a>
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-blue" alt="AGPL-3.0 license"></a>
  <img src="https://img.shields.io/badge/python-3.11%2B-blue?logo=python&logoColor=white" alt="Python 3.11+">
  <img src="https://img.shields.io/badge/platform-Windows%20%7C%20macOS%20%7C%20Linux-lightgrey" alt="Windows, macOS, Linux">
  <a href="https://github.com/mNandhu/moire/stargazers"><img src="https://img.shields.io/github/stars/mNandhu/moire?style=flat" alt="GitHub stars"></a>
  <a href="https://github.com/mNandhu/moire/commits/main"><img src="https://img.shields.io/github/last-commit/mNandhu/moire" alt="Last commit"></a>
</p>

<p align="center">Leave a star if you like the project! ⭐️</p>

<p align="center">
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#install"><b>Install</b></a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#first-run">First run</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#generate-from-your-library">Generate</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#ai-tagging">AI tagging</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#screenshots">Screenshots</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#generating-with-comfyui">ComfyUI setup</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#custom-workflows">Custom workflows</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#where-your-data-lives">Your data</a> ·
  <a href="https://github.com/mNandhu/moire/blob/v0.1.0/README.md#contributing">Contributing</a>
</p>

---

## Generate from your library

![Generate: the prompt sorted into parts, with a tag preview and suggestions open](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/generate.webp)

Pick a character from your library, dress them in a saved outfit, write the scene, and queue it on your ComfyUI. **Tags by part** sorts the prompt into subject, hair, eyes, attire, pose, framing, background and lighting, so a missing part or a stray tag shows at a glance. Tags are colour-coded by part, and Moiré flags a tag that appears twice. Hover a tag to see what it means and the images in your library that have it; type into a part to get suggestions for that part only. The results land back in the gallery, prompt and all.

Hit Remix on any image to start from its prompt and settings. Characters Moiré knows move out of the prompt into their own blocks, name and look tags included, so swapping in someone else doesn't leave the old hair and eyes behind.

## AI tagging

<img src="https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/ai-tags.webp" align="right" width="300" alt="The viewer's Tags tab: prompted and seen, seen but not prompted, prompted but not seen">

Moiré ships with a WD tagger that runs locally, on the CPU or an NVIDIA GPU. It reads every image and writes down what it actually sees: the characters, hair and eyes, clothes, pose and setting, plus a content rating. Images you didn't make with a prompt get tags too, and search, character pages and outfits all work from them.

The viewer's Tags tab puts the tagger's view next to your prompt. It shows which prompted tags made it into the picture, what the model added on its own, and which prompted tags it couldn't find, so a tag that does nothing or a detail that crept in is easy to spot.

Tagging a library is one click on the AI Tagging page. The model (about 380 MB) downloads from Hugging Face the first time.

<br clear="right">

## What it does

- It reads the prompt, negative prompt, seed, sampler, checkpoint and LoRAs out of ComfyUI and A1111 PNGs. Prompt weights like `(foreshortening:1.2)` are kept, and every prompt term becomes a tag you can search.
- A built-in WD tagger (ONNX, on the CPU or an NVIDIA GPU) adds AI tags and a content rating. It needs no cloud service or API key.
- It spots characters from the tagger's list and gives each one a page with their face, look, best images and the outfits they wear, plus a recipe for generating them again.
- You can filter by tags (AND or OR), characters, outfits, LoRAs, embeddings, rating, stars or library, and `Ctrl+K` searches across all of it.
- You can rate images 1 to 5 stars, quarantine them without deleting, tag by hand and select in bulk.
- With a ComfyUI connected, you pick characters and outfits, write the scene and queue. Use the built-in workflow, or set up your own from an exported workflow file or any image it made. Any image in the viewer can be remixed.
- A virtualized masonry grid and keyset paging keep scrolling smooth with tens of thousands of images, and the app tints itself to the colours of the images on screen. Moiré watches your libraries, so new images show up by themselves.
- With CivitAI turned on, the Models page also browses its checkpoints, LoRAs and embeddings, and shows which of yours are which. Generate can start from one you don't have, or from an image made with it: ComfyUI downloads it before the batch. Or just download it from its page.
- Run it on your LAN and it works on your phone too.

## Screenshots

| | |
|---|---|
| ![Image viewer](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/viewer.webp) | ![The viewer's Tags tab](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/viewer-tags.webp) |
| The viewer, with characters, outfit, rating, generation data and Remix | Its Tags tab: what the prompt asked for next to what the tagger saw |
| ![Tags](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/tags.webp) | ![Outfits](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/outfits.webp) |
| Tags, with characters first and a cover for every tag | Outfits saved per character, ready to reuse in Generate |
| ![Character page](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/character.webp) | ![Generations](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/generations.webp) |
| A character page: look, best images, outfits and recipe | Generations, every batch you queued |

![Moiré on a phone](https://raw.githubusercontent.com/mNandhu/moire/v0.1.0/docs/images/phone.webp)

The images in these screenshots were made with Moiré's own Generate page.

## Install

Moiré installs with [uv](https://docs.astral.sh/uv/getting-started/installation/), which also takes care of Python for you.

```bash
uv tool install --python 3.12 "moire-gallery[cpu]"   # or "moire-gallery[gpu]" for tagging on an NVIDIA GPU
moire run --open                                     # opens http://localhost:8000
```

Moiré is tested on Python 3.12, which is what `--python 3.12` asks for. uv downloads it if you don't have it.

That's the whole app: the API and the UI on one port. To reach it from other devices on your network, use `moire run --host 0.0.0.0`.

The GPU build (Linux and Windows) pulls the CUDA and cuDNN runtime from pip, about 2 GB, and needs only the NVIDIA driver. Tagging is roughly 9x faster than on the CPU.

To use an LLM (image feedback and prompt writing, set up in Settings > LLM), add the `llm` extra: `"moire-gallery[cpu,llm]"` or `"moire-gallery[gpu,llm]"`. A checkout and the Docker image include it. The images you ask about and your prompts go to the model you connect: a hosted provider such as OpenAI or Anthropic receives them, while a server of your own (Ollama, or any OpenAI-compatible one) keeps them with you.

### Docker

```bash
git clone https://github.com/mNandhu/moire.git
cd moire
docker compose up --build              # UI on http://localhost:5173
```

Moiré can only see folders mounted into the container. Add yours in `docker-compose.override.yml`, then add the library in the UI by its path inside the container:

```yaml
services:
  backend:
    volumes:
      - /absolute/path/to/your/images:/mnt/images:ro
```

[docs/docker-guide.md](https://github.com/mNandhu/moire/blob/v0.1.0/docs/docker-guide.md) covers the data volume, logs and settings.

## First run

The welcome screen has four steps, and each one can be skipped:

1. Folders: add the folders your images are in. Tick "each subfolder becomes its own library" to split a big output folder. Moiré previews what it will add, then scans in the background.
2. ComfyUI: enter your ComfyUI address (`127.0.0.1:8188`). Generate shows up in the sidebar once it connects.
3. CivitAI: turn it on to browse its models on the Models page. It's off until you do, and nothing is sent to it while it's off.
4. AI tagging: download the tagger model (about 380 MB, from Hugging Face, once) and tag what you have. Later, the AI Tagging page tags whatever is still untagged in one click.

You can change all of it later in Settings.

## Generating with ComfyUI

Moiré talks to ComfyUI over its normal API, so it works with a ComfyUI on the same machine, on another box, or behind a reverse proxy. Besides the address, you can give it a certificate path for a self-signed HTTPS setup and extra headers, such as an `Authorization` token, if your ComfyUI needs them.

Tell Moiré where ComfyUI saves its output. If Moiré can read that folder, it links new images where they already are. If it can't, as with a remote ComfyUI, turn on "Download images from ComfyUI" and Moiré downloads them into a library.

The built-in workflow is ComfyUI's default text-to-image graph with your checkpoint. To use your own, pick an image it made or upload an *Export (API)* file. Moiré finds the prompt, seed, size and sampler inputs, and the workflow is ready once a test image comes through.

A character you pick in Generate brings their recipe (the tags that make them look right) and whichever outfit you choose. You can save prefixes, negative prompts and style LoRAs as presets.

A model picked on CivitAI that you don't have is downloaded by ComfyUI, which needs [CivitAI's node pack](https://github.com/civitai/civitai-comfy-nodes) and, for most models, your CivitAI API key in its `CIVITAI_API_TOKEN` environment variable. Moiré asks before each download. You can replace the workflow that does it in Settings, under ComfyUI: an *Export (API)* file with `{air}`, `{version_id}` or `{url}` where the model goes in. With `{link}` it gets the file's temporary address instead, which Moiré asks CivitAI for with the API key you save there, so ComfyUI never needs the key. With `{file_name}` (and `{folder}`) in it too, the file is saved under the name you give the model.

The pencil on a model's page changes the name Moiré shows. To rename the file as well, set a rename workflow there too, with `{old_name}`, `{new_name}` and, if it needs it, `{folder}` in it. ComfyUI lists embeddings without their extension, so for one `{old_name}` and `{new_name}` have none either: the workflow's node has to find the file by its name alone.

If a custom workflow's prompt or model doesn't come through in the viewer, its [rules](https://github.com/mNandhu/moire/blob/v0.1.0/README.md#custom-workflows) map it by hand.

## Where your data lives

```bash
moire paths
```

prints the database, thumbnails, tagger models and logs. An installed Moiré keeps them in your app-data folder:

| OS | Folder |
|---|---|
| Windows | `%LOCALAPPDATA%\Moire` |
| macOS | `~/Library/Application Support/Moire` |
| Linux | `~/.local/share/moire` |

Set `MOIRE_HOME` to put them somewhere else. A `.env` file in that folder holds optional settings (see [`.env.example`](https://github.com/mNandhu/moire/blob/v0.1.0/packages/backend/.env.example)).

Moiré never moves or edits your images. It reads them and keeps its thumbnails next to its own database, and deleting an image from disk asks you to confirm first. The file worth backing up is the database (`moire.db`), since a rescan rebuilds the thumbnails.

## Upgrading

```bash
uv tool upgrade moire-gallery
```

The database updates itself on the next start, so there is no migration to run. With Docker, run `git pull` and `docker compose up --build`, and the data volume carries over.

Moiré tells you when a new version is out: an "Update available" line in the sidebar and in the terminal. It finds out by asking PyPI once a day for the list of `moire-gallery` releases, and it sends nothing about your computer or your images. Turn it off under Settings > About, or for good with `UPDATE_CHECK=false` in your `.env`. A source checkout never checks.

## Custom workflows

Moiré parses standard ComfyUI graphs by itself, but a workflow with unusual nodes can come through with the prompt or model empty. On the Models page, open the Workflows tab, pick that workflow and the version to fix, point each field at the node it comes from, check the preview and save. Moiré then re-reads every image from that workflow in every library.

## Contributing

Setup, tests and the project layout are in [CONTRIBUTING.md](https://github.com/mNandhu/moire/blob/v0.1.0/CONTRIBUTING.md). See [CHANGELOG.md](https://github.com/mNandhu/moire/blob/v0.1.0/CHANGELOG.md) for what changed and [ROADMAP.md](https://github.com/mNandhu/moire/blob/v0.1.0/ROADMAP.md) for what's next.

## License

Moiré is licensed under the GNU Affero General Public License, version 3 or later (AGPL-3.0-or-later). If you change Moiré and let other people use your version, over a network or otherwise, you have to give them its source under the same license. The full text is in [LICENSE](https://github.com/mNandhu/moire/blob/v0.1.0/LICENSE).

Copyright (C) 2025-2026 Moiré Contributors.
