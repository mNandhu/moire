/** This browser's copy of the conversations: an entry per part, so a tab
 * writes only what it changed and two never write over each other's
 * private turns, which are nowhere else. The server has the rest
 * (docs/dev/llm-integration-plan.md, "Conversations on every device"). */

import { browserStorage, newThread, NEW_THREAD_NAME, quiet, readThread, type Thread, type Turn } from "../components/conversationState";
import type { ToolCall } from "@/features/llm/lib/llmApi";
import type { GenerateForm } from "./generateForm";
import { hashOf, omit } from "./ids";
import { readAttachment } from "./pictures";
import { deskOf, fromParts, kindOf, plain, readDesk, toParts, type Parts } from "./threadParts";
import { NOT_SYNCED, sameDesk, type Sync } from "./threadSync";
import { validKey } from "./trials";

/** The one entry all conversations were in, before the server kept them. */
export const OLD_KEY = "moire.generate.conversations.v1";
const PREFIX = "moire.generate.conversation/";
const SHOWN = "moire.generate.conversationShown";

/** A stored thread's header, written after its parts: with it, they are whole. */
type Head = { id: number; last?: number; sync: Sync; gone?: Thread["gone"] };
export type Stored = { thread: Thread; sync: Sync; /** Each part as last read or written here (JSON). */ written: Map<string, string> };

const headKey = (key: string) => PREFIX + key;
const partKey = (key: string, part: string) => `${PREFIX}${key}/${part}`;

/** The storage key's thread and part ("" for the header). */
export function storedAt(storageKey: string | null): { key: string; part: string } | null {
  if (!storageKey?.startsWith(PREFIX)) return null;
  const [key, part = ""] = storageKey.slice(PREFIX.length).split("/");
  return { key, part };
}

/** The parts of a thread that are this browser's alone, beside those
 * `toParts` gives. */
const OWN = ["box", "sending", "view"];
function ownParts(t: Thread): Parts {
  return plain({
    box: t.text || t.staged || t.draftMemory || t.privateRecipe ? { text: t.text, staged: t.staged, draftMemory: t.draftMemory, privateRecipe: t.privateRecipe } : undefined,
    sending: t.sending,
    view: t.follow != null || t.elsewhere ? { follow: t.follow, elsewhere: t.elsewhere } : undefined,
  });
}
const isOwn = (part: string) => OWN.includes(part);

function parsed(raw: string | null): unknown {
  try { return JSON.parse(raw ?? "null"); } catch { return null; }
}

/** A part as it is stored: without what lookups returned (long, and only
 * for show while the page is open). */
function jsonOf(part: string, x: unknown): string {
  const hush = (o: { calls?: ToolCall[] }) => o.calls ? { ...o, calls: quiet(o.calls) } : o;
  if (kindOf(part) !== "turn") return JSON.stringify(x);
  const turn = x as Turn;
  return JSON.stringify(!turn.calls && !turn.open ? turn
    : { ...hush(turn), ...(turn.open ? { open: { ...turn.open, options: turn.open.options.map(hush) } } : {}) });
}

const allKeys = (store: Storage) => Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => k != null);
function keysOf(store: Storage, key: string): string[] {
  return allKeys(store).filter(k => k === headKey(key) || k.startsWith(headKey(key) + "/"));
}

/** Thread `key` as this browser has it, private turns and all. */
export function readStored(store: Storage, key: string, form: GenerateForm): Stored | null {
  const head = parsed(store.getItem(headKey(key))) as Head | null;
  if (!head || typeof head !== "object" || typeof head.id !== "number") return null;
  const written = new Map<string, string>();
  const parts: Parts = {};
  for (const k of keysOf(store, key)) {
    const part = storedAt(k)!.part;
    const raw = store.getItem(k);
    if (!part || raw == null) continue;
    written.set(part, raw);
    parts[part] = parsed(raw);
  }
  const box = parts.box as Pick<Thread, "text" | "staged" | "draftMemory" | "privateRecipe"> | undefined;
  const view = parts.view as Pick<Thread, "follow" | "elsewhere"> | undefined;
  const thread = fromParts(parts, {
    ...newThread(head.id, form), key, last: head.last, text: box?.text ?? "", staged: readAttachment(box?.staged), draftMemory: box?.draftMemory, privateRecipe: box?.privateRecipe,
    sending: parts.sending as Thread["sending"], follow: view?.follow, elsewhere: view?.elsewhere, gone: head.gone,
  });
  return { thread, sync: { ...NOT_SYNCED, ...head.sync }, written };
}

