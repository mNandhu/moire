/** The images added to a conversation's messages by hand: pasted, dropped or
 * picked (docs/dev/llm-integration-plan.md, "Images of your own"). One that
 * isn't in the library is made ready by the server, which keeps nothing, and
 * held in this browser under its conversation; `threadShare` says which of
 * them the server gets to keep, for other devices. */

import { api, apiRaw, ApiError } from "@/lib/api";
import { imageUrl } from "@/lib/media";
import type { Thread, Turn } from "../components/conversationState";

/** What a message carries: an image of the user's own (`picture`, the id its
 * content gives it) or one of the library's. */
export type Attachment = { picture: string } | { library: string };

export function readAttachment(x: unknown): Attachment | undefined {
  const { picture, library } = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
  if (typeof picture === "string" && /^[0-9a-f]{32}$/.test(picture)) return { picture };
  return typeof library === "string" && library ? { library } : undefined;
}

/** A message's images as saved: a list, or the one a message took once. */
export function readAttachments(x: unknown): Attachment[] | undefined {
  const all = (Array.isArray(x) ? x : [x]).flatMap(a => readAttachment(a) ?? []).slice(0, MAX_ATTACHED);
  return all.length ? all : undefined;
}
/** The most images one message takes (`MAX_ATTACHED` on the server). */
export const MAX_ATTACHED = 6;
export const sameAttachment = (a: Attachment, b: Attachment) =>
  "picture" in a ? "picture" in b && a.picture === b.picture : "library" in b && a.library === b.library;

/** Those staged that `sent` didn't take, undefined for none. */
export const leftOf = (staged: Attachment[] | undefined, sent: readonly Attachment[]) => {
  const left = staged?.filter(a => !sent.some(b => sameAttachment(a, b)));
  return left?.length ? left : undefined;
};

export const pictureOf = (a: Attachment | undefined) => a && "picture" in a ? a.picture : undefined;

const picturesOf = (all: Attachment[] | undefined) => (all ?? []).flatMap(a => pictureOf(a) ?? []);

/** The user's own images `turn` names, those of the turn it keeps for taking
 * it back too. */
export function turnPictures(turn: Partial<Turn>): string[] {
  return [...picturesOf(turn.attachments), ...(turn.reopens?.turn ? turnPictures(turn.reopens.turn) : [])];
}
/** All of them in `t`, what is typed or on its way included. */
export const threadPictures = (t: Thread) => new Set([
  ...t.turns.flatMap(turnPictures), ...picturesOf(t.staged), ...picturesOf(t.sending?.attachments),
]);

// Getting one ready.

/** The server's limit (services/llm/pictures.py), said before a long upload. */
const MAX_BYTES = 25_000_000;
/** The file types asked for: a phone that keeps others converts to one of them. */
export const PICTURE_TYPES = "image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif";

const toBase64 = (blob: Blob) => new Promise<string>((done, fail) => {
  const reader = new FileReader();
  reader.onload = () => done(String(reader.result).replace(/^[^,]*,/, ""));
  reader.onerror = () => fail(reader.error);
  reader.readAsDataURL(blob);
});
export const dataUrl = (data: string) => `data:image/webp;base64,${data}`;

/** `file` scaled down and stripped, as the model is sent it (base64). */
export async function preparePicture(file: Blob): Promise<{ id: string; data: string }> {
  if (file.size > MAX_BYTES) throw new Error("That image is over 25 MB.");
  try {
    return await api("/api/v1/llm/conversations/images/prepare", {
      method: "POST", body: file, headers: { "Content-Type": "application/octet-stream" },
    });
  } catch (e) {
    // A proxy's own page, not the server's words.
    if (e instanceof ApiError && e.status === 413 && e.message.includes("<")) throw new ApiError("That image is too big to upload.", 413);
    throw e;
  }
}

/** The library image an app URL shows, or a link to one; undefined for any other. */
export function libraryImage(url: string, origin = window.location.origin): string | undefined {
  try {
    const at = new URL(url, origin);
    if (at.origin !== origin) return undefined;
    const m = /^\/api\/v1\/images\/(.+)\/(?:thumb|file)$/.exec(at.pathname) ?? /^\/image\/(.+)$/.exec(at.pathname);
    const id = m && decodeURIComponent(m[1]);
    return id?.includes(":") ? id : undefined;
  } catch { return undefined; }
}

