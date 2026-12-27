/** The conversations open on this page: what is shown, saved in the browser
 * and kept in step with the server
 * (docs/dev/llm-integration-plan.md, "Conversations on every device").
 * `useThreads` puts it in React; nothing here knows of it. */

import { browserStorage, NEW_THREAD_NAME, newThread, nextThreadId, UNNAMED, withTurnIds, type Thread } from "./conversationState";
import { recipeEdits } from "./recipeEdits";
import { isNotFound } from "@/lib/api";
import { prunedBriefs } from "./brief";
import { markDraftPrivate, saveDraft } from "./generateDraft";
import { DEFAULT_FORM, type GenerateForm } from "./generateForm";
import { copyPictures, dropPictures, sendPicture, sweepPictures, threadPictures } from "./pictures";
import { recipeKey } from "./threadParts";
import { holdsPrivate, share, sharingOf } from "./threadShare";
import {
  dropOld, dropStored, holdsMessage, readAll, readStored, storedAt, tabPictures, takeMessage, withStored,
  readShown, writeShown, writeStored, writtenElsewhere, type SaveProblem,
} from "./threadStore";
import { claimTab, noteTab, stillHere, whenAsked } from "./tabs";
import { NOT_SYNCED, outgoing, reconcile, sent, takeDesk, worthSaving, type Change, type Outgoing, type Sync } from "./threadSync";
import { deleteThreads, fetchChanges, isDeleted, pendingDeletes, pendingNames, setPendingName, writeParts, type Changes, type ThreadRow } from "./threadsApi";
import { randomKey, taints } from "./trials";

export type ThreadPatch = Partial<Thread> | ((t: Thread) => Partial<Thread>);

/** What of the conversation shown is on this device alone, and why: the
 * browser couldn't store it, or the server won't take it. */
export type StorageNote = SaveProblem | "refused";

const SAVE_DELAY = 500;
/** After the last change, longer than `SAVE_DELAY`: what is sent is stored first. */
const SEND_DELAY = 800;
const BROWSER = "moire.generate.browser";

type Entry = {
  thread: Thread;
  sync: Sync;
  written: Map<string, string>;
  /** Changed since it was stored, or compared with the server's. */
  unsaved: boolean; unsent: boolean;
  /** Parts the server refused, by hash: not sent again until they change. */
  refused: Record<string, string>;
  /** Still in the old one entry (`threadStore.OLD_KEY`). */
  old: boolean;
  problem?: SaveProblem;
  /** The recipe it was started with here: left with nothing said and this
   * unchanged, there is nothing to keep. */
  start?: GenerateForm;
};
export type Snapshot = { threads: Thread[]; storage?: StorageNote };

/** This browser, by a name of its own that says nothing else. */
function browserName() {
  try {
    const store = browserStorage();
    const had = store?.getItem(BROWSER);
    if (had) return had;
    const made = randomKey();
    store?.setItem(BROWSER, made);
    return made;
  } catch { return randomKey(); }
}

let watched = false;
/** Notes that this tab is here, hidden or not, and when it goes, whatever
 * page of the app it shows by then. */
function watchTab(tab: string) {
  if (watched) return;
  watched = true;
  window.setInterval(() => stillHere(browserStorage(), tab), 3_600_000);
  window.addEventListener("pagehide", () => noteTab(browserStorage(), tab, true));
  window.addEventListener("pageshow", () => noteTab(browserStorage(), tab));
}

/** `next`, changed from `t`, with what private turns ask for marked:
 * a recipe edited while Private turn was on (`form`, as it is now), the
 * edits logged beside a private turn, and the turn the name came from.
 * Every change to a thread goes through here. Pure. */