/** Threads this browser has, whole ones only (keys). */
const storedKeys = (store: Storage) =>
  allKeys(store).flatMap(k => { const at = storedAt(k); return at && !at.part && validKey(at.key) ? [at.key] : []; });

function isQuotaError(e: unknown) {
  return e instanceof DOMException && (e.name === "QuotaExceededError" || e.name === "NS_ERROR_DOM_QUOTA_REACHED"
    || e.code === 22 || e.code === 1014);
}
export type SaveProblem = "full" | "unavailable";

/** Writes what of `t` changed since `written` (updated), its header last.
 * Undefined when all of it is stored. */
export function writeStored(store: Storage, t: Thread, sync: Sync, written: Map<string, string>): SaveProblem | undefined {
  const key = t.key!;
  const parts = { ...toParts(t), ...ownParts(t) };
  try {
    const was = parsed(store.getItem(headKey(key))) as Head | null;
    // Another tab made room of it: all of it is written again.
    if (!was) written.clear();
    for (const [part, x] of Object.entries(parts)) {
      const raw = jsonOf(part, x);
      if (written.get(part) === raw) continue;
      // A private turn another tab wrote is whole only here: its place,
      // come back from the server, never goes over it.
      if ((x as Turn).elsewhere && kindOf(part) === "turn") {
        const there = parsed(store.getItem(partKey(key, part))) as Turn | null;
        if (there && !there.elsewhere) continue;
      }
      store.setItem(partKey(key, part), raw);
      written.set(part, raw);
    }
    for (const part of [...written.keys()]) {
      if (part in parts) continue;
      store.removeItem(partKey(key, part));
      written.delete(part);
    }
    // Another tab further on with the server: its word stands.
    const step = was?.sync && was.sync.rev > sync.rev ? was.sync : sync;
    store.setItem(headKey(key), JSON.stringify({ id: t.id, last: t.last, sync: step, ...(t.gone ? { gone: t.gone } : {}) } satisfies Head));
    return undefined;
  } catch (e) {
    return isQuotaError(e) ? "full" : "unavailable";
  }
}

export function dropStored(store: Storage, key: string) {
  // The header first: parts without one are no thread.
  store.removeItem(headKey(key));
  for (const k of keysOf(store, key)) store.removeItem(k);
}

/** `t` with what another tab stored of it since `written` (updated), but
 * for parts changed here too; undefined where nothing of it changed, or it
 * isn't stored. The message box and what is on its way are each tab's own,
 * and the recipe under the user's hands stays (`shown`): the other tab's is
 * offered. */
export function withStored(store: Storage, t: Thread, sync: Sync, written: Map<string, string>, shown: boolean): { thread: Thread; sync: Sync } | undefined {
  const head = parsed(store.getItem(headKey(t.key!))) as Head | null;
  if (!head) return undefined;
  const changes = new Map<string, string | null>([...written.keys()].map(part => [part, null]));
  for (const k of keysOf(store, t.key!)) changes.set(storedAt(k)!.part, store.getItem(k));
  const parts = toParts(t);
  let took = false;
  let elsewhere = t.elsewhere;
  for (const [part, raw] of changes) {
    if (!part || isOwn(part) || raw === (written.get(part) ?? null)) continue;
    const mine = parts[part] === undefined ? undefined : jsonOf(part, parts[part]);
    const place = kindOf(part) === "turn" && !!(parts[part] as Turn | undefined)?.elsewhere;
    if (mine === (raw ?? undefined)) { if (raw != null) written.set(part, raw); else written.delete(part); continue; }
    if (mine !== written.get(part) && !place) continue;
    if (part === "desk" && shown) {
      const desk = readDesk(parsed(raw));
      // Not noted as written: this tab's own stays its own.
      if (desk && !sameDesk(desk, deskOf(t)) && !(elsewhere && sameDesk(desk, elsewhere))) { elsewhere = desk; took = true; }
      continue;
    }
    if (raw == null) { delete parts[part]; written.delete(part); }
    else { parts[part] = parsed(raw); written.set(part, raw); }
    took = true;
  }
  // Further on with the server: its word stands, but for the recipe here.
  const ahead = head.sync && head.sync.rev > sync.rev;
  if (!took && !ahead) return undefined;
  const base = ahead ? omit(head.sync.base, "desk") : {};
  return {
    thread: took ? fromParts(parts, { ...t, elsewhere }) : t,
    sync: !ahead ? sync : !shown ? head.sync
      : { ...head.sync, base: { ...base, ...(sync.base.desk ? { desk: sync.base.desk } : {}) }, desk: sync.desk },
  };
}

