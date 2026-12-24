/** Shared with the activity poll and image visibility updates. */
export const GEN_KEY = ["generate"] as const;
export const RUNS_KEY = [...GEN_KEY, "runs"] as const;
export const ACTIVE_RUN_KEY = [...RUNS_KEY, "active"] as const;
export const RUN_VIEWS_KEY = [...RUNS_KEY, "run"] as const;
