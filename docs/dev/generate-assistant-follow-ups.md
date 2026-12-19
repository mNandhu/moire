# Generate assistant follow-ups

These proposals are separate from single-image insights, visual references and corrective edits.

## Compare generations

Let the user select two outputs from the same or different batches. Show both thumbnails with their prompt and generation settings side by side. Keep the order stable as new results arrive. Send both thumbnails only on an explicit comparison request and only to a model that accepts multiple images.

- Offer questions about prompt adherence, visual differences and the next useful experiment.
- Show which prompt tags, weights, LoRAs, seeds and sampling settings actually changed. Separate measured differences from model interpretations. Avoid attributing an effect to one parameter when several changed.
- Let the user preview suggested changes against the current draft, then apply or dismiss them without overwriting the original outputs.
- Handle missing thumbnails, hidden images and unsupported models with a clear explanation.

## Review a prompt before generation

Add an optional **Review prompt** action beside the prompt assistant. Review the composed positive and negative prompts, character identities, outfits, style activations and presets. Generation should never wait for the review.

- Use local checks for exact duplicates and conflicting positive and negative tags. Ask the model about contradictory descriptions, composition gaps and overly restrictive wording.
- Group findings by layer. Show the relevant terms, the reason and a proposed change. Link to the appropriate layer when a recipe or preset owns the tag.
- Keep weights, schedules and unaffected syntax intact. Require explicit approval for each change and invalidate stale previews when the draft changes.
- Test a clean prompt, deliberate repetition, conflicts across layers and a draft edited while the review is running.
