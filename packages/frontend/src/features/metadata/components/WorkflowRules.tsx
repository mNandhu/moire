import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Workflow } from "lucide-react";
import { Button, Picker } from "@/components/ui";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toasts";
import { useUnsavedChangesGuard } from "@/hooks/useUnsavedChangesGuard";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/api";
import { plural } from "@/lib/format";
import { smallThumb } from "@/lib/media";
import { useGenerators } from "@/features/generate/lib/generate";
import { fetchImage } from "@/features/images/lib/imageApi";
import { useRulesetSession } from "../hooks/useRulesetSession";
import type { GenMeta } from "../lib/gen";
import {
  FIELD_LABEL,
  RULES_SIGNATURES_KEY,
  guessMarks as guessMarksOf,
  previewRuleset,
  type PreviewResult,
  type RuleField,
  type SignatureRow,
} from "../lib/rules";
import { versionToMap, type WorkflowVersion } from "../lib/workflows";
import { GraphPanel } from "./GraphPanel";
import { RuleEditor } from "./RuleEditor";

/** What a version still needs, or that its rules are set. */
function VersionState({ row }: { row: SignatureRow }) {
  if (row.needs_mapping > 0) return <span className="text-amber-300">{row.needs_mapping.toLocaleString()} unmapped</span>;
  if (row.guessed) return <span className="text-amber-300/80">{row.guessed.toLocaleString()} guessed</span>;
  return row.has_ruleset ? <span className="text-brand-300">Rules set</span> : null;
}

const Sample = ({ src, className }: { src?: string; className: string }) =>
  src ? <img src={smallThumb(src)} alt="" loading="lazy" className={cn("shrink-0 rounded object-cover object-[50%_20%]", className)} />
    : <span className={cn("grid shrink-0 place-items-center rounded bg-raised text-faint", className)}><Workflow size={14} /></span>;

const saidOf = (v: WorkflowVersion) => [v.note, v.file, plural(v.row.count, "image")].filter(Boolean).join(" · ");

/**
 * A workflow's extraction rules: which of its versions (oldest first in
 * `versions`), and that one's editor. `sig` is the version asked for; without
 * one it starts on the version that needs rules most.
 */
export function WorkflowRules({ versions, sig, onSig }: { versions: WorkflowVersion[]; sig: string | null; onSig: (sig: string) => void }) {
  // Kept: saving rules changes which version needs them most.
  const [start] = useState(() => versionToMap(versions)?.row.workflow_sig);
  const find = (s: string | null | undefined) => versions.find((v) => v.row.workflow_sig === s);
  const at = find(sig) ?? find(start) ?? versions[versions.length - 1];
  if (!at) return null;
  const shown = (
    <span className="flex min-h-14 items-center gap-3 px-3 py-2 text-left">
      <Sample src={at.row.sample_thumb_url} className="h-10 w-8" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm text-neutral-100">{at.title}</span>
        <span className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted">{saidOf(at)} <VersionState row={at.row} /></span>
      </span>
      {versions.length > 1 && <span className="flex shrink-0 items-center gap-1 text-xs text-muted">{plural(versions.length, "version")}<ChevronDown size={14} /></span>}
    </span>
  );
  return (
    <section aria-label="Rules" className="space-y-4">
      {versions.length > 1 ? (
        <Picker value={at.row.workflow_sig} aria-label="Version" current={at.title} onChange={(s) => { if (s !== at.row.workflow_sig) onSig(s); }} fill
          className="max-w-2xl rounded-lg border border-line bg-surface hover:border-line-strong" trigger={() => shown}
          options={[...versions].reverse().map((v) => ({
            value: v.row.workflow_sig, label: v.title, detail: saidOf(v), keywords: [v.note, v.file, v.row.model].filter(Boolean).join(" "),
            icon: <Sample src={v.row.sample_thumb_url} className="h-9 w-7" />,
            hint: <VersionState row={v.row} />,
          }))} />
      ) : <div className="max-w-2xl rounded-lg border border-line bg-surface">{shown}</div>}
      {/* Its own for each version: leaving one with unsaved rules asks first. */}
      <VersionRules key={at.row.workflow_sig} row={at.row} />
    </section>
  );
}