export type Given = { library: string } | { files: File[] } | "unreadable";
/** What was pasted or dropped: a library image by its address, else files.
 * "unreadable": there is one, but its page gave no more than a link. Null
 * for anything else. */
export function givenImage(data: DataTransfer): Given | null {
  const html = data.getData("text/html");
  const shown = html ? new DOMParser().parseFromString(html, "text/html").querySelector("img")?.getAttribute("src") : null;
  const links = data.getData("text/uri-list").split(/\r?\n/).filter(l => l && !l.startsWith("#"));
  for (const url of [...links, ...(shown ? [shown] : [])]) {
    const library = libraryImage(url);
    if (library) return { library };
  }
  const files = Array.from(data.files ?? []);
  const images = files.filter(f => f.type.startsWith("image/"));
  // A file of another kind is still tried: the server says what it is.
  if (files.length) return { files: images.length ? images : files.slice(0, 1) };
  return shown ? "unreadable" : null;
}
const baseName = (path: string) => {
  try { path = decodeURIComponent(path); } catch { /* A name with a bare "%". */ }
  return path.trim().split(/[/\\]/).pop()!;
};
/** The image pasted. Null when it is words that were copied, with a picture of
 * them or not (a spreadsheet's cells): a file manager gives its files' names or
 * paths as text, and those aren't. */
export function pastedImage(data: DataTransfer): Given | null {
  const names = new Set(Array.from(data.files ?? [], f => f.name));
  const lines = data.getData("text/plain").split(/\r?\n/).filter(l => l.trim());
  return lines.every(l => names.has(baseName(l)) || names.has(l.trim())) ? givenImage(data) : null;
}

// This browser's copies.

type Kept = { data: string; at: number };
/** The images IndexedDB wouldn't take: here until the page closes. */
const inMemory = new Map<string, Kept>();
const STORE = "pictures";
let opening: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((done, fail) => {
    const ask = window.indexedDB.open("moire.generate.conversations", 1);
    ask.onupgradeneeded = () => ask.result.createObjectStore(STORE);
    ask.onsuccess = () => {
      // Let go of when the browser asks: opened again with the next use.
      ask.result.onversionchange = ask.result.onclose = () => { ask.result.close(); opening = undefined; };
      done(ask.result);
    };
    ask.onerror = () => fail(ask.error);
  }).catch(e => { opening = undefined; throw e; });
  return opening;
}
/** Runs `use` on the store and waits until it is written. */
async function stored<T>(mode: IDBTransactionMode, use: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await database();
  return new Promise<T>((done, fail) => {
    const tx = db.transaction(STORE, mode);
    const ask = use(tx.objectStore(STORE));
    tx.oncomplete = () => done(ask.result);
    tx.onabort = tx.onerror = () => fail(tx.error ?? ask.error);
  });
}

const at = (key: string, id: string) => `${key}/${id}`;
/** Every image of conversation `key` ("/" is in no key, "0" comes after it). */
const allOf = (key: string) => IDBKeyRange.bound(`${key}/`, `${key}0`, false, true);

/** Keeps an image in this browser. False when it is only in memory. */
export async function keepPicture(key: string, id: string, data: string): Promise<boolean> {
  const kept: Kept = { data, at: Date.now() };
  try {
    await stored("readwrite", s => s.put(kept, at(key, id)));
    inMemory.delete(at(key, id));
    return true;
  } catch {
    inMemory.set(at(key, id), kept);
    return false;
  }
}
/** Copies being made, by the conversation they are for. */
const copying = new Map<string, Promise<void>>();
async function localPicture(key: string, id: string): Promise<string | undefined> {
  await copying.get(key);
  const here = inMemory.get(at(key, id));
  if (here) return here.data;
  try { return (await stored<Kept | undefined>("readonly", s => s.get(at(key, id))))?.data; } catch { return undefined; }
}
export async function dropPictures(key: string) {
  for (const k of [...inMemory.keys()]) if (k.startsWith(`${key}/`)) inMemory.delete(k);
  try { await stored("readwrite", s => s.delete(allOf(key))); } catch { /* None are there. */ }
}
/** The images of `ids` under conversation `from`, under `to` as well. What
 * reads those of `to` from now on waits for them. */
