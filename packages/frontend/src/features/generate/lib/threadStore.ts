/** This browser's copy of the conversations: an entry per part, so a tab
 * writes only what it changed and two never write over each other's
 * private turns, which are nowhere else. The server has the rest
 * (docs/dev/llm-integration-plan.md, "Conversations on every device"). */

import { browserStorage, newThread, NEW_THREAD_NAME, quiet, readThread, type Desk, type Thread, type Turn } from "../components/conversationState";
import type { ToolCall } from "@/features/llm/lib/llmApi";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { hashOf, omit } from "./ids";
import { pictureOf, readAttachment } from "./pictures";
import { fromParts, kindOf, plain, readDesk, toParts, type Parts } from "./threadParts";
import { NOT_SYNCED, sameDesk, type Sync } from "./threadSync";
import { randomKey, validKey } from "./trials";

/** The one entry all conversations were in, before the server kept them. */
export const OLD_KEY = "moire.generate.conversations.v1";
const PREFIX = "moire.generate.conversation/";
const SHOWN = "moire.generate.conversationShown";
const TAB = "moire.generate.tab";
const TABS = "moire.generate.conversationTab/";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** One not heard of this long went without a word (a crash): what it left
 * is anyone's. */
const SILENT = DAY;
/** Then nobody comes back for it. */
const FORGOTTEN = 30 * DAY;

/** A stored thread's header, written after its parts: with it, they are
 * whole. `step` goes up with each change of them: other tabs hear only of a
 * header that differs, and what is private changes nothing else in it. */
type Head = { id: number; last?: number; sync: Sync; gone?: Thread["gone"]; step?: number };
export type Stored = { thread: Thread; sync: Sync; /** Each part as last read or written here (JSON). */ written: Map<string, string> };

const headKey = (key: string) => PREFIX + key;
const partKey = (key: string, part: string) => `${PREFIX}${key}/${part}`;

/** The storage key's thread and part ("" for the header). */
export function storedAt(storageKey: string | null): { key: string; part: string } | null {
  if (!storageKey?.startsWith(PREFIX)) return null;
  const [key, part = ""] = storageKey.slice(PREFIX.length).split("/");
  return { key, part };
}

/** Those that are one tab's, each under its name: two tabs in one
 * conversation each have a message of their own half written. */
const TABBED = ["box", "sending"];
const isTabbed = (part: string) => TABBED.includes(kindOf(part));
/** The parts of a thread that are this browser's alone, beside those
 * `toParts` gives. */
const isOwn = (part: string) => part === "view" || isTabbed(part);
function ownParts(t: Thread, tab: string): Parts {
  return plain({
    [`box:${tab}`]: t.text || t.staged || t.draftMemory ? { text: t.text, staged: t.staged, draftMemory: t.draftMemory } : undefined,
    [`sending:${tab}`]: t.sending,
    view: t.follow != null || t.elsewhere ? { follow: t.follow, elsewhere: t.elsewhere } : undefined,
  });
}
const tabOf = (part: string) => part.split(":")[1] ?? "";

let pageTab: string | undefined;
/** This tab, by a name that outlives a reload. */
export function tabName(): string {
  try {
    const had = validKey(window.sessionStorage.getItem(TAB));
    if (had) return had;
    const made = randomKey();
    window.sessionStorage.setItem(TAB, made);
    return made;
  } catch { /* Storage unavailable: named for as long as the page is. */ }
  return pageTab ??= randomKey();
}

/** When a tab was last here, and whether it has gone since. */
type TabNote = { at: number; left?: boolean };
const tabNote = (store: Storage, tab: string) => parsed(store.getItem(TABS + tab)) as TabNote | null;
/** Notes that `tab` is here, or has gone: what it left in the message box
 * goes to the next one opened. */
export function noteTab(store: Storage | null, tab: string, left = false) {
  try { store?.setItem(TABS + tab, JSON.stringify({ at: Date.now(), ...(left ? { left } : {}) } satisfies TabNote)); } catch { /* As one not heard of. */ }
}
/** Says now and then that `tab` is still here, unless it has gone. */
export function stillHere(store: Storage | null, tab: string) {
  try {
    const note = store && tabNote(store, tab);
    if (!note || (!note.left && Date.now() - note.at >= HOUR)) noteTab(store, tab);
  } catch { /* As one not heard of. */ }
}
const hasGone = (store: Storage, tab: string) => {
  // Written before tabs had names.
  if (!tab) return true;
  const note = tabNote(store, tab);
  return !note || !!note.left || Date.now() - note.at > SILENT;
};
/** Drops what tabs long gone left. */
function forgetTabs(store: Storage) {
  const old = new Set(allKeys(store).filter(k => k.startsWith(TABS)).map(k => k.slice(TABS.length))
    .filter(tab => !(Date.now() - (tabNote(store, tab)?.at ?? 0) < FORGOTTEN)));
  if (!old.size) return;
  for (const k of allKeys(store)) {
    const part = storedAt(k)?.part ?? "";
    if (isTabbed(part) && old.has(tabOf(part))) store.removeItem(k);
  }
  for (const tab of old) store.removeItem(TABS + tab);
}

/** Whether another tab has a message half written, or on its way, in `key`. */
export const writtenElsewhere = (store: Storage, key: string, tab: string) =>
  keysOf(store, key).some(k => { const { part } = storedAt(k)!; return isTabbed(part) && tabOf(part) !== tab; });

/** The user's own images that messages half written or on their way in `key`
 * name, whichever tab they are in. */
