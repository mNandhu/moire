// What the gallery says, and offers, when the feed comes back empty. Pure.

import { hasClearableFilter, withoutFilters, type Filters } from "./imageFilter";

/** `f` without the search query; filters and the library stay. Pure. */
export function withoutSearch(f: Filters): Filters {
  return { ...f, q: "" };
}

const hasSearch = (f: Filters) => f.q.trim() !== "";

export type EmptyAction = { kind: "allLibraries" | "clearFilters" | "clearSearch" | "libraries"; label: string; next?: Filters };

/**
 * The empty feed's line and its ways out, most useful first: leave the
 * library tab for all of them, clear the panel's filters, clear the search.
 * A library with nothing in it at all offers the Libraries page instead.
 * `library` is the tab's name, when one is chosen. Pure.
 */
export function emptyGallery(f: Filters, library?: string): { description: string; actions: EmptyAction[] } {
  const search = hasSearch(f);
  const filtered = hasClearableFilter(f);
  const inLibrary = f.libraryId != null;
  const what = search && filtered ? "your search with these filters" : search ? "your search" : "these filters";
  const where = inLibrary ? ` in ${library ?? "this library"}` : "";
  const actions: EmptyAction[] = [];
  if (inLibrary && (search || filtered)) {
    actions.push({ kind: "allLibraries", label: "Search all libraries", next: { ...f, libraryId: undefined, groupId: undefined } });
  }
  if (filtered) actions.push({ kind: "clearFilters", label: "Clear filters", next: withoutFilters(f) });
  if (search) actions.push({ kind: "clearSearch", label: "Clear search", next: withoutSearch(f) });
  if (!search && !filtered) {
    // A drilled-into batch: its own Back control leads out.
    if (f.groupId) return { description: "Nothing left in this batch", actions };
    // Only the library narrows it. Discreetly: the sensitivity filter or
    // quarantine may be what hides its images.
    if (inLibrary) actions.push({ kind: "allLibraries", label: "All libraries", next: { ...f, libraryId: undefined, groupId: undefined } });
    actions.push({ kind: "libraries", label: "Go to Libraries" });
    return { description: inLibrary ? `Nothing to show in ${library ?? "this library"}` : "Nothing to show", actions };
  }
  return { description: `Nothing${where} matches ${what}`, actions };
}