function marked(t: Thread, next: Thread, form: GenerateForm): Thread {
  const had = new Set(t.turns.map(x => x.id));
  const added = next.turns.filter(x => !had.has(x.id) && !x.elsewhere);
  const out = { ...next };
  // Not known what it was when turned on: it may have been edited since.
  if (t.draftMemory?.private && t.draftMemory.recipe !== recipeKey(form)) out.privateRecipe = true;
  // The turn that said so goes (Retry, Edit): the recipe still holds it.
  const stays = new Set(next.turns.map(x => x.id));
  if (t.turns.some(x => !stays.has(x.id) && !x.elsewhere && taints(x))) out.privateRecipe = true;
  if (out.draftMemory?.private && (!out.draftMemory.recipe || !t.draftMemory?.private)) {
    out.draftMemory = { ...out.draftMemory, recipe: recipeKey(form) };
  }
  if (added.length) {
    const kept = added.some(x => x.private);
    const first = out.privateRecipe ? added[0].id : undefined;
    out.turns = next.turns.map(x => !added.includes(x) ? x
      : x.id === first ? { ...x, kept: "recipe" } : kept && !x.private ? { ...x, kept: x.kept ?? "note" } : x);
    if (first != null) out.privateRecipe = undefined;
  }
  if (next.name !== t.name) {
    // Named after its first answer: as private as that turn is.
    const last = out.turns[out.turns.length - 1];
    out.nameLocal = t.name === NEW_THREAD_NAME && added.length > 0 && sharingOf(out, {}).turn(last) || undefined;
  }
  return out;
}

export class ThreadSession {
  private entries: Entry[];
  /** The form Generate has, the shown thread's draft. */
  private form: GenerateForm;
  /** Whether `form` is the shown thread's yet: until Conversation has shown,
   * it is Manual's. */
  private formed = false;
  private snapshot!: Snapshot;
  private listeners = new Set<() => void>();
  private saving = 0;
  private sending = 0;
  /** One exchange with the server at a time. */
  private chain: Promise<unknown> = Promise.resolve();
  private queued = new Set<string>();
  private browser = browserName();
  private me = `${this.browser}.${randomKey().slice(0, 12)}`;
  private deleting = false;
  /** The user did something here since the page was last brought up. */
  private touched = false;
  /** Deleted on this page: a list read before that still has them. */
  private dropped = new Set<string>();
  /** Names given to conversations only listed so far (`setPendingName`). */
  private names = pendingNames();
  readonly tab: string;
  /** Not known yet whether the tab this one is, or is a copy of, is still
   * here: what others left waits until then. */
  private settling: boolean;
  private running = false;
  private unasked?: () => void;

  constructor(form: GenerateForm) {
    this.form = form;
    const { tab, settling } = claimTab(browserStorage());
    this.tab = tab;
    this.settling = !!settling;
    void settling?.then(this.settled);
    noteTab(browserStorage(), this.tab);
    const { stored, old } = readAll(form, this.tab, !this.settling);
    const gone = pendingDeletes();
    const left = stored.filter(s => !gone.includes(s.thread.key!));
    this.entries = (left.length ? left : [{ thread: newThread(nextThreadId(stored.map(s => s.thread)), form), sync: NOT_SYNCED, written: new Map() }])
      .map(s => ({ ...s, unsaved: old.has(s.thread.key!), unsent: true, refused: {}, old: old.has(s.thread.key!), ...(s.written.size || old.has(s.thread.key!) ? {} : { start: form }) }));
    // Ids are the page's own: two browser tabs may have given the same.
    const ids = new Set<number>();
    for (const e of this.entries) {
      if (ids.has(e.thread.id)) e.thread = { ...e.thread, id: nextThreadId(this.entries.map(x => x.thread)) };
      ids.add(e.thread.id);
    }
    this.publish();
  }

  // For React.

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getSnapshot = () => this.snapshot;
  /** The message being typed in the thread shown. */
  shownText = () => this.shown.thread.text;
  private publish() {
    const threads = this.entries.map(e => e.thread);
    const storage = this.note();
    const was = this.snapshot;
    if (was && was.storage === storage && was.threads.length === threads.length && was.threads.every((t, i) => t === threads[i])) return;
    this.snapshot = { threads: was && was.threads.length === threads.length && was.threads.every((t, i) => t === threads[i]) ? was.threads : threads, storage };
    this.listeners.forEach(l => l());
  }

