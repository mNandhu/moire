/** One tag a prompt edit changes, as written: gone, or `to` in its place. */
export type PromptChange = { from: string; to?: string; why?: string };
