import { useEffect, useState } from "react";
import { type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, apiJson, isNotFound } from "@/lib/api";
import { escapeParens, formatTag, formatWeight } from "@/features/tags/lib/tags";


/** One lookup the model made, as the chat shows it. */
export type ToolCall = { did: string; got: string };

export type LlmStatus =
  | { configured: false }
  | { configured: true; ok: false; error: string }
  | { configured: true; ok: true; model: string; vision: boolean };

type Verdict = "tagger_missed" | "partial" | "absent";

export interface Feedback {
  image_id: string;
  model: string;
  secs: number;
  at: number;
  summary: string;
  missed: { tag: string; verdict: Verdict; note: string; taggable: boolean }[];
  unwanted: { what: string; note: string }[];
  fixes: { op: "add" | "remove" | "weight_up" | "weight_down"; tag: string; where: "positive" | "negative"; why: string; status: TermStatus }[];
  unchecked: string[];
  /** Prompted tags the tagger saw itself. */
  matched: string[];
  /** The image, its prompt or its AI tags changed since this check. */
  outdated?: boolean;
}

type TermStatus = "known" | "library" | "fixed" | "unknown";
export interface Term {
  tag: string;
  status: TermStatus;
  from?: string;
  /** The weight the model wrote, when not 1. */
  weight?: number;
}
export interface Written {
  /** In a chat: what the model says back. */
  reply?: string;
  /** Library images the answer means (conversation): ids. */
  images?: string[];
  /** What the model looked up on the way and what came back. */
  calls?: ToolCall[];
  title: string;
  terms: Term[];
  dropped: string[];
  /** Characters the model picked for the Character layer. */
  characters: string[];
  hidden: number;
}
export interface WriteResult { model: string; secs: number; variants: Written[] }

const enc = (id: string) => id.split("/").map(encodeURIComponent).join("/");

export function useLlmStatus() {
  return useQuery({
    queryKey: ["llm", "status"],
    queryFn: () => api<LlmStatus>("/api/v1/llm/status"),
    staleTime: 5 * 60_000,
  });
}

export interface LlmProvider {
  id: string;
  label: string;
  key: "required" | "optional" | "none";
  /** Asks for a server address (a self-hosted server). */
  address: boolean;
  default_address: string;
  installed: boolean;
  package: string;
}
export interface LlmConnection {
  provider: string;
  model: string;
  base_url: string;
  /** Masked (KEY_MASK) when one is stored: sending the mask back keeps it. */
  api_key: string;
  ca_bundle: string;
}
/** A saved connection, by name, with its default model. */
interface LlmProfile {
  id: string;
  name: string;
  provider: string;
  model: string;
}
/** The active connection's settings (its model is its default), every saved
 * one, the model picked for now ("": the default), the providers to pick
 * from, and whether the environment's connection is the one in use. */
export type ConnectionInfo = LlmConnection & {
  id: string;
  name: string;
  active: string;
  current_model: string;
  /** The profile and model the LLM features run on: the active one, or the
   * one before it while a new profile isn't set up. */
  in_use: string;
  in_use_model: string;
  profiles: LlmProfile[];
  providers: LlmProvider[];
  env: boolean;
};

export const KEY_MASK = "••••";
const CONNECTION_KEY = ["llm", "connection"];

export function useLlmConnection() {
  return useQuery({ queryKey: CONNECTION_KEY, queryFn: () => api<ConnectionInfo>("/api/v1/llm/connection") });
}

/** Saves the connection (when given), then tests it with a fresh probe.
 * Resolves to what was saved, if anything, and the status. */
export function useConnectLlm() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (body: LlmConnection | null) => {
      let saved: LlmConnection | null = null;
      if (body) {
        saved = await apiJson<LlmConnection>("/api/v1/llm/connection", "PUT", body);
        await qc.invalidateQueries({ queryKey: CONNECTION_KEY });
        // The taste setting is the saved connection's kind's (hosted or not).
        await qc.invalidateQueries({ queryKey: SETTINGS_KEY });
      }
      const status = await api<LlmStatus>("/api/v1/llm/status?fresh=true");
      qc.setQueryData(["llm", "status"], status);
      return { saved, status };
    },
  });
}

