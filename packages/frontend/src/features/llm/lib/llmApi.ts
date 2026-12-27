import { type QueryClient, useMutation, useMutationState, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError, apiJson, apiRaw, isNotFound, jsonInit } from "@/lib/api";
import { escapeParens, formatTag, formatWeight } from "@/features/tags/lib/tags";
import type { Advice } from "./advice";
import type { Change } from "./promptChanges";
import type { BriefPayload, BriefUpdate } from "@/features/generate/lib/brief";

/** One lookup the model made, as the chat shows it. */
export type ToolCall = { did: string; got: string };
/** A lookup as it happens: `got` once it is back, `failed` when it threw.
 * `id` tells apart the same lookup in two drafts (`draft`, 0-based). */
export type LiveCall = { id?: number; draft?: number; did: string; got?: string; failed?: boolean };
/** Called with each lookup as it starts and again as it ends. */
type OnCall = (call: LiveCall) => void;

/** An answer asked for as a stream: `onCall` hears each lookup as it starts
 * and ends, then the result comes. A plain JSON reply is the result.
 * `signal` stops the wait (and, the request gone, the server's work). */
async function streamed<T>(url: string, body: object, onCall: OnCall, signal?: AbortSignal): Promise<T> {
  const r = await apiRaw(url, jsonInit("POST", { ...body, stream: true }, { signal }));
  if (!r.headers.get("content-type")?.includes("ndjson") || !r.body) return r.json();
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { value, done } = await reader.read();
    rest += decoder.decode(value, { stream: !done });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const item = JSON.parse(line);
      if ("result" in item) return item.result as T;
      if ("error" in item) throw new ApiError(String(item.error), Number(item.status) || 502);
      onCall(item as LiveCall);
    }
    if (done) throw new Error("The answer stopped before it was done.");
  }
}

/** `calls` with `call` taken in: a new lookup added, one coming back filled
 * in. By id when the call has one, else by its text. Pure. */
export function withCall(calls: LiveCall[], call: LiveCall): LiveCall[] {
  const same = (c: LiveCall) => (call.id !== undefined ? c.id === call.id : c.did === call.did);
  if (call.got === undefined) return calls.some(same) ? calls : [...calls, call];
  const i = calls.findIndex((c) => same(c) && c.got === undefined);
  return i < 0 ? [...calls, call] : calls.map((c, j) => (j === i ? call : c));
}

/** `outdated`: about the model before; the one picked since is being checked. */
export type LlmStatus =
  | { configured: false }
  | { configured: true; ok: false; error: string; outdated?: boolean }
  | { configured: true; ok: true; model: string; vision: boolean; outdated?: boolean };

type Verdict = "tagger_missed" | "partial" | "absent";

export type Region = [number, number, number, number];

export interface Feedback {
  image_id: string;
  model: string;
  secs: number;
  at: number;
  summary: string;
  missed: { tag: string; verdict: Verdict; note: string; taggable: boolean; regions?: Region[] }[];
  unwanted: { what: string; note: string; regions?: Region[] }[];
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
  /** In a chat: what the user's message adds to the working brief, each
   * entry quoting them (the server drops the rest). */
  brief?: BriefUpdate;
  title: string;
  terms: Term[];
  dropped: string[];
  /** Characters the model picked for the Character layer. */
  characters: string[];
  hidden: number;
}
/** `failed`: how many of the drafts asked for failed (left out). */
export interface WriteResult { model: string; secs: number; variants: Written[]; failed?: number; used_memories?: string[]; advice?: Advice }

const enc = (id: string) => id.split("/").map(encodeURIComponent).join("/");