  /** What the user should know: only of what is nowhere else. */
  private note(): StorageNote | undefined {
    const alone = this.entries.find(e => e.problem && !e.thread.stub && worthSaving(e.thread)
      && (e.unsent || !e.sync.rev || holdsPrivate(e.thread, e.sync.foreign)));
    return alone?.problem ?? (Object.keys(this.entries[0].refused).length ? "refused" : undefined);
  }

  start() {
    this.running = true;
    watchTab(this.tab);
    this.unasked = whenAsked(this.rewrite);
    window.addEventListener("pageshow", this.back);
    window.addEventListener("pagehide", this.leave);
    window.addEventListener("storage", this.stored);
    window.addEventListener("online", this.send);
    window.addEventListener("pointerdown", this.touch, true);
    window.addEventListener("keydown", this.touch, true);
    window.addEventListener("input", this.touch, true);
    document.addEventListener("visibilitychange", this.seen);
    void this.retryDeletes();
    void sweepPictures(key => {
      const t = this.find(key)?.thread;
      const here = t && !t.stub ? [...threadPictures(t)] : undefined;
      // Another tab's message may be waiting with one.
      const waiting = tabPictures(browserStorage(), key);
      return here || waiting.length ? new Set([...(here ?? []), ...waiting]) : undefined;
    });
    this.schedule();
  }
  stop() {
    this.running = false;
    this.unasked?.();
    this.leave();
    window.removeEventListener("pageshow", this.back);
    window.removeEventListener("pagehide", this.leave);
    window.removeEventListener("storage", this.stored);
    window.removeEventListener("online", this.send);
    window.removeEventListener("pointerdown", this.touch, true);
    window.removeEventListener("keydown", this.touch, true);
    window.removeEventListener("input", this.touch, true);
    document.removeEventListener("visibilitychange", this.seen);
  }
  /** Saves now, here and there: the page may not come back. */
  leave = () => { this.save(); this.send(); };
  /** The page came back as it was: another tab may have taken it for gone. */
  private back = (event: PageTransitionEvent) => { if (event.persisted) this.rewrite(); };
  /** Stores this tab's messages again where another took them. */
  private rewrite = () => {
    for (const e of this.entries) if (holdsMessage(e.thread)) e.unsaved = true;
    this.schedule();
  };
  /** The tab whose name this one had is known to be here, or to have gone:
   * what it, or one before it, left is this one's now. */
  private settled = () => {
    this.settling = false;
    if (!this.running) return;
    try {
      const store = browserStorage();
      if (store) for (const e of this.entries) if (!e.thread.stub && takeMessage(store, e, this.tab)) e.unsaved = true;
    } catch { /* Storage unavailable: nothing was left there. */ }
    this.schedule();
    this.publish();
  };
  private touch = () => { this.touched = true; };
  private seen = () => {
    if (document.visibilityState === "hidden") this.leave();
    else this.touched = false;
  };

  // Changes.

  private get shown() { return this.entries[0]; }
  private find = (key: string | undefined) => this.entries.find(e => e.thread.key === key);
  /** The thread with the draft it has: the shown one's is the form. */
  private whole(e: Entry): Thread {
    return e === this.shown && e.thread.draft !== this.form ? { ...e.thread, draft: this.form } : e.thread;
  }
  private changed(e: Entry) {
    e.unsaved = e.unsent = true;
    this.schedule();
  }
  private schedule() {
    window.clearTimeout(this.saving);
    window.clearTimeout(this.sending);
    this.saving = window.setTimeout(this.save, SAVE_DELAY);
    this.sending = window.setTimeout(this.send, SEND_DELAY);
  }

