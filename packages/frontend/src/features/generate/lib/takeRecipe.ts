import type { GenerateForm } from "./generateForm";

/** An image's recipe taken into the draft: its settings with `seed`, and
 * its prompt too when `withPrompt`. The draft's count and batch size stay;
 * a taken prompt leaves the batch to be named again. Pure. */
export function takeRecipe(recipe: GenerateForm, seed: GenerateForm["seed"], form: GenerateForm, withPrompt: boolean): GenerateForm {
  const settings = {
    workflow: recipe.workflow, checkpoint: recipe.checkpoint, width: recipe.width, height: recipe.height,
    sampling: recipe.sampling, seed,
  };
  return withPrompt
    ? { ...recipe, ...settings, count: form.count, perRequest: form.perRequest, name: null }
    : { ...form, ...settings };
}
