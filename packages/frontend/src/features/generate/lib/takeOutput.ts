import { createContext } from "react";
import type { Batch, GenRequest } from "./generate";
import type { TakePart } from "./takeRecipe";

/** Takes the picked parts of an output's recipe into Manual's draft
 * (Generate provides it; elsewhere there is no draft to take them). */
export const TakeOutputContext = createContext<((batch: Batch, req: GenRequest, parts: readonly TakePart[]) => void) | null>(null);