  /** The form changed while Conversation shows it. */
  setForm(form: GenerateForm) {
    this.formed = true;
    if (form === this.form) return;
    this.form = form;
    this.changed(this.shown);
  }

  /** Changes thread `id` from its latest state; a turn added gets its id
   * and times it. What the model added to a brief goes with its turn (a
   * message taken back, an answer asked again). */
  update = (id: number, patch: ThreadPatch) => {
    const e = this.entries.find(x => x.thread.id === id);
    if (!e) return;
    if (e.thread.stub) {
      // Only its row is here (a rename in the list): the change waits for the rest.
      if (typeof patch !== "function" && patch.name) {
        this.names[e.thread.key!] = patch.name;
        setPendingName(e.thread.key!, patch.name);
        e.thread = { ...e.thread, name: patch.name };
        this.publish();
      }
      void this.load(e).then(ok => { if (ok) this.update(id, patch); });
      return;
    }
    const t = e.thread;
    const next = { ...t, ...(typeof patch === "function" ? patch(t) : patch) };
    next.turns = withTurnIds(next.turns);
    // The proposal worked on is settled: another still open is next.
    const open = next.pending ? undefined : [...next.turns].reverse().find(x => x.open);
    if (open) {
      next.pending = { ...open.open!, option: open.open!.option ?? 0, skipped: open.open!.skipped ?? [], turn: open.id };
      next.turns = next.turns.map(({ open: o, ...x }) => x.id === open.id || !o ? x : { ...x, open: o });
    }
    const done = prunedBriefs(marked(t, next, this.whole(e).draft));
    e.thread = done.turns.some(x => !t.turns.some(y => y.id === x.id)) ? { ...done, last: Date.now() } : done;
    this.changed(e);
    this.publish();
  };

  /** Shows `target`: one of these, or a new one. The one shown keeps the
   * form as its draft, unless `discard`ed (deleted everywhere). */
  switchTo(target: Thread, discard = false): Thread {
    const from = this.shown;
    // Left before it ever showed (a remix starting its own): its draft is as it was.
    if (this.formed) from.thread = this.whole(from);
    this.formed = true;
    let to = this.find(target.key);
    if (to === from) return from.thread;
    if (!to) to = { thread: target, sync: NOT_SYNCED, written: new Map(), unsaved: true, unsent: true, refused: {}, old: false, start: target.draft };
    this.settle(to);
    this.form = to.thread.draft;
    this.entries = [to, ...this.entries.filter(e => e !== to)];
    if (discard) this.remove(from.thread.id);
    else {
      this.settle(from);
      from.unsaved = from.unsent = true;
      const { thread: t, start } = from;
      if (t.gone === "empty" || (start && !t.text.trim() && !t.staged && !t.sending && !worthSaving(t) && !recipeEdits(start, t.draft).length)) this.forget(from);
    }
    to.unsaved = true;
    this.schedule();
    this.publish();
    return to.thread;
  }
  /** `e` no longer, or not yet, under the user's hands: it takes the desk
   * another device left, unless its own changed since. */
  private settle(e: Entry) {
    if (!e.thread.elsewhere) return;
    if (e.thread.gone || e.thread.elsewhere.asked || this.ownDesk(e)) e.thread = { ...e.thread, elsewhere: undefined };
    else Object.assign(e, takeDesk(e.thread, e.sync));
  }

  /** Puts the desk another device left in place of the shown one: the
   * thread then, whose draft goes in the form. */
  takeElsewhere(): Thread {
    const e = this.shown;
    Object.assign(e, takeDesk(e.thread, e.sync));
    this.form = e.thread.draft;
    this.changed(e);
    this.publish();
    return e.thread;
  }
  /** Whether `e`'s desk is this device's own: changed since it was last in
   * step, or held back. */
  private ownDesk(e: Entry) {
    const t = this.whole(e);
    const shared = share(t, e.sync.foreign);
    return shared.withheld.has("desk") || !!outgoing(t, e.sync, shared).parts.desk;
  }
  /** Whether another device's desk can go in place unasked: the shown one
   * wasn't changed here, and nobody is at this page. */
  followsDesk = () => !this.touched && !!this.shown.thread.elsewhere && !this.shown.thread.elsewhere.asked && !this.ownDesk(this.shown);