export function tabPictures(store: Storage | null, key: string): string[] {
  if (!store) return [];
  return keysOf(store, key).filter(k => isTabbed(storedAt(k)!.part)).flatMap(k => {
    const x = parsed(store.getItem(k)) as { staged?: unknown; attachment?: unknown } | null;
    return [x?.staged, x?.attachment].flatMap(a => pictureOf(readAttachment(a)) ?? []);
  });
}

/** Gives `tab` the message a tab that has gone left in `key`, unless it has
 * one of its own there. */
function adopt(store: Storage, key: string, tab: string) {
  const theirs = keysOf(store, key).map(k => storedAt(k)!.part).filter(isTabbed);
  if (theirs.some(part => tabOf(part) === tab)) return;
  const at = (x: string) => tabNote(store, x)?.at ?? 0;
  const [from] = [...new Set(theirs.map(tabOf))].filter(x => hasGone(store, x)).sort((a, b) => at(b) - at(a));
  if (from === undefined) return;
  for (const part of theirs.filter(x => tabOf(x) === from)) {
    const raw = store.getItem(partKey(key, part))!;
    try {
      store.setItem(partKey(key, `${kindOf(part)}:${tab}`), raw);
      store.removeItem(partKey(key, part));
    } catch { /* No room for both: it stays where it is. */ }
  }
}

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

/** Thread `key` as `tab` has it in this browser, private turns and all. */
export function readStored(store: Storage, key: string, tab: string): Stored | null {
  const head = parsed(store.getItem(headKey(key))) as Head | null;
  if (!head || typeof head !== "object" || typeof head.id !== "number") return null;
  adopt(store, key, tab);
  const written = new Map<string, string>();
  const parts: Parts = {};
  for (const k of keysOf(store, key)) {
    const part = storedAt(k)!.part;
    const raw = store.getItem(k);
    if (!part || raw == null || (isTabbed(part) && tabOf(part) !== tab)) continue;
    written.set(part, raw);
    parts[part] = parsed(raw);
  }
  /** `privateRecipe` as it was kept before the desk had it. */
  const box = parts[`box:${tab}`] as Pick<Thread, "text" | "staged" | "draftMemory" | "privateRecipe"> | undefined;
  const view = parts.view as Pick<Thread, "follow" | "elsewhere"> | undefined;
  const thread = fromParts(parts, {
    // Without a recipe of its own, it has none: not the one on screen.
    ...newThread(head.id, DEFAULT_FORM), key, last: head.last, text: box?.text ?? "", staged: readAttachment(box?.staged), draftMemory: box?.draftMemory,
    sending: parts[`sending:${tab}`] as Thread["sending"], follow: view?.follow, elsewhere: view?.elsewhere, gone: head.gone,
  });
  if (box?.privateRecipe) thread.privateRecipe = true;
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
export function writeStored(store: Storage, t: Thread, sync: Sync, written: Map<string, string>, tab = tabName()): SaveProblem | undefined {
  const key = t.key!;
  const parts = { ...toParts(t), ...ownParts(t, tab) };
  /** The last part changed that other tabs are to hear of. */
  let changed: string | undefined;
  try {
    stillHere(store, tab);
    const was = parsed(store.getItem(headKey(key))) as Head | null;
    // Another tab made room of it: all of it is written again.
    if (!was) written.clear();
    for (const [part, x] of Object.entries(parts)) {
      const raw = jsonOf(part, x);
      // Another tab may have taken this one for gone, and what it left.
      if ((isTabbed(part) ? store.getItem(partKey(key, part)) : written.get(part)) === raw) { written.set(part, raw); continue; }
      // A private turn another tab wrote is whole only here: its place,
      // come back from the server, never goes over it.
      if ((x as Turn).elsewhere && kindOf(part) === "turn") {
        const there = parsed(store.getItem(partKey(key, part))) as Turn | null;
        if (there && !there.elsewhere) continue;
      }
      store.setItem(partKey(key, part), raw);
      written.set(part, raw);
      if (!isOwn(part)) changed = part;
    }
    for (const part of [...written.keys()]) {
      if (part in parts) continue;
      store.removeItem(partKey(key, part));
      written.delete(part);
      if (!isOwn(part)) changed = part;
    }
    // Another tab further on with the server: its word stands.
    const word = was?.sync && was.sync.rev > sync.rev ? was.sync : sync;
    const step = (was?.step ?? 0) + (changed ? 1 : 0);
    store.setItem(headKey(key), JSON.stringify({ id: t.id, last: t.last, sync: word, ...(t.gone ? { gone: t.gone } : {}), step } satisfies Head));
    return undefined;
  } catch (e) {
    // Stored, but not told: once more with the next try, which tells it.
    if (changed) written.set(changed, "");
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
      const own = readDesk(parts.desk)!;
      const secret = (x: Desk) => !!desk?.privateRecipe && !x.privateRecipe;
      // Not noted as written: this tab's own stays its own.
      if (!desk) continue;
      if (sameDesk(desk, own)) {
        if (secret(own)) { parts.desk = { ...own, privateRecipe: true }; took = true; }
      } else if (!elsewhere || !sameDesk(desk, elsewhere) || secret(elsewhere)) { elsewhere = desk; took = true; }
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
  || !!t.branches?.some(b => [...b.brief.verdicts, ...(b.brief.previousVerdicts ?? [])].some(v => v.private))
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
 * latest, or a new one with `form`; `old`, the keys still in the old entry. */
export function readAll(form: GenerateForm, tab = tabName()): { stored: Stored[]; old: Set<string> } {
  const stored: Stored[] = [];
  const old = new Set<string>();
  try {
    const store = browserStorage();
    if (store) {
      forgetTabs(store);
      for (const key of storedKeys(store)) {
        try { const t = readStored(store, key, tab); if (t) stored.push(t); } catch { /* One that doesn't read is left alone. */ }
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

