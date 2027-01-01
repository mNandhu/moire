import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Copy, Loader2, Plus, RotateCcw, Search, Sparkles, X } from "lucide-react";
import { errorText } from "@/lib/api";
import { aiJobLabel } from "@/features/ai/lib/ai";
import { describeTask } from "@/features/activity/lib/backgroundTasks";
import { applyTags, bulkManualTags } from "@/features/images/lib/imageMutations";
import type { FlowTag } from "@/features/tags/lib/tags";
import { useAiTagging } from "@/features/ai/hooks/useAiTagging";
import { useBackgroundTasks } from "@/features/activity/hooks/useBackgroundTasks";
import { useToast } from "@/components/ui/Toasts";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { ProgressBar } from "@/components/ui/ProgressBar";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { useTagAggregate } from "@/features/tags/lib/queries";
import { bareTagPool, canonicalName, formatTag, tagName } from "@/features/tags/lib/tags";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import { TagFindField, useTagFind } from "@/features/tags/components/TagFind";
import { ShowTagsTab } from "./DetailTabs";
import { TagFlow } from "./TagFlow";
import { TabActions, TAB_ACTION, TAGS_TAB_WORDS } from "./TabActions";
import { Tooltip } from "@/components/ui/Tooltip";

/** A quiet text action for a section header ("Add tags"). */
const HEADER_ACTION = "inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200";