// The move from the one old entry.

type OldThread = Thread & { turns: Thread["turns"] };
const isOld = (t: unknown): t is OldThread => {
  const x = t as Thread | null;
  return !!x && typeof x === "object" && Array.isArray(x.turns) && Array.isArray(x.locks);
};

/** Whether `t` holds anything marked private: then nothing says its name
 * isn't from it. */
const anyPrivate = (t: Thread) => !!t.draftMemory?.private || !!t.sending?.private || !!t.comparisons?.some(c => c.private)
  || t.turns.some(x => x.private || x.batch?.private || x.batch?.trial?.private || x.reopens?.turn.private);

/** The old entry's threads, the one shown first. One without a key gets
 * one from its content, written back: read again, by another tab or after
 * a cut, it is the same conversation. */
function readOld(store: Storage): Thread[] {
  const saved = parsed(store.getItem(OLD_KEY));
  if (!Array.isArray(saved)) return [];
  const threads = saved.filter(isOld);
  if (threads.some(t => !validKey(t.key))) {
    const keyed = saved.map(t => isOld(t) && !validKey(t.key) ? { ...t, key: `old-${hashOf(t)}-${hashOf([t.id, t.turns])}` } : t);
    try { store.setItem(OLD_KEY, JSON.stringify(keyed)); } catch { /* No room: the same key comes of it next time. */ }
    return keyed.filter(isOld).map(moved);
  }
  return threads.map(moved);
}
function moved(t: Thread): Thread {
  const read = readThread(t);
  return anyPrivate(read) && read.name !== NEW_THREAD_NAME ? { ...read, nameLocal: true } : read;
}

/** Takes thread `key` out of the old entry, which goes when it is empty. */
export function dropOld(store: Storage, key: string) {
  const saved = parsed(store.getItem(OLD_KEY));
  if (!Array.isArray(saved)) return;
  const rest = saved.filter(t => !isOld(t) || t.key !== key);
  if (rest.length === saved.length) return;
  if (rest.some(isOld)) store.setItem(OLD_KEY, JSON.stringify(rest));
  else store.removeItem(OLD_KEY);
}

const readShown = (store: Storage) => store.getItem(SHOWN);
export function writeShown(store: Storage, key: string) {
  try { if (store.getItem(SHOWN) !== key) store.setItem(SHOWN, key); } catch { /* Opens on the latest instead. */ }
}

/** Every thread this browser has, the one last shown first, then the
 * latest; `old`, the keys still in the old entry. */
export function readAll(form: GenerateForm): { stored: Stored[]; old: Set<string> } {
  const stored: Stored[] = [];
  const old = new Set<string>();
  try {
    const store = browserStorage();
    if (store) {
      for (const key of storedKeys(store)) {
        try { const t = readStored(store, key, form); if (t) stored.push(t); } catch { /* One that doesn't read is left alone. */ }
      }
      const have = new Set(stored.map(s => s.thread.key));
      const before = readOld(store);
      for (const thread of before) {
        old.add(thread.key!);
        if (!have.has(thread.key)) stored.push({ thread, sync: NOT_SYNCED, written: new Map() });
      }
      const shown = readShown(store) ?? before[0]?.key;
      stored.sort((a, b) => Number(b.thread.key === shown) - Number(a.thread.key === shown) || (b.thread.last ?? 0) - (a.thread.last ?? 0));
    }
  } catch { /* Storage unavailable. The editor still works in memory. */ }
  if (!stored.length) stored.push({ thread: newThread(1, form), sync: NOT_SYNCED, written: new Map() });
  return { stored, old };
}
/** The same, threads alone. */
export const readThreads = (form: GenerateForm): Thread[] => readAll(form).stored.map(s => s.thread);

