/** The browser's tabs, as the conversations' store knows them: each by a name
 * of its own that outlives a reload, with a note of whether it is still here
 * (docs/dev/llm-integration-plan.md, "Conversations on every device"). */

import { browserStorage } from "../components/conversationState";
import { randomKey, validKey } from "./trials";

const TAB = "moire.generate.tab";
export const TABS = "moire.generate.conversationTab/";
const CHANNEL = "moire.generate.tabs";
const HOUR = 3_600_000;
/** How long another tab has to say that a name is its own. */
const ANSWER_WAIT = 1000;

let pageTab: string | undefined;
/** This tab, by a name that outlives a reload. A tab that may be a copy has
 * the original's until `claimTab` settles it. */
export function tabName(): string {
  try {
    const had = validKey(window.sessionStorage.getItem(TAB));
    if (had) return had;
    const made = randomKey();
    window.sessionStorage.setItem(TAB, made);
    owned.add(made);
    return made;
  } catch { /* Storage unavailable: named for as long as the page is. */ }
  pageTab ??= randomKey();
  owned.add(pageTab);
  return pageTab;
}

/** When a tab was last here, and whether it has gone since. */
type TabNote = { at: number; left?: boolean };
export function tabNote(store: Storage, tab: string): TabNote | null {
  try { return JSON.parse(store.getItem(TABS + tab) ?? "null") as TabNote | null; } catch { return null; }
}
/** Notes that `tab` is here, or has gone: what it left in the message box
 * goes to the next one opened. */
export function noteTab(store: Storage | null, tab: string, left = false) {
  try { store?.setItem(TABS + tab, JSON.stringify({ at: Date.now(), ...(left ? { left } : {}) } satisfies TabNote)); } catch { /* As one not heard of. */ }
}
/** Says now and then that `tab` is still here, unless it has gone. */
export function stillHere(store: Storage | null, tab: string) {
  const note = store && tabNote(store, tab);
  if (!note || (!note.left && Date.now() - note.at >= HOUR)) noteTab(store, tab);
}

// A tab duplicated, or opened by a script, starts with a copy of the
// original's session storage, its name included. So does one brought back
// after a crash, whose name is its own: only a tab still here can tell.

/** `ask`: whose name is this? `here`: mine. */
type Word = { ask: string; by: string } | { here: string };
/** The names this page goes by. */
const owned = new Set<string>();
let channel: BroadcastChannel | undefined;
/** The name asked about, while no answer is in. */
let asking: { name: string; by: string; end: (alone: boolean) => void } | undefined;
let claim: { tab: string; settling: Promise<void> } | undefined;
const onAsked = new Set<() => void>();

function open(): boolean {
  if (channel) return true;
  try {
    channel = new BroadcastChannel(CHANNEL);
    channel.onmessage = (e: MessageEvent<Word>) => hear(e.data);
    return true;
  } catch { return false; }
}
function hear(word: Word) {
  if ("here" in word) {
    if (word.here === asking?.name) asking.end(false);
  } else if (owned.has(word.ask)) {
    channel?.postMessage({ here: word.ask } satisfies Word);
    noteTab(browserStorage(), word.ask);
    onAsked.forEach(told => told());
  } else if (word.ask === asking?.name) {
    // Both asking at once, with no original left: one of them has it.
    if (asking.by < word.by) channel?.postMessage({ here: word.ask } satisfies Word);
    else asking.end(false);
  }
}
let listening = false;
/** Answers for this page's names from now on. False where tabs can't talk. */
function listen(): boolean {
  if (!listening) {
    listening = true;
    // Not held open by a page put aside, which can't answer.
    window.addEventListener("pagehide", () => { channel?.close(); channel = undefined; });
    window.addEventListener("pageshow", e => { if (e.persisted) open(); });
  }
  return open();
}

/** The name this page works under. Where the tab's own may be another's
 * still open, that is a new one, and `settling` ends once it is known: with
 * the other noted as gone when nobody answered for it, so that what it left
 * can be taken (`threadStore.adopt`). */
export function claimTab(store: Storage | null): { tab: string; settling?: Promise<void> } {
  if (claim) return claim;
  const name = tabName();
  const heard = listen();
  if (!store || !heard || owned.has(name) || tabNote(store, name)?.left) { owned.add(name); return { tab: name }; }
  const tab = randomKey(), by = randomKey();
  owned.add(tab);
  const settling = new Promise<void>(done => {
    const end = (alone: boolean) => {
      window.clearTimeout(timer);
      asking = claim = undefined;
      // Kept until now: a reload in between asks again.
      try { window.sessionStorage.setItem(TAB, tab); } catch { pageTab = tab; }
      // Here too when answered: the original's own note may not have come through yet.
      noteTab(store, name, alone);
      done();
    };
    const timer = window.setTimeout(() => end(true), ANSWER_WAIT);
    asking = { name, by, end };
  });
  claim = { tab, settling };
  channel?.postMessage({ ask: name, by } satisfies Word);
  return claim;
}
/** Tells `told` when another tab asks whether this one is here: it may have
 * been taken for gone already. Returns how to stop. */
export function whenAsked(told: () => void) {
  onAsked.add(told);
  return () => { onAsked.delete(told); };
}
