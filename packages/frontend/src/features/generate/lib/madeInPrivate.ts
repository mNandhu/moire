import type { RemixInfo } from "./generate";
import type { GenerateForm } from "./generateForm";

/** Whether a private turn had a part in the image, as this browser's
 * conversations say. Their code is read when it is asked: the image view has
 * no other use for it. Throws when it can't be, so nothing goes on unmarked. */
export async function madeInPrivate(form: GenerateForm, info: RemixInfo) {
  const [{ readThreads }, { imageMadePrivately }] = await Promise.all([import("./threadStore"), import("./trials")]);
  return imageMadePrivately(readThreads(form), info);
}