export function useLlmStatus() {
  return useQuery({
    queryKey: ["llm", "status"],
    queryFn: ({ signal }) => api<LlmStatus>("/api/v1/llm/status", { signal }),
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
  /** Model calls at once; null: the default (1 for a server you run, 4 for
   * a hosted API). Sending 0 drops a saved one. */
  max_parallel: number | null;
  max_output_tokens?: number | null;
}

/** The most model calls at once a connection takes (the server's bound). */
export const MAX_PARALLEL = 32;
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
        // The lists other pages kept are the old address's.
        void qc.invalidateQueries({ queryKey: ["llm", "models", "profile"] });
      }
      const status = await api<LlmStatus>("/api/v1/llm/status?fresh=true");
      qc.setQueryData(["llm", "status"], status);
      return { saved, status };
    },
  });
}

/** The models a saved connection offers, asked for once `enabled`. */
export function useProfileModels(id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ["llm", "models", "profile", id],
    queryFn: () => apiJson<{ models: string[] }>("/api/v1/llm/models", "POST", { id }),
    enabled: enabled && !!id,
    retry: false,
    staleTime: 5 * 60_000,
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
      const before = qc.getQueryData<ConnectionInfo>(CONNECTION_KEY);
      qc.setQueryData(CONNECTION_KEY, info);
      if (o.op === "rename") return;
      if (before?.in_use !== info.in_use || before.in_use_model !== info.in_use_model)
        qc.setQueryData<LlmStatus>(["llm", "status"], (s) => s?.configured ? { ...s, outdated: true } : s);
      // Not waited for: checking the model takes as long as it takes to
      // answer, and another can be picked meanwhile.
      void qc.invalidateQueries({ queryKey: ["llm", "status"] });
      await qc.invalidateQueries({ queryKey: SETTINGS_KEY });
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

/** An image's check. A result never changes. `live`: a check may be on its
 * way (a Generate output's background check), so while there is none, or
 * only an outdated one, look again every few seconds. Otherwise none is
 * asked for again only on a later mount, a check started here fills it. */
export function useFeedback(id: string, enabled: boolean, live = false) {
  const waiting = (fb: Feedback | null | undefined) => !fb || (live && !!fb.outdated);
  return useQuery({
    queryKey: feedbackKey(id),
    queryFn: () => getFeedback(id),
    enabled,
    staleTime: (q) => (!waiting(q.state.data) ? Infinity : live ? 0 : 15_000),
    refetchInterval: (q) => (live && waiting(q.state.data) ? 3_000 : false),
  });
}

/** Starting a check, and the latest one's state for this image. Kept in
 * the mutation cache by image id, so every view of it sees the same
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

/** Whether images have an AI Insights tab: a connection is saved, and its
 * model isn't known to be blind to images. An unreachable one keeps it, so a
 * check made before stays readable. */
export function useInsightsTab(): boolean {
  const { data } = useLlmStatus();
  return !!data?.configured && !(data.ok && !data.vision);
}

export interface LlmSettings {
  /** Check each image a Generate run makes, once it's scanned and tagged. */
  check_generated: boolean;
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

/** What the prompt is written for: the draft's checkpoint, else its
 * Generator (the server reads its default). `chat`: Conversation, where the
 * model also answers in its own words. */
type Target = {
  chat?: boolean; conversation?: string; brief?: BriefPayload;
  /** Read what the message adds to the brief (false for the app's own messages). */
  capture?: boolean;
  private?: boolean;
  ignore_memories?: string[];
  /** The conversation's key: its own trials are left out of what earlier
   * ones showed. */
  thread?: string;
  checkpoint?: string | null; workflow?: string;
};

/** An image the user added to the message: their own (base64), or a library one's id. */
type Attached = { picture: string } | { library: string };

export type WriteRequest = Target & {
  text: string; reference_id?: string; attachments?: Attached[]; current?: string; variants?: number; characters?: string[];
  /** What the characters bring, their look and outfit (`layersText`). */
  layers?: string;
  /** The last prompt written is not taken yet and this refines it: what is
   * left on of it is `current`. */
  open_suggestion?: boolean;
};

/** How an answer is waited for. `onCall`: it streams, each lookup heard as
 * it happens. `signal`: aborts the wait. */
type Asked = { onCall?: OnCall; signal?: AbortSignal };

/** `onCall`: the answer streams, each lookup heard as it happens. */
export function useWritePrompt() {
  return useMutation({
    mutationFn: ({ onCall, signal, ...body }: WriteRequest & Asked) => onCall
      ? streamed<WriteResult>("/api/v1/llm/write", body, onCall, signal)
      : apiJson<WriteResult>("/api/v1/llm/write", "POST", body, { signal }),
  });
}

/** A proposal as Generate prompt text: known terms as they are, fixed ones
 * by what they were read as, unknown ones left out, a weight the model
 * wrote kept. */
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

type OpenChange = Change & { field: "Prompt" | "Negative" | "Characters" };

export type EditRequest = Target & {
  text: string;
  reference_id?: string;
  /** In place of `reference_id`: not sent without them. */
  attachments?: Attached[];
  current: string;
  tags: string[];
  /** The user's own negative prompt; `negative_tags` has the preset's too. */
  negative: string;
  negative_tags: string[];
  layers: string;
  characters: string[];
  /** What the user locked (a conversation only): a section, or `tag:name`. */
  locks?: string[];
  variants: number;
  /** The last suggestion, not applied yet, this is sent over: what is on
   * (taken into the prompt, negative and cast sent here) and off, and the
   * `draft` without it. The answer is the whole suggestion for that draft. */
  open_suggestion?: { on: OpenChange[]; off: OpenChange[]; draft: Pick<EditRequest, "current" | "tags" | "negative" | "negative_tags" | "characters"> };
};

/** What an answer over an open suggestion made of it: nothing ("reply", it
 * stays open), an edit of it, or a start over that drops it. The last two
 * with no changes leave nothing open. */
type Outcome = "reply" | "refined" | "restarted";

/** One proposed edit: prompt and negative changes, the cast after it. */
export interface EditVariant {
  /** Only over an open suggestion. */
  outcome?: Outcome;
  diagnostics?: string[];
  changes: Change[];
  negative?: Change[];
  characters: string[];
  reason?: string;
  reply?: string;
  images?: string[];
  calls?: ToolCall[];
  dropped?: string[];
  brief?: BriefUpdate;
}
export interface EditResult { variants: EditVariant[]; failed?: number; used_memories?: string[]; advice?: Advice }

/** `onCall`: the answer streams, each lookup heard as it happens. */
export function useEditPrompt() {
  return useMutation({
    mutationFn: ({ onCall, signal, ...body }: EditRequest & Asked) => onCall
      ? streamed<EditResult>("/api/v1/llm/edit", body, onCall, signal)
      : apiJson<EditResult>("/api/v1/llm/edit", "POST", body, { signal }),
  });
}

type PendingCheck = { pending: boolean; failed?: string };

/** Whether a background check of the image waits or runs. When one ends,
 * the image's check is read again: polling it is left to live views. */
export function usePendingCheck(id: string, enabled: boolean) {
  const qc = useQueryClient();
  const queryKey = ["llm", "pending", id];
  return useQuery({
    queryKey,
    queryFn: async () => {
      const was = qc.getQueryData<PendingCheck>(queryKey)?.pending;
      const got = await api<PendingCheck>(`/api/v1/llm/pending/${enc(id)}`);
      if (was && !got.pending) void qc.invalidateQueries({ queryKey: feedbackKey(id) });
      return got;
    },
    enabled,
    // While queued, and until a first answer comes (a failed look too).
    refetchInterval: (query) => query.state.data?.pending || query.state.dataUpdateCount <= 1 ? 3000 : false,
    staleTime: 0,
  });
}

/** Starting a check, and whether one is on its way: started here, queued,
 * or running for another view (the server joins a second ask to it). A
 * Check button shows it and takes no second click meanwhile. `failed`: why
 * the last background one did. */
export function useCheck(id: string, enabled: boolean) {
  const run = useFeedbackRun(id);
  const { data } = usePendingCheck(id, enabled);
  return { ...run, busy: run.busy || !!data?.pending, failed: data?.failed };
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