export function copyPictures(from: string, to: string, ids: Iterable<string>): Promise<void> {
  const done = (async () => {
    for (const id of ids) {
      const data = await localPicture(from, id);
      if (data) await keepPicture(to, id, data);
    }
  })().finally(() => copying.delete(to));
  copying.set(to, done);
  return done;
}
/** Old enough that no other tab is just adding it. */
const DAY = 24 * 3600_000;
/** Clears what no conversation here uses: `used` is a conversation's own,
 * undefined for one this browser doesn't hold (the server has its images). */
export async function sweepPictures(used: (key: string) => Set<string> | undefined, now = Date.now()) {
  try {
    const keys = (await stored("readonly", s => s.getAllKeys())).map(String);
    for (const k of keys) {
      const [key, id] = k.split("/");
      if (used(key)?.has(id)) continue;
      const kept = await stored<Kept | undefined>("readonly", s => s.get(k));
      if (kept && now - kept.at > DAY) await stored("readwrite", s => s.delete(k));
    }
  } catch { /* Tried again on the next load. */ }
}

// The server's copies.

const pictureUrl = (key: string, id: string) => `/api/v1/llm/conversations/${encodeURIComponent(key)}/images/${id}`;

/** Image `id` of conversation `key` (base64): this browser's copy, else the
 * server's, kept here from then on. Null when neither has it. `mine`: from
 * what stays on this device, so the server isn't asked. */
export async function readPicture(key: string, id: string, mine = false): Promise<string | null> {
  const here = await localPicture(key, id);
  if (here || mine) return here ?? null;
  try {
    const data = await toBase64(await (await apiRaw(pictureUrl(key, id))).blob());
    await keepPicture(key, id, data);
    return data;
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

/** Gives the server its copy of `id`, when this browser has one. Throws when
 * it is worth another try. */
export async function sendPicture(key: string, id: string) {
  const data = await localPicture(key, id);
  if (!data) return;
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  try {
    await apiRaw(pictureUrl(key, id), { method: "PUT", body: bytes, headers: { "Content-Type": "image/webp" } });
  } catch (e) {
    // Its turn is gone from there meanwhile, or it won't take it: no use asking again.
    if (!(e instanceof ApiError) || e.status >= 500) throw e;
  }
}

const GONE = "An attached image is no longer here. Remove it, or add it again.";
/** A library image's thumbnail, when the library still shows it: the address
 * alone answers for a hidden one too. */
async function libraryThumb(id: string): Promise<Blob> {
  try {
    const { quarantined } = await api<{ quarantined?: boolean }>(`/api/v1/images/${encodeURIComponent(id)}`);
    if (!quarantined) return await (await apiRaw(imageUrl(id, "thumb"))).blob();
  } catch (e) {
    if (!(e instanceof ApiError) || (e.status !== 403 && e.status !== 404)) throw e;
  }
  throw new Error(GONE);
}
/** What a request shows the model for `a`: an image of the user's own as it
 * is. On a private turn a library one goes the same way, as nothing on the
 * server is to know which it was; on any other the server shows it, or says
 * why it can't. */
async function picturePixels(a: Attachment, key: string, isPrivate: boolean): Promise<string | undefined> {
  if ("library" in a) {
    if (!isPrivate) return undefined;
    return (await preparePicture(await libraryThumb(a.library))).data;
  }
  const data = await readPicture(key, a.picture, isPrivate);
  if (!data) throw new Error(GONE);
  return data;
}

/** `all` as a request carries them: each its pixels, or a library image's id. */
export const sentAttachments = (all: Attachment[] | undefined, key: string, isPrivate: boolean) =>
  Promise.all((all ?? []).map(async (a): Promise<Attachment> => {
    const picture = await picturePixels(a, key, isPrivate);
    return picture ? { picture } : a;
  }));

/** Whether a picture the user shows the model may go to the provider in use.
 * Pausing memory has no say in it. */
export const showsPictures = (sharing: { hosted: boolean; pixels_local: boolean; pixels_hosted: boolean }) =>
  sharing.hosted ? sharing.pixels_hosted : sharing.pixels_local;

/** Why the model can't be shown `all`, in words for the composer. */
export function attachmentBlock(all: Attachment[] | undefined, model: { vision: boolean } | null,
  sharing?: Parameters<typeof showsPictures>[0]): "vision" | "sharing" | null {
  if (!all?.length || !model) return null;
  if (!model.vision) return "vision";
  return sharing && !showsPictures(sharing) ? "sharing" : null;
}