  /** Deletes a conversation that isn't the one shown, everywhere. */
  remove = (id: number) => {
    const e = this.entries.find(x => x.thread.id === id);
    if (!e || e === this.shown) return;
    this.forget(e);
    this.dropped.add(e.thread.key!);
    void deleteThreads([e.thread.key]);
    this.publish();
  };
  /** Gives `e`, all here now, the name it was given while only listed. */
  private named(e: Entry) {
    const name = this.names[e.thread.key!];
    if (name && e.thread.name !== name) this.update(e.thread.id, { name });
  }
  private unname(key: string) {
    if (!(key in this.names)) return;
    delete this.names[key];
    setPendingName(key);
  }
  private forget(e: Entry) {
    this.entries = this.entries.filter(x => x !== e);
    void dropPictures(e.thread.key!);
    this.unname(e.thread.key!);
    try {
      const store = browserStorage();
      if (store) { dropStored(store, e.thread.key!); dropOld(store, e.thread.key!); }
    } catch { /* Storage unavailable: nothing of it is there. */ }
  }
  /** One deleted elsewhere goes on as a conversation of its own. */
  keep(id: number) {
    const e = this.entries.find(x => x.thread.id === id);
    if (!e?.thread.gone) return;
    const was = e.thread.key!;
    e.thread = { ...this.whole(e), key: randomKey(), gone: undefined };
    void copyPictures(was, e.thread.key!, threadPictures(e.thread));
    e.sync = { ...NOT_SYNCED, foreign: e.sync.foreign };
    e.written = new Map();
    e.unsaved = e.unsent = true;
    this.save();
    if (!e.problem) try { dropStored(browserStorage()!, was); } catch { /* Not there either. */ }
    this.schedule();
    this.publish();
  }

  /** The rest of a thread only listed so far; null when it can't be had. */
  async open(id: number): Promise<Thread | null> {
    const e = this.entries.find(x => x.thread.id === id);
    return e && (!e.thread.stub || await this.load(e)) && this.entries.includes(e) ? e.thread : null;
  }
  private load(e: Entry): Promise<boolean> {
    return this.inTurn(async () => {
      if (!e.thread.stub) return true;
      if (this.fromStore(e)) { this.named(e); return true; }
      try {
        const got = await fetchChanges(e.thread.key!, 0);
        // Not the recipe on screen: that is another conversation's.
        const empty = { ...newThread(e.thread.id, DEFAULT_FORM), key: e.thread.key, last: got.last };
        // Nothing is here, so nothing is this page's own come back.
        const { thread, sync } = reconcile(empty, NOT_SYNCED, got.parts, got.rev, "", false);
        Object.assign(e, { thread, sync, written: new Map(), unsaved: true });
        this.named(e);
        this.schedule();
        this.publish();
        return true;
      } catch (err) {
        if (isDeleted(err)) { this.forget(e); this.publish(); }
        return false;
      }
    });
  }

  // The browser's store.

  /** Stores the draft Generate has with the conversation it is of. Always
   * the two together: a load opens that conversation on that draft, and
   * another tab's of either would put its recipe in this one's place. */
  holdDraft = (form: GenerateForm, secret: boolean) => {
    saveDraft(form);
    markDraftPrivate(secret);
    const store = browserStorage();
    if (store) writeShown(store, this.shown.thread.key!);
  };
  /** The same as this tab is left, where another tab's stand now. */
  leaveDraft = (form: GenerateForm, secret: boolean) => {
    const store = browserStorage();
    if (store && readShown(store) !== this.shown.thread.key) this.holdDraft(form, secret);
  };

