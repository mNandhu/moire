/** Every query of the assistant's: spelled here only, so what changes one
 * finds all that read it. */
export const llmKeys = {
  status: ["llm", "status"],
  connection: ["llm", "connection"],
  settings: ["llm", "settings"],
  memory: ["llm", "memory"],
  outlines: ["llm", "outlines"],
  conversations: ["llm", "conversations"],
  /** The saved connections' lists of models. */
  profileModels: ["llm", "models", "profile"],
  modelsOf: (profile: string | undefined) => ["llm", "models", "profile", profile],
  models: (provider: string, url: string, key: string, bundle: string) => ["llm", "models", provider, url, key, bundle],
  /** An image's check, that check while it runs, and what it still waits for. */
  feedback: (image: string) => ["llm", "feedback", image],
  feedbackRun: (image: string) => ["llm", "feedback-run", image],
  pending: (image: string) => ["llm", "pending", image],
  trials: (thread: string | undefined) => ["llm", "trials", thread],
  picture: (thread: string | undefined, picture: string | undefined, mine: boolean) => ["llm", "picture", thread, picture, mine],
  advice: (what: "list" | "dropped" | "profile" | "observations", ...of: unknown[]) => ["llm", "advice", what, ...of],
} as const;
