/** The Compare view's address: `/compare?image=<id>&image=<id>`, the first one
 * what the others are held against. Pure. */

/** The most images side by side (the backend's MAX_COMPARED, api/images.py). */
export const MAX_COMPARED = 8;

/** Each image once, in order, as many as the view takes. */
const comparable = (ids: readonly (string | null | undefined)[]): string[] =>
  [...new Set(ids.filter((id): id is string => !!id))].slice(0, MAX_COMPARED);

export const compareHref = (ids: readonly string[]): string =>
  `/compare?${new URLSearchParams(comparable(ids).map((id) => ["image", id]))}`;

export const comparedIds = (search: string): string[] => comparable(new URLSearchParams(search).getAll("image"));

/** The name an image goes by in the view: A, B, C... */
export const letterOf = (i: number): string => String.fromCharCode(65 + i);