  save = () => {
    window.clearTimeout(this.saving);
    const store = browserStorage();
    for (const e of [...this.entries]) if (e.unsaved && !e.thread.stub) this.write(store, e);
    this.publish();
  };
  private write(store: Storage | null, e: Entry) {
    if (!store) { e.problem = "unavailable"; return; }
    this.absorb(store, e);
    const put = () => writeStored(store, this.whole(e), e.sync, e.written, this.tab);
    e.problem = put();
    while (e.problem === "full" && this.makeRoom(store, e)) e.problem = put();
    if (e.problem) return;
    e.unsaved = false;
    if (e.thread.name === this.names[e.thread.key!]) this.unname(e.thread.key!);
  }
  /** Lets the longest unused conversation the server has whole leave the
   * browser: it is read again when opened. False when there is none. */
  private makeRoom(store: Storage, but: Entry): boolean {
    const spare = this.entries.filter(e => e !== but && e !== this.shown && !e.thread.stub && !e.thread.gone && !e.old && !e.unsaved
      && !e.unsent && e.sync.rev > 0 && !Object.keys(e.refused).length && e.written.size > 0 && !holdsPrivate(e.thread, e.sync.foreign)
      && !writtenElsewhere(store, e.thread.key!, this.tab))
      .sort((a, b) => (a.thread.last ?? 0) - (b.thread.last ?? 0))[0];
    if (!spare) return false;
    dropStored(store, spare.thread.key!);
    const { id, key, name, last } = spare.thread;
    Object.assign(spare, this.stub({ key: key!, name, last: last ?? 0 }, id));
    return true;
  }
  private stub(row: Pick<ThreadRow, "key" | "name" | "last">, id: number): Entry {
    return {
      thread: { ...newThread(id, DEFAULT_FORM), key: row.key, name: this.names[row.key] || row.name || UNNAMED, last: row.last, stub: true },
      sync: NOT_SYNCED, written: new Map(), unsaved: false, unsent: false, refused: {}, old: false,
    };
  }
  /** What another tab stored of `e` since. */
  private absorb(store: Storage, e: Entry) {
    const got = withStored(store, this.whole(e), e.sync, e.written, e === this.shown);
    if (!got) return;
    // The form stays the form's: a thread's draft is replaced only when it isn't shown.
    e.thread = e === this.shown ? { ...got.thread, draft: e.thread.draft } : got.thread;
    e.sync = got.sync;
    e.unsent = true;
  }
  private stored = (event: StorageEvent) => {
    const at = storedAt(event.key);
    // The header is written last: then the rest is whole.
    if (!at || at.part || event.newValue == null) return;
    const store = browserStorage();
    if (!store) return;
    const e = this.find(at.key);
    if (e && !e.thread.stub) this.absorb(store, e);
    else if (!pendingDeletes().includes(at.key)) {
      const entry = e ?? this.stub({ key: at.key, name: "", last: 0 }, nextThreadId(this.entries.map(x => x.thread)));
      if (this.fromStore(entry) && !e) this.entries.push(entry);
    }
    this.publish();
  };
  /** Reads a thread only listed so far from the browser's store, where
   * another tab has put it since; false when it isn't there. */
  private fromStore(e: Entry): boolean {
    try {
      const store = browserStorage();
      const got = store && readStored(store, e.thread.key!, this.tab, !this.settling);
      if (!got) return false;
      Object.assign(e, got, { thread: { ...got.thread, id: e.thread.id }, unsent: true });
      return true;
    } catch { return false; }
  }

  // The server.