function VersionRules({ row }: { row: SignatureRow }) {
  const { push } = useToast();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: generators } = useGenerators();
  const [activeField, setActiveField] = useState<RuleField>("prompt");
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const onSaved = useCallback(() => void qc.invalidateQueries({ queryKey: RULES_SIGNATURES_KEY }), [qc]);
  const session = useRulesetSession({ notify: push, onSaved, confirmDiscard: confirm });
  const { fields, graph, isDirty, loadFailed, loading, selectSig, removePath, save, remove } = session;
  useUnsavedChangesGuard(isDirty, confirm);

  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void selectSig(row);
  }, [row, selectSig]);

  // One way to pin, from a graph click, a match or a guess: says so in a toast.
  const pin = (field: RuleField, path: string) => {
    session.pinPath(field, path);
    push(`Pinned ${path} → ${FIELD_LABEL[field]}`, "info");
  };

  const runPreview = async () => {
    setPreviewBusy(true);
    try {
      setPreview(await previewRuleset(row.sample_image_id, fields));
    } catch (e) {
      push(`Preview failed: ${errorText(e)}`, "error");
    } finally {
      setPreviewBusy(false);
    }
  };

  // What the sample image's extraction currently says (the latest preview
  // when there is one), for fields that are only guessed.
  const [sampleGen, setSampleGen] = useState<GenMeta | null>(null);
  useEffect(() => {
    const ctl = new AbortController();
    fetchImage(row.sample_image_id, { signal: ctl.signal })
      .then((doc) => setSampleGen(doc.gen ?? null))
      .catch(() => {});
    return () => ctl.abort();
  }, [row.sample_image_id]);
  const currentGen = preview?.gen ?? sampleGen;
  const guessMarks = useMemo(() => guessMarksOf(currentGen, fields), [currentGen, fields]);

  // Scroll the matched leaf into view so its surrounding node (class_type,
  // sibling inputs) is readable; the user picks the right hit before pinning.
  const graphScrollRef = useRef<HTMLDivElement>(null);
  const revealPath = (path: string) => {
    const el = graphScrollRef.current?.querySelector<HTMLElement>(`[data-graph-path="${CSS.escape(path)}"]`);
    if (!el) return;
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    // Brief flash so the eye lands on the right row after the scroll.
    el.classList.add("ring-1", "ring-brand-400", "rounded");
    setTimeout(() => el.classList.remove("ring-1", "ring-brand-400", "rounded"), 1200);
  };

  return (
    <div className="space-y-4">
      {loadFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-amber-300">
          Couldn't load these rules
          <Button size="sm" onClick={() => void selectSig(row)}>Try again</Button>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <div className="min-w-0">
          <RuleEditor
            selected={row}
            fields={fields}
            generators={generators}
            preview={preview}
            currentGen={currentGen}
            activeField={activeField}
            onActiveField={setActiveField}
            busy={session.busy || previewBusy}
            loading={loading}
            loadFailed={loadFailed}
            isDirty={isDirty}
            hasRuleset={row.has_ruleset}
            onPreview={() => void runPreview()}
            onSave={() => void save()}
            onRemove={() => void remove()}
            onRemovePath={removePath}
            onPin={pin}
            onReveal={revealPath}
          />
        </div>
        <div className="min-w-0">
          <GraphPanel
            graph={graph}
            scrollRef={graphScrollRef}
            activeField={activeField}
            marks={guessMarks}
            onPin={(path) => pin(activeField, path)}
            onReveal={revealPath}
          />
        </div>
      </div>
    </div>
  );
}
