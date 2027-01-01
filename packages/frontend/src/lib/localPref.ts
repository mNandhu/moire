/**
 * View preferences kept on this device (localStorage), every access guarded:
 * with storage blocked (a private window, site data off) a read is "nothing
 * stored" and a write is held in memory for this session instead of throwing.
 * Writes notify subscribers, and another tab's write arrives as a `storage`
 * event, so a hook on the key (hooks/useLocalPref.ts) follows both.
 *
 * The keys in use, saved by users already and so never renamed even where the
 * naming differs (older ones are `area:name`, newer `moire.area.name`):
 *   sidebar:collapsed            App: sidebar rail collapsed ("1"/"0")
 *   gallery:density              useDensity: zoom step, stored once zoomed
 *   gallery_group_pref           useFilters: grouped gallery ("1"/"0")
 *   tags:marks                   useTagMarks: JSON {outlines, tints}
 *   moire.tags.view              TagsPage: "grid" | "list"
 *   imageView:tab                ImageView: "generation" | "tags" | "feedback"
 *   imageView:filmstrip          ImageView: filmstrip shown ("1"/"0")
 *   imageView:promptOpen         GenPanel: Prompt section open ("1"/"0")
 *   imageView:negativeOpen       GenPanel: Negative prompt section open ("1"/"0")
 *   moire.imageView.batches      useBatchPlacement: the batch's own row or in the feed ("row"/"feed")
 *   moire.imageView.score        useScoreOnImage: a score on the image ("always"/"brief")
 *   moire.compare.pin            usePinned: the image kept on screen (JSON {id, width, height, remix})
 *   moire.compare.pinPlace       FloatingPin: where it was let go (JSON {left, up, x, y}, px from the nearest edges)
 *   moire.compare.pinDocked      usePinDocked: in Generate's output column, not floating ("1"/"0")
 *   moire.compare.pinWidth       FloatingPin: its width, in px
 *   moire.compare.mode           ComparePage: "side" | "slide" | "flip"
 *   moire.compare.panel          ComparePage: the differences shown ("1"/"0")
 *   viewer:outfits-open          WornOutfits: panel open ("1"/"0")
 *   moire.generate.modes         generateModes: how Manual and Image to image were each last set up (JSON)
 *   moire.generate.boardFolded   PromptBoard: board folded ("1"/"0")
 *   moire.generate.aroundFolded  Generate: the column before the prompt folded to a strip ("1"/"0")
 *   moire.generate.aroundWidth   Generate: that column's dragged width, in px (0: its own)
 *   moire.generate.outputWidth   Generate: the output column's, the same
 *   moire.generate.assistantFolded  DescribeBox: prompt assistant folded ("1"/"0")
 *   moire.generate.defaultCount  Settings: Images a new Generate draft starts with
 *   moire.generate.calibration   Generate: the calibration last started outside a conversation (its id)
 *   moire.generate.calibrationHidden  Generate: a calibration's values hidden while one is picked (what shuffles them; empty, shown)
 *   moire.generate.draftDefaults  useFollowDefaults: the checkpoint defaults the draft last followed (JSON)
 *   moire.generate.lastSeed      Generate: the last batch queued and its seed, for Fixed
 *   moire.generate.remixInto     Remix: where it opens ("manual"/"conversation")
 *   moire.generate.takeParts     Use image: the parts last taken (JSON array; none stored, all of them)
 *   moire.generate.threadsFolded Conversation: the list beside it folded away ("1"/"0")
 *   generate:output-cleared-at   OutputFeed: newest batch's created_at when cleared, and the queued ones kept (JSON)
 *   libraries:collapsedFolders   LibrariesPage: JSON array of folder keys
 *   moire.gallery.searchFolded   TagSearchInput: JSON array of folded gallery search sections
 *   onboarding:shortcut-hint     one-shot flag set by first-run setup
 *   onboarding:set-up            RootRoutes: the server said setup is over ("1")
 *   ambient:palette              lib/ambient: last wash palette, JSON array
 *   update:dismissed             UpdateNotice: the release "Later" hid
 *   moire.character.loras.<at>   LoraFold: "1" with a character's LoRAs open, on their page and in the editor
 *   moire.models.names          useModelNames: the user's names for models as last read (JSON)
 *   moire.models.folded          PanelSection: JSON array of folded parts of a model page's panel
 *   moire.notify.toasts          useActivityNotifications: a toast when work finishes ("1"/"0")
 *   moire.notify.system          useActivityNotifications: system notifications while hidden ("1"/"0")
 *   moire.generate.trialDeletes.v1  threadsApi: JSON array of deleted conversations the server hasn't heard of
 *   moire.generate.conversationNames.v1  threadsApi: JSON map of names given to conversations only listed so far
 *   moire.generate.outcomeDeletes.v2  trialsApi: JSON array of judgments cleared here and not yet on the server
 *   moire.llm.hostedOk           LlmSection: JSON array of hosted LLM providers whose warning was accepted
 */

const memory = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();
let watching = false;

function notify(key: string) {
  listeners.get(key)?.forEach((l) => l());
}

export function readLocalPref(key: string): string | null {
  try {
    const v = localStorage.getItem(key);
    if (v !== null || !memory.has(key)) return v;
  } catch {
    // Storage off: fall through to what this session wrote.
  }
  return memory.get(key) ?? null;
}

/** Stores `value`; null removes the key. Never throws. */
export function writeLocalPref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
    memory.delete(key);
  } catch {
    if (value === null) memory.delete(key);
    else memory.set(key, value);
  }
  notify(key);
}

/** A list or map of things kept as JSON under `key`: empty when nothing is
 * stored or it can't be read, and the key gone once it is empty again.
 * `keep` takes what was parsed and gives back what of it is well formed. */
export function storedJson<T extends object>(key: string, keep: (got: unknown) => T) {
  return {
    read: (): T => {
      try { return keep(JSON.parse(readLocalPref(key) ?? "null")); } catch { return keep(null); }
    },
    write: (value: T) => writeLocalPref(key, Object.keys(value).length ? JSON.stringify(value) : null),
  };
}

/** Calls `listener` when `key` changes here or in another tab. */
export function subscribeLocalPref(key: string, listener: () => void): () => void {
  if (!watching && typeof window !== "undefined") {
    watching = true;
    window.addEventListener("storage", (e) => {
      // A null key is storage.clear().
      if (e.key === null) listeners.forEach((_, k) => notify(k));
      else notify(e.key);
    });
  }
  let set = listeners.get(key);
  if (!set) listeners.set(key, (set = new Set()));
  set.add(listener);
  return () => {
    set.delete(listener);
  };
}