  private ours = (by: string) => by.startsWith(this.browser + ".");
  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const done = this.chain.then(run);
    this.chain = done.catch(() => { });
    return done;
  }

  /** Brings every conversation changed since in step with the server; one
   * that can't be is tried again with the next list. */
  send = () => {
    window.clearTimeout(this.sending);
    // Those with nothing private first: moved over, they make room for the rest.
    const due = this.entries.filter(e => e.unsent && !e.thread.stub && !e.thread.gone);
    const last = new Set(due.length > 1 ? due.filter(e => holdsPrivate(e.thread, e.sync.foreign)) : []);
    for (const e of [...due.filter(x => !last.has(x)), ...last]) this.queue(e);
  };
  private queue(e: Entry) {
    const key = e.thread.key!;
    if (this.queued.has(key)) return;
    this.queued.add(key);
    void this.inTurn(async () => {
      this.queued.delete(key);
      if (this.entries.includes(e) && !e.thread.stub && !e.thread.gone && e.thread.key === key) await this.exchange(e);
    }).catch(() => { /* Offline, or the server is down: the next list tries again. */ });
  }

  /** The list as the server has it now. */
  rows(rows: ThreadRow[]) {
    stillHere(browserStorage(), this.tab);
    const deleted = pendingDeletes();
    const listed = new Map(rows.filter(r => !deleted.includes(r.key) && !this.dropped.has(r.key)).map(r => [r.key, r]));
    const gone = this.entries.filter(e => e.thread.stub && !listed.has(e.thread.key!) && e !== this.shown);
    this.entries = this.entries.filter(e => !gone.includes(e));
    for (const e of this.entries) {
      const row = listed.get(e.thread.key!);
      if (e.thread.stub) {
        const name = this.names[e.thread.key!] || row?.name || UNNAMED;
        if (row && (e.thread.name !== name || e.thread.last !== row.last)) e.thread = { ...e.thread, name, last: row.last };
      } else if (!e.thread.gone && (row ? row.rev !== e.sync.rev : e.sync.rev > 0)) this.queue(e);
    }
    const have = new Set(this.entries.map(e => e.thread.key));
    for (const row of listed.values()) {
      if (!have.has(row.key)) this.entries.push(this.stub(row, nextThreadId(this.entries.map(e => e.thread))));
    }
    for (const key of Object.keys(this.names)) {
      const e = this.find(key);
      if (!e) this.unname(key);
      else if (e.thread.stub) void this.load(e);
      else this.named(e);
    }
    this.publish();
    this.send();
    void this.retryDeletes();
  }
  private async retryDeletes() {
    if (this.deleting || !pendingDeletes().length) return;
    this.deleting = true;
    try { await deleteThreads(); } finally { this.deleting = false; }
  }

  private take(e: Entry, got: { rev: number; last: number; parts: Change[] }) {
    // The server is behind what it had (a backup put back): compared whole.
    const sync = got.rev < e.sync.rev ? { ...NOT_SYNCED, foreign: e.sync.foreign, desk: e.sync.desk } : e.sync;
    const { thread, sync: now } = reconcile(this.whole(e), sync, got.parts, got.rev, this.me, e === this.shown, this.ours);
    const was = e.thread;
    e.thread = { ...thread, last: Math.max(was.last ?? 0, got.last), ...(e === this.shown ? { draft: was.draft } : {}) };
    e.sync = now;
    e.unsaved = true;
  }
  /** What of `e` to send, without what the server refused before. */
  private due(e: Entry): Outgoing {
    const out = outgoing(this.whole(e), e.sync);
    for (const [id, hash] of Object.entries(e.refused)) {
      if (out.hashes[id] === hash) { delete out.parts[id]; delete out.hashes[id]; }
      else delete e.refused[id];
    }
    return out;
  }

  /** `e` and the server's copy brought in step: what changed there taken,
   * what changed here sent, again while either moves. */
  private async exchange(e: Entry) {
    const key = e.thread.key!;
    const here = () => this.entries.includes(e) && !e.thread.stub && e.thread.key === key;
    /** The desk offered before this: worked past, it is no longer. */
    const offered = e.thread.elsewhere;
    try {
      let pulled = false;
      for (let round = 0; round < 8 && here(); round++) {
        // Stored first: a private turn must be, before its place is anywhere.
        if (e.unsaved) this.save();
        const { rev } = e.sync;
        if (!rev && !worthSaving(e.thread)) { e.unsent = false; break; }
        e.unsent = false;
        const out = this.due(e);
        let got: Changes | undefined;
        if (Object.keys(out.parts).length) {
          const res = await writeParts(key, { rev, last: e.thread.last ?? Date.now(), parts: out.parts, by: this.me });
          if (!here()) return;
          if (!("parts" in res)) {
            // Another tab moved on meanwhile: compared again from there.
            if (e.sync.rev !== rev) continue;
            for (const id of res.refused ?? []) { e.refused[id] = out.hashes[id]; delete out.parts[id]; }
            e.sync = sent(e.sync, out, res.rev);
            if (out.parts.desk && e.thread.elsewhere) {
              e.thread = { ...e.thread, elsewhere: e.thread.elsewhere === offered ? undefined : { ...e.thread.elsewhere, asked: true } };
            }
            e.unsaved = true;
            await this.sendPictures(e, res.missing);
            if (e.unsent) continue;
            break;
          }
          got = res;
        } else {
          if (pulled) break;
          got = await fetchChanges(key, rev);
          if (!here()) return;
          // Behind this browser: read whole.
          if (got.rev < rev) got = await fetchChanges(key, 0);
          if (!here()) return;
        }
        pulled = true;
        const store = browserStorage();
        if (store) this.absorb(store, e);
        // Another tab took these already, and maybe more.
        if (e.sync.rev === rev && got.rev !== rev) this.take(e, got);
        await this.sendPictures(e, got.missing);
        this.publish();
      }
      this.confirmed(e);
    } catch (err) {
      e.unsent = true;
      if (!here()) return;
      if (isNotFound(err)) {
        // Never there, or lost there: sent whole with the next try.
        e.sync = { ...NOT_SYNCED, foreign: e.sync.foreign, desk: e.sync.desk };
        this.schedule();
      } else if (isDeleted(err)) this.deletedElsewhere(e);
      else throw err;
    } finally {
      this.publish();
    }
  }
  /** Sends the images the server is without, after the turns that name them:
   * only those `threadShare` lets go. */
  private async sendPictures(e: Entry, missing: string[] = []) {
    if (!missing.length) return;
    for (const id of missing) if (share(this.whole(e), e.sync.foreign).pictures.has(id)) await sendPicture(e.thread.key!, id);
  }
  /** `e` is on the server: it leaves the old entry, once what the server
   * doesn't have is stored. */
  private confirmed(e: Entry) {
    if (e.unsaved) this.save();
    if (!e.unsent && e.thread.name === this.names[e.thread.key!]) this.unname(e.thread.key!);
    const whole = !e.problem || (e.sync.rev > 0 && !Object.keys(e.refused).length && !holdsPrivate(e.thread, e.sync.foreign));
    if (!e.old || e.unsent || !whole) return;
    try {
      const store = browserStorage();
      if (!store) return;
      dropOld(store, e.thread.key!);
      e.old = false;
      // The room it took may be what the rest waited for.
      if (this.entries.some(x => x.problem === "full")) this.save();
    } catch { /* Still there: again on the next load. */ }
  }
  /** Deleted on another device: here too, but what only this one has. */
  private deletedElsewhere(e: Entry) {
    const only = holdsPrivate(e.thread, e.sync.foreign) || Object.keys(outgoing(this.whole(e), e.sync).parts).length > 0;
    e.unsent = false;
    if (only || e === this.shown) {
      e.thread = { ...e.thread, gone: only ? "kept" : "empty", elsewhere: undefined };
      e.unsaved = true;
      this.save();
    } else this.forget(e);
    if (e.old) { try { dropOld(browserStorage()!, e.thread.key!); e.old = false; } catch { /* Tried again on the next load. */ } }
  }
}