/** The models the form's (unsaved) provider offers. */
export function useLlmModels(form: LlmConnection, enabled: boolean) {
  const { provider, base_url, api_key, ca_bundle } = form;
  return useQuery({
    queryKey: ["llm", "models", provider, base_url, api_key, ca_bundle],
    queryFn: () =>
      apiJson<{ models: string[] }>("/api/v1/llm/models", "POST", { provider, base_url, api_key, ca_bundle }),
    enabled,
    retry: false,
    staleTime: 5 * 60_000,
  });
}

type ProfileOp =
  | { op: "add"; name: string }
  | { op: "rename"; id: string; name: string }
  | { op: "delete"; id: string }
  | { op: "use"; id: string; model?: string };

/** Adds, renames, removes or switches to a saved connection. Switching (and
 * removing the one in use) changes the model every LLM feature talks to. */
export function useLlmProfiles() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (o: ProfileOp) =>
      o.op === "add"
        ? apiJson<ConnectionInfo>("/api/v1/llm/connection/profiles", "POST", { name: o.name })
        : o.op === "rename"
          ? apiJson<ConnectionInfo>(`/api/v1/llm/connection/profiles/${o.id}`, "PATCH", { name: o.name })
          : o.op === "delete"
            ? apiJson<ConnectionInfo>(`/api/v1/llm/connection/profiles/${o.id}`, "DELETE")
            : apiJson<ConnectionInfo>("/api/v1/llm/connection/active", "PUT", { id: o.id, model: o.model ?? "" }),
    onSuccess: async (info, o) => {
      qc.setQueryData(CONNECTION_KEY, info);
      if (o.op === "rename") return;
      await qc.invalidateQueries({ queryKey: SETTINGS_KEY });
      await qc.invalidateQueries({ queryKey: ["llm", "status"] });
    },
  });
}

/** Feedback ready to use: configured, reachable and able to see images. */
export function useFeedbackReady(): boolean {
  const { data } = useLlmStatus();
  return !!data && data.configured && data.ok && data.vision;
}

const feedbackKey = (id: string) => ["llm", "feedback", id];

async function getFeedback(id: string): Promise<Feedback | null> {
  try {
    return await api<Feedback>(`/api/v1/llm/feedback/${enc(id)}`);
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
}

/** An image's check, from the cache when there. */
export function feedbackOf(qc: QueryClient, id: string) {
  return qc.ensureQueryData({ queryKey: feedbackKey(id), queryFn: () => getFeedback(id) });
}

export function useFeedback(id: string, enabled: boolean, live = false) {
  return useQuery({
    queryKey: feedbackKey(id),
    queryFn: () => getFeedback(id),
    enabled,
    // A result never changes; none yet may mean a background check is on
    // its way (Generate outputs), so look again now and then. Live, an
    // outdated one is looked at again too: its new check may be coming.
    staleTime: (q) => (q.state.data && !(live && q.state.data.outdated) ? Infinity : live ? 0 : 15_000),
    refetchInterval: (q) => (q.state.data && !(live && q.state.data.outdated) ? false : live ? 3_000 : 15_000),
  });
}

/** Starting a check, and the latest one's state for this image. Kept in
 * the mutation cache by image id, so the tab and its panel see the same
 * check, and paging to another image doesn't carry it along. */
export function useFeedbackRun(id: string) {
  const qc = useQueryClient();
  const mutationKey = ["llm", "feedback-run", id];
  const { mutate } = useMutation({
    mutationKey,
    mutationFn: () => apiJson<Feedback>(`/api/v1/llm/feedback/${enc(id)}`, "POST"),
    onSuccess: (got) => qc.setQueryData(feedbackKey(id), got),
  });
  const states = useMutationState({ filters: { mutationKey, exact: true }, select: (m) => m.state });
  const last = states[states.length - 1];
  return {
    start: () => mutate(),
    busy: last?.status === "pending",
    error: last?.status === "error" ? last.error : null,
  };
}

/** The Feedback tab: whether there's anything to show for this image yet
 * (a result, a check running or one that failed). Until then the tab is the
 * button that starts one. */
export function useFeedbackTab(id: string) {
  const ready = useFeedbackReady();
  const { data: fb, isError } = useFeedback(id, ready && !!id);
  const run = useFeedbackRun(id);
  // A click while the kept result loads waits for it: the model is asked
  // only once it's known there is none.
  const [asked, setAsked] = useState<string | null>(null);
  const none = fb === null || isError;
  const { start } = run;
  useEffect(() => {
    if (asked !== id || (fb === undefined && !isError)) return;
    setAsked(null);
    if (none) start();
  }, [asked, id, fb, isError, none, start]);
  return {
    ready,
    open: !!fb || run.busy || !!run.error,
    start: () => (none ? start() : !fb && setAsked(id)),
  };
}

export interface LlmSettings {
  /** Check each image a Generate run makes, once it's scanned and tagged. */
  check_generated: boolean;
  show_insights: boolean;
  suggest_fixes: boolean;
  attach_latest: boolean;
  check_all: boolean;
  /** Write gets the user's taste profile: for the connection in use (a
   * hosted provider and a local server each keep their own). */
  use_taste: boolean;
}

const SETTINGS_KEY = ["llm", "settings"];

export function useLlmSettings() {
  return useQuery({ queryKey: SETTINGS_KEY, queryFn: () => api<LlmSettings>("/api/v1/llm/settings") });
}

export function useSaveLlmSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: LlmSettings) => apiJson<LlmSettings>("/api/v1/llm/settings", "PUT", body),
    onSuccess: (got) => qc.setQueryData(SETTINGS_KEY, got),
  });
}