export function TagsSection({
  id,
  onCopyAll,
  onChange,
  tags,
  finding,
}: {
  id: string;
  /** Asked for with the key (`asked` counts the presses). `take` gives what
   * was typed for it since, once and to the image it was asked on, else null;
   * `onOpen` makes room for it. */
  finding?: { asked: number; take: () => string | null; onOpen: () => void };
  onCopyAll: () => void;
  onChange: () => void;
  tags: FlowTag[];
}) {
  const { start, adopt, cancel, submitting, cancelling, jobId, job, canCancel } =
    useAiTagging(onChange, id);
  const hasTags = tags.length > 0;
  // The tagger has already run on it: no "Tag with AI" to offer.
  const aiTagged = tags.some((t) => t.kind === "ai" || t.kind === "character");
  const confirm = useConfirm();
  const retag = async () => {
    const ok = await confirm({
      title: "Re-tag this image with AI?",
      message:
        "All of its AI tags are removed and its rating is reset, then the tagger runs again. Your own tags and prompt tags stay.",
      confirmLabel: "Remove and re-tag",
      tone: "warning",
    });
    if (!ok) return;
    await start([id], { retag: true });
    // Show the cleared tags now; the job's end refreshes again.
    onChange();
  };
  const { data: tasks } = useBackgroundTasks();
  // A job tagging this image that the panel doesn't know (after a reload,
  // or from another tab); one started here it picks up by itself.
  const running = tasks?.find((t) => t.kind === "ai_job" && t.image_id === id)?.job_id;
  useEffect(() => {
    if (running) adopt(running);
  }, [running, adopt]);
  // The tagging model is shared: its download or load shows on every
  // image's panel, whichever image started it.
  const model = tasks?.find((t) => t.kind === "model_download" || t.kind === "model_load");
  const modelView = model ? describeTask(model) : null;
  const busy = submitting || Boolean(jobId);
  // This image's job, when it has one, names the line (its X cancels the
  // job); the model's progress shows on it while the job waits for it.
  const waitsForModel = !busy || job?.phase === "model";
  const jobLabel = submitting
    ? "Starting…"
    : aiJobLabel(job ?? (jobId ? { status: "queued" } : null));

  // Open for the image it was opened on: the next image starts closed.
  const [addingTo, setAddingTo] = useState<string | null>(null);
  const addOpen = addingTo === id;
  const { push } = useToast();
  const removeTag = async (name: string) => {
    try {
      await bulkManualTags([id], { remove: [name] });
      onChange();
    } catch (e) {
      push(`Couldn't remove ${formatTag(name)}: ${errorText(e)}`, "error");
    }
  };
  const list = useRef<HTMLDivElement>(null);
  const find = useTagFind(list);
  const showTab = useContext(ShowTagsTab);
  const asked = finding?.asked;
  const openFind = (text?: string) => {
    finding?.onOpen();
    find.open(text);
  };
  // Before the next key can land. Also with no tags: what is typed next must
  // not reach the viewer's own shortcuts.
  useLayoutEffect(() => {
    const text = finding?.take() ?? null;
    if (text === null) return;
    showTab();
    openFind(text);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked]);
  // Your own tags are already here: no use suggesting them again.
  const mine = useMemo(
    () => new Set(tags.filter((t) => t.kind === "manual" || !!t.also?.includes("manual")).map((t) => tagName(t.raw))),
    [tags],
  );

  return (
    <section className="px-4 py-4 space-y-3">
      <TabActions>
        {/* In the tab bar, which stays put: reachable however long the list. */}
        {!addOpen && (
          <button type="button" onClick={() => setAddingTo(id)} aria-label="Add tags" className={`${HEADER_ACTION} h-8 px-1.5`}>
            <Plus size={14} /> <span className={TAGS_TAB_WORDS}>Add tags</span>
          </button>
        )}
        {/* While it runs, the status line below says so. */}
        {!busy && aiTagged && (
          <Tooltip content="Re-tag with AI" bubble>
            <button type="button" onClick={() => void retag()} className={TAB_ACTION} aria-label="Re-tag with AI">
              <RotateCcw size={15} />
            </button>
          </Tooltip>
        )}
        {hasTags && (
          <Tooltip content="Find a tag (/)" bubble>
            <button type="button" onClick={() => openFind()} className={`${TAB_ACTION} group-data-[tabs=3]/bar:[@container_(max-width:20.75rem)]:hidden`} aria-label="Find a tag">
              <Search size={15} />
            </button>
          </Tooltip>
        )}
        {hasTags && (
          <button
            type="button"
            onClick={onCopyAll}
            className={TAB_ACTION}
            aria-label="Copy all tags"
          >
            <Copy size={15} />
          </button>
        )}
      </TabActions>
      {/* Untagged, tagging is the thing to do here: worth its words, where
          its status line then shows. */}
      {!busy && !aiTagged && (
        <Button size="sm" onClick={() => void start([id])}>
          <Sparkles size={13} /> Tag with AI
        </Button>
      )}
      {(busy || modelView) && (
        <AiTagStatus
          label={(busy ? jobLabel : modelView?.title) ?? "Tagging…"}
          pct={waitsForModel ? (modelView?.pct ?? null) : null}
          onCancel={canCancel ? () => void cancel() : undefined}
          cancelling={cancelling || job?.status === "cancelling"}
        />
      )}
      {addOpen && (
        <AddTagsField id={id} taken={mine} onAdded={onChange} onClose={() => setAddingTo(null)} />
      )}
      {!hasTags && <div className="text-xs text-faint">No tags yet.</div>}
      {/* Under the tab bar while the list scrolls. */}
      {find.typed !== null && (
        <div className="sticky top-10 z-[9] -mx-4 bg-surface px-4 py-2"><TagFindField find={find} /></div>
      )}
      <div ref={list}>
        <TagFlow key={id} tags={tags} onRemove={removeTag} removable={addOpen} find={find.typed ?? ""} />
      </div>
    </section>
  );
}

/** One line for this image's AI tagging: the shared model's download or
 * load, else the job's own state. */
