import { storedJson } from "@/lib/localPref";
import { api, apiJson, ApiError } from "@/lib/api";
import type { Parts } from "./threadParts";
import type { Change } from "./threadSync";
import { validKey } from "./trials";

/** The conversations on the server (`/api/v1/llm/conversations`,
 * services/llm/conversations.py). */
const CONVERSATIONS = "/api/v1/llm/conversations";
const at = (key: string) => `${CONVERSATIONS}/${encodeURIComponent(key)}`;

export type ThreadRow = { key: string; name: string; last: number; rev: number };
export const fetchThreads = async (): Promise<ThreadRow[]> => {
  const rows = await api<ThreadRow[]>(CONVERSATIONS);
  if (!Array.isArray(rows)) throw new Error("No list of conversations came back.");
  return rows.filter(r => validKey(r?.key) && typeof r.rev === "number");
};

/** `missing`: images its turns name that the server doesn't have (ids). */
type Missing = { missing?: string[] };
export type Changes = { rev: number; last: number; parts: Change[] } & Missing;
const checked = <T extends { rev: number }>(x: T): T => {
  if (typeof x?.rev !== "number") throw new Error("The server's answer doesn't read.");
  return x;
};
export const fetchChanges = async (key: string, since: number) => checked(await api<Changes>(`${at(key)}?since=${since}`));

type Written = ({ rev: number; behind?: false; refused?: string[] } & Missing) | (Changes & { behind: true });
export const writeParts = async (key: string, body: { rev: number; last: number; parts: Parts; by: string }) =>
  checked(await apiJson<Written>(at(key), "POST", body));

/** Deleted on another device: nothing more is kept under its key. */
export const isDeleted = (e: unknown) => e instanceof ApiError && e.status === 410;

/** Conversations deleted here the server hasn't heard of yet (keys): out
 * of the list meanwhile. */
const deletes = storedJson("moire.generate.trialDeletes.v1",
  got => Array.isArray(got) ? got.filter((k): k is string => !!validKey(k)) : []);
export const pendingDeletes = deletes.read;

/** Names given here to conversations only listed so far (by key), until
 * the rest of the conversation is here to take them. */
const names = storedJson("moire.generate.conversationNames.v1", got => Object.fromEntries(
  Object.entries(got ?? {}).filter((x): x is [string, string] => !!validKey(x[0]) && typeof x[1] === "string")));
export const pendingNames = names.read;
export function setPendingName(key: string, name?: string) {
  const next = pendingNames();
  if (name) next[key] = name; else delete next[key];
  names.write(next);
}

/** Deletes conversations everywhere, their trials and outcomes too. One
 * that fails waits in the browser and is tried again with the next one
 * (and on the next load). */
export async function deleteThreads(keys: (string | undefined)[] = []) {
  const all = [...new Set([...pendingDeletes(), ...keys.filter((k): k is string => !!validKey(k))])];
  if (!all.length) return;
  deletes.write(all);
  const left: string[] = [];
  for (const key of all) {
    try { await apiJson(at(key), "DELETE"); } catch { left.push(key); }
  }
  // Keys added meanwhile stay.
  deletes.write([...left, ...pendingDeletes().filter(k => !all.includes(k))]);
}
