import { errorText } from "@/lib/api";

/** A failure of a model call in plain words: connection, timeout,
 * credentials, rate limit, a bad answer, interrupted. The server words its
 * own failures already; this catches what the browser or a proxy says
 * instead (a dropped fetch, a gateway page, a parser's offset). */
export function plainLlmError(text: string): string {
  const t = text.trim();
  const low = t.toLowerCase();
  if (!t) return "The request failed";
  if (low.includes("aborted") || low.includes("abort")) return "The request was interrupted";
  if (low.includes("failed to fetch") || low.includes("networkerror") || low.includes("network error")
    || low.includes("load failed") || low.includes("stream ended")) return "Lost the connection to Moiré";
  if (low.includes("timed out") || low.includes("timeout") || /^504\b/.test(t)) return "The LLM took too long to answer";
  if (/^(401|403)\b/.test(t)) return "The LLM didn't accept the credentials";
  if (/^429\b/.test(t)) return "The LLM is busy (rate limit): try again in a moment";
  if (/^(502|503)\b/.test(t) || low.includes("bad gateway")) return "Couldn't reach the LLM server";
  if (/unexpected token|in json at position|unexpected end of json|is not valid json|line \d+ column \d+/.test(low)) {
    return "The answer didn't make sense";
  }
  return t;
}

/** The text shown for `e`, a failed model call. */
export function llmErrorText(e: unknown): string {
  return plainLlmError(errorText(e));
}