/** The draft's checkpoint, else its Generator (the server reads its default):
 * what the prompt is written for. */
/** `chat`: Conversation, where the model also answers in its own words. */
type Target = { chat?: boolean; conversation?: string; checkpoint?: string | null; workflow?: string };

export function useWritePrompt() {
  return useMutation({
    mutationFn: (body: Target & { text: string; reference_id?: string; current?: string; variants?: number; characters?: string[] }) =>
      apiJson<WriteResult>("/api/v1/llm/write", "POST", body),
  });
}

/** A written prompt as text: known terms as they are, fixed ones by what
 * they were read as, unknown ones left out. */
/** A proposal as Generate prompt text: unknown terms left out, a weight
 * the model wrote kept. */
export function termsText(terms: readonly Term[]): string {
  return terms
    .filter((t) => t.status !== "unknown")
    .flatMap((t) =>
      t.tag.split(", ").map((tag) => {
        // Spelled the way Generate's own edits write a tag (promptWord).
        const word = escapeParens(formatTag(tag));
        return t.weight === undefined || t.weight === 1 ? word : `(${word}:${formatWeight(t.weight)})`;
      }),
    )
    .join(", ");
}

export function useEditPrompt() {
  return useMutation({
    mutationFn: (body: Target & { text: string; reference_id?: string; current: string; tags: string[]; negative_tags: string[]; layers: string; characters: string[]; variants: number }) =>
      apiJson<{ variants: { changes: import("./promptChanges").Change[]; negative?: import("./promptChanges").Change[]; characters: string[]; reason?: string; reply?: string; images?: string[]; calls?: ToolCall[]; dropped?: string[] }[] }>("/api/v1/llm/edit", "POST", body),
  });
}

type PendingCheck = { pending: boolean; failed?: string };

export function usePendingCheck(id: string, enabled: boolean) {
  return useQuery({
    queryKey: ["llm", "pending", id],
    queryFn: () => api<PendingCheck>(`/api/v1/llm/pending/${enc(id)}`),
    enabled,
    // While queued, and until a first answer comes (a failed look too).
    refetchInterval: (query) => query.state.data?.pending || query.state.dataUpdateCount <= 1 ? 3000 : false,
    staleTime: 0,
  });
}

/** Queue one image's check (whatever the auto-check setting): it waits
 * for the image's thumbnail and tags like the background checks. */
export function useAskCheck(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiJson<PendingCheck>(`/api/v1/llm/pending/${enc(id)}`, "POST"),
    onSuccess: (got) => qc.setQueryData(["llm", "pending", id], got),
  });
}