function AiTagStatus({
  label,
  pct,
  onCancel,
  cancelling,
}: {
  label: string;
  pct: number | null;
  onCancel?: () => void;
  cancelling: boolean;
}) {
  return (
    <div role="status" className="rounded-lg bg-raised/50 px-3 py-2 space-y-2">
      <div className="flex items-center gap-2 text-xs">
        <Loader2 size={12} className="shrink-0 animate-spin text-brand-300" />
        <Link
          to="/ai-tagging"
          className="min-w-0 flex-1 truncate text-neutral-200 hover:text-white"
        >
          {label}
        </Link>
        {pct != null && <span className="tabular-nums text-faint">{pct}%</span>}
        {onCancel && (
          <button
            type="button"
            onClick={onCancel}
            disabled={cancelling}
            className="-mr-1 rounded p-0.5 text-muted hover:bg-line hover:text-neutral-100 disabled:opacity-50"
            aria-label="Cancel AI tagging"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {pct != null && <ProgressBar value={pct} className="h-1" aria-label={label} />}
    </div>
  );
}

/** Adds manual tags, comma separated, with the library's tags suggested for
 * the one being typed: Tab or Enter takes the highlighted one; with the list
 * shut (Escape), Enter adds what was typed. */
function AddTagsField({
  id,
  taken,
  onAdded,
  onClose,
}: {
  id: string;
  taken: ReadonlySet<string>;
  onAdded: () => void;
  onClose: () => void;
}) {
  const { push } = useToast();
  const [val, setVal] = useState("");
  const [adding, setAdding] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const tags = val
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  // Suggestions are for the tag being typed: the text after the last comma.
  const cut = val.lastIndexOf(",") + 1;
  const current = val.slice(cut).trim();
  const { data: tagAgg } = useTagAggregate({ includePrompt: true });
  const typed = useMemo(() => new Set(tags.map(canonicalName)), [tags]);
  const pool = useMemo(
    () => bareTagPool(tagAgg ?? []).filter((t) => !taken.has(t._id) && !typed.has(t._id)),
    [tagAgg, taken, typed],
  );
  const matches = useTagMatches(current, pool);
  // Escape hides the list for the text it was pressed on, keeping the text:
  // Enter then adds exactly what was typed.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const listOpen = !!current && matches.length > 0 && dismissed !== current;
  const take = (tag: string) => {
    setVal(`${val.slice(0, cut)}${cut ? " " : ""}${formatTag(tag)}, `);
    field.current?.focus();
  };
  const nav = useSuggestNav({
    matches,
    open: listOpen,
    onPick: (m) => take(m._id),
    onClose: () => setDismissed(current),
    // Open, the list owns Enter: it takes the highlighted match.
    enter: "highlight",
    tab: true,
    resetKey: current,
  });
  const add = async () => {
    if (adding || !tags.length) return;
    setAdding(true);
    try {
      await applyTags(id, tags);
      setVal("");
      onAdded();
      // Back to the field for more (the + button took the focus).
      field.current?.focus();
    } catch (e) {
      push(`Couldn't add tags: ${errorText(e)}`, "error");
    } finally {
      setAdding(false);
    }
  };
  return (
    <form
      className="relative"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <Input
        ref={field}
        autoFocus
        value={val}
        onChange={(e) => setVal(e.target.value)}
        onKeyDown={(e) => {
          if (nav.onKeyDown(e)) return;
          if (e.key === "Escape") {
            setVal("");
            onClose();
          }
        }}
        onBlur={() => {
          if (!val.trim() && !adding) onClose();
        }}
        placeholder="Tags, comma separated"
        aria-label="Add tags"
        className="h-8 text-xs pr-9"
        {...nav.ariaProps}
      />
      <button
        type="submit"
        disabled={adding || !tags.length}
        className="absolute right-1 top-4 -translate-y-1/2 rounded-md p-1.5 text-muted hover:bg-raised hover:text-neutral-100 disabled:opacity-40 disabled:pointer-events-none"
        aria-label="Add tags"
      >
        {adding ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />}
      </button>
      {listOpen && (
        <div className="absolute left-0 right-0 top-full z-30 mt-1">
          <TagSuggestList
            matches={matches}
            active={nav.active}
            onActive={nav.setActive}
            onPick={(m) => take(m._id)}
          />
        </div>
      )}
    </form>
  );
}
