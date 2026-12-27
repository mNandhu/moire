import { useContext, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { ArrowUp, ChevronDown, ChevronUp, Columns3, FilePenLine, ImagePlus, Sparkles, Square, X } from "lucide-react";
import { cn } from "@/lib/cn";
import { GENERATE } from "@/lib/shortcuts";
import { useLocalPref } from "@/hooks/useLocalPref";
import { Button } from "@/components/ui/Button";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatTag } from "@/features/tags/lib/tags";
import { useThumbUrl } from "@/features/images/lib/queries";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import { closedBy, editProposals, editRequest, openSuggestion } from "@/features/generate/lib/openSuggestion";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { applyProposal, fitting } from "@/features/generate/components/conversationLocks";
import { selectedChanges } from "@/features/generate/components/conversationState";
import { layersText, type Change } from "../lib/promptChanges";
import { editable, landed, modeOf, refinement, takeWritten, writtenOptions, type AskKind, type Open } from "../lib/describe";
import { modelState, sendBlock } from "../lib/llmState";
import { showsPictures } from "@/features/generate/lib/pictures";
import { useMemory } from "../lib/memoryApi";
import { useEditPrompt, useLlmStatus, useWritePrompt } from "../lib/llmApi";
import { AssistantContext, FOLDED_KEY, ProposalsContext } from "./AssistantProvider";
import { DescribeSuggestion, foldedText, FoldedState, Working } from "./DescribeSuggestion";
import { ModelSwitch } from "./ModelSwitch";

/** The image the assistant works from: the remixed one, or the one attached
 * (taken off with a click). */
function Attached({ image, remove }: { image: string; remove?: () => void }) {
  const thumb = useThumbUrl(image);
  const label = remove ? "Attached image" : "Remixed image";
  const face = thumb ? <img src={thumb} alt={label} className="size-8 rounded-md object-cover ring-1 ring-brand-500/60 max-md:size-9" />
    : <span className="block size-8 rounded-md bg-raised max-md:size-9" />;
  if (!remove) return <Tooltip bubble className="shrink-0" content="Remixing this image">{face}</Tooltip>;
  return (
    <Tooltip bubble className="shrink-0" content="Remove attached image">
      <button type="button" className="group relative rounded-md" aria-label="Remove attached image" onClick={remove}>
        {face}
        <X size={14} className="absolute -right-1.5 -top-1.5 rounded-full border border-line-strong bg-surface p-0.5 text-muted group-hover:text-neutral-100" />
      </button>
    </Tooltip>
  );
}

/** The model on a line of its own where the card is too narrow for one row. */
const OWN_LINE = "[@container_(max-width:29.9rem)]:order-last [@container_(max-width:29.9rem)]:basis-full [@container_(max-width:29.9rem)]:justify-start [@container_(max-width:29.9rem)]:px-1.5";

const MODES = [
  ["write", Sparkles, "Write", "Write new"],
  ["edit", FilePenLine, "Edit", "Edit prompt"],
] as const;

/** A mode's button: at the card's narrowest only its icon, which then says
 * what it is on hover. */
function ModeButton({ mode: [, Icon, word, label], active, waits, why, busy, onClick }: {
  mode: typeof MODES[number]; active: boolean;
  /** A suggestion waits in it. */
  waits: boolean;
  /** Why it is off. */
  why?: string;
  busy: boolean; onClick: () => void;
}) {
  const text = useRef<HTMLSpanElement>(null);
  const [bare, setBare] = useState(false);
  useEffect(() => {
    const group = text.current?.closest('[role="group"]');
    if (!group || typeof ResizeObserver === "undefined") return;
    const seen = new ResizeObserver(() => setBare(!text.current?.getClientRects().length));
    seen.observe(group);
    return () => seen.disconnect();
  }, []);
  return (
    <Tooltip bubble content={why ?? (bare ? label : undefined)}>
      <Button size="sm" variant="ghost" className="relative h-7 gap-1.5 px-2.5 max-md:h-8 [@container_(max-width:15rem)]:px-2" aria-label={label} active={active} aria-pressed={active}
        disabled={!!why || busy} onClick={onClick}>
        <Icon size={14} />
        <span ref={text} className="[@container_(max-width:17.9rem)]:hidden">{word}</span>
        {waits && <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-brand-400" />}
      </Button>
    </Tooltip>
  );
}

/**
 * Generate's prompt assistant, over the Prompt: a line that writes a prompt
 * from a plain description or edits the one there, and the suggestion that
 * comes back, whose parts can each be left out. A message sent while one
 * waits refines it. While remixing, Write new takes the remixed image as a
 * reference for a new idea and Edit prompt refines it (both see it, with a
 * vision model). What is typed and what waits stay with their draft
 * (AssistantProvider), folded or not.
 */
export function DescribeBox({
  form,
  layers,
  onApply,
  setForm,
}: {
  form: GenerateForm;
  layers: BoardLayer[];
  onApply: (next: string, changes: Change[]) => void;
  setForm: React.Dispatch<React.SetStateAction<GenerateForm>>;
}) {
  const statusQuery = useLlmStatus();
  const status = statusQuery.data;
  const sharing = useMemory().data?.settings;
  const applied = useContext(AppliedEditContext);
  const assistant = useContext(AssistantContext);
  const store = useContext(ProposalsContext);
  const editPrompt = useEditPrompt();
  const writePrompt = useWritePrompt();
  const [folded, setFolded] = useLocalPref(FOLDED_KEY, false);
  const [variants, setVariants] = useState(1);
  const input = useRef<HTMLTextAreaElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  // Folding and unfolding by hand moves the focus to what took its place.
  const moved = useRef(false);
  useEffect(() => {
    if (moved.current) (folded ? bar.current : input.current)?.focus();
    moved.current = false;
  }, [folded]);
  const state = modelState(statusQuery);
  if (!store || state.kind === "unset" || (state.kind === "checking" && !status)) return null;

  const { desk, patch } = store;
  const { text, asking, error, note } = desk;
  const remix = form.remix?.image;
  const canEdit = editable(form);
  const kind = modeOf(desk, form);
  const open = desk.open[kind];
  const other: AskKind = kind === "edit" ? "write" : "edit";
  const pick = (mode: AskKind) => patch({ mode, modeFor: remix, error: undefined, note: undefined });
  const sees = !!status?.configured && status.ok && status.vision && (!sharing || showsPictures(sharing));
  // A remix is its own reference (a model that can't be shown it reads its prompt).
  const ref = remix ? (sees ? remix : undefined) : assistant?.reference;
  const blocked = sendBlock(state);

  const fold = (next: boolean) => {
    moved.current = true;
    setFolded(next);
  };
  const setOpen = (next?: Open) => patch({ open: { ...desk.open, [kind]: next } });

  const send = (n: number) => {
    const asked = text.trim();
    if (!asked || asking || blocked) return;
    const round = open && refinement(kind, open, form);
    const common = {
      text: asked, variants: n, reference_id: ref, checkpoint: form.checkpoint, workflow: form.workflow,
      ...(round ? { conversation: round.conversation } : {}),
    };
    const next = { base: form, asked, turns: round?.turns ?? [] };
    if (kind === "edit") {
      const waiting = open && openSuggestion(open, form);
      store.ask(kind, async (wait) => {
        const got = await editPrompt.mutateAsync({
          ...common, ...wait, ...editRequest(form, layers, waiting),
        });
        return (now) => landed(now, kind, { ...next, options: editProposals(got.variants, form, waiting) }, !!closedBy(got.variants));
      });
      return;
    }
    // A new idea: the remix's own prompt stays out, unless it's all the model can read.
    const from = form.prompt.trim() && (remix ? !ref : assistant?.reference) ? form.prompt : undefined;
    store.ask(kind, async (wait) => {
      const got = await writePrompt.mutateAsync({
        ...common, ...wait, current: round ? round.words || undefined : from,
        ...(round ? { open_suggestion: true } : {}),
        characters: [...new Set([...form.characters, ...(round?.characters ?? [])])].slice(0, MAX_CHARACTERS),
        layers: layersText(layers.filter((l) => l.tags)),
      });
      return (now) => landed(now, kind, { ...next, ...writtenOptions(got.variants, round?.characters) });
    });
  };

  const apply = (append?: boolean) => {
    if (!open) return;
    const proposal = open.options[open.option];
    if (kind === "write") {
      setForm((f) => {
        const fits = fitting(proposal, open.skipped, open.base, f, [], true);
        return takeWritten(f, selectedChanges(fits.proposal, fits.skipped, []), append ? "append" : "replace");
      });
      patch({ open: { ...desk.open, write: undefined }, mode: "edit", modeFor: remix, note: undefined });
      return;
    }
    // On the draft as it is at that moment (flushSync: the updater has run).
    let next = form.prompt;
    let took: ReturnType<typeof selectedChanges> = [];
    flushSync(() => setForm((f) => {
      const fits = fitting(proposal, open.skipped, open.base, f);
      took = selectedChanges(fits.proposal, fits.skipped, []);
      const done = applyProposal(f, took, []);
      next = done.prompt;
      return done;
    }));
    setOpen(undefined);
    onApply(next, took.filter((c) => c.field !== "Negative"));
  };

  const removed = applied && applied.removed.length > 0 && !open && (
    <div key={applied.key} role="status" className="edit-removed flex flex-wrap items-center gap-1.5 text-xs text-red-300">
      Removed
      {applied.removed.map((tag) => (
        <del key={tag} className="rounded border border-red-400/50 bg-red-400/10 px-1.5 py-0.5">{formatTag(tag)}</del>
      ))}
    </div>
  );

  if (folded) {
    // A suggestion waiting in the other mode shows too, and opens on it.
    const away = !open && !asking && desk.open[other] && (other === "write" || canEdit) ? desk.open[other] : undefined;
    const state = { open: open ?? away, form, kind: away ? other : kind, asking: !!asking, error: !!error, note: !!note };
    const holds = [text.trim(), foldedText(state)].filter(Boolean).join(", ");
    return (
      <button ref={bar} type="button" aria-label={`Show the prompt assistant${holds && `: ${holds}`}`} aria-expanded={false} onClick={() => { if (away) pick(other); fold(false); }}
        className="mb-2 flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-surface px-3 text-left text-sm text-muted transition-colors hover:border-line-strong hover:text-neutral-100 max-md:h-10">
        <Sparkles size={14} className="shrink-0 text-brand-300" />
        <span className="min-w-0 flex-1 truncate">{text.trim() || "Assistant"}</span>
        <FoldedState {...state} />
        <ChevronDown size={15} className="shrink-0" />
      </button>
    );
  }
  return (
    <div className="mb-2 space-y-2">
      <div className="rounded-xl border border-line-strong bg-raised/40 shadow-panel transition-colors [container-type:inline-size] focus-within:border-brand-500/70">
        {(open || asking) && (
          <div className="space-y-2.5 border-b border-line px-3 py-2.5">
            {open && <DescribeSuggestion kind={kind} open={open} form={form} busy={!!asking}
              change={(p) => setOpen({ ...open, ...p })} dismiss={() => setOpen(undefined)} apply={apply} />}
            {asking && <Working calls={asking.calls} refining={!!open} />}
          </div>
        )}
        <div className="flex items-start gap-1 pl-3 pr-2 pt-2">
          <AutoTextarea
            ref={input}
            value={text}
            maxLength={1000}
            maxRows={4}
            onChange={(e) => patch({ text: e.target.value, error: undefined, note: undefined })}
            onKeyDown={(e) => {
              // Ctrl/Cmd+Enter is Generate's Queue: left to the page.
              if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
              const three = e.shiftKey && GENERATE.describeThree.keys.includes(e.key);
              if (!three && (e.shiftKey || !GENERATE.describe.keys.includes(e.key))) return;
              e.preventDefault();
              send(three ? 3 : variants);
            }}
            placeholder={open ? "Refine the suggestion…" : kind === "edit" ? "What should change?" : remix ? "Same style, a quiet library at night" : "Rainy rooftop at night, looking back"}
            aria-label={open ? "Refine the suggestion" : kind === "edit" ? "Describe changes to the current prompt" : "Describe the image"}
            className="block min-h-8 min-w-0 flex-1 bg-transparent py-1.5 text-sm text-neutral-100 placeholder:text-faint focus-visible:shadow-none"
          />
          <Tooltip bubble content="Hide the assistant">
            <Button size="iconSm" variant="ghost" className="max-md:size-9" aria-label="Hide the prompt assistant" aria-expanded onClick={() => fold(true)}>
              <ChevronUp size={15} />
            </Button>
          </Tooltip>
        </div>
        {error && <p role="alert" className="px-3 pt-1 text-xs text-red-300">{error}</p>}
        {note && <p role="status" className="px-3 pt-1 text-xs text-muted">{note}</p>}
        <div className="flex flex-wrap items-center gap-1 p-2 pt-1.5">
          <div role="group" aria-label="Prompt assistant" className="flex shrink-0 rounded-lg bg-canvas/70 p-0.5">
            {MODES.map((mode) => (
              <ModeButton key={mode[0]} mode={mode} active={kind === mode[0]} waits={kind !== mode[0] && !!desk.open[mode[0]]}
                why={mode[0] === "edit" && !canEdit ? "The prompt is empty" : undefined} busy={!!asking} onClick={() => pick(mode[0])} />
            ))}
          </div>
          {remix ? <Attached image={remix} />
            : assistant?.reference ? <Attached image={assistant.reference} remove={() => assistant.attach(null)} />
            : assistant?.latest && (
              <Tooltip bubble content="Attach the latest output">
                <Button size="iconSm" variant="ghost" className="max-md:size-9" aria-label="Attach latest output" onClick={() => assistant.attach(assistant.latest)}>
                  <ImagePlus size={15} />
                </Button>
              </Tooltip>
            )}
          <Picker aria-label="Drafts" current={String(variants)} value={String(variants)} onChange={(v) => setVariants(Number(v))}
            options={[1, 2, 3].map((n) => ({ value: String(n), label: `${n} draft${n > 1 ? "s" : ""}` }))}
            trigger={() => (
              <span className={cn("flex h-8 items-center gap-1 rounded-lg px-1.5 text-xs hover:bg-raised hover:text-neutral-100 max-md:h-9", variants > 1 ? "text-brand-200" : "text-muted")}>
                <Columns3 size={14} />{variants}
                <span className="[@container_(max-width:23.9rem)]:hidden">draft{variants > 1 && "s"}</span>
              </span>
            )} />
          <ModelSwitch className={cn("flex-1 basis-0 justify-end max-md:[&_button]:min-h-8", OWN_LINE)} disabled={!!asking} checking={state.kind === "checking"} />
          {asking ? (
            <Tooltip bubble content="Stop" className="ml-auto shrink-0">
              <Button aria-label="Stop" size="iconSm" variant="primary" className="max-md:size-9" onClick={store.stop}>
                <Square size={12} fill="currentColor" />
              </Button>
            </Tooltip>
          ) : (
            <Tooltip bubble content={blocked ?? "Send"} className="ml-auto shrink-0">
              <Button aria-label="Send" size="iconSm" variant="primary" className="max-md:size-9" disabled={!!blocked || !text.trim()} onClick={() => send(variants)}>
                <ArrowUp size={16} />
              </Button>
            </Tooltip>
          )}
        </div>
        {(state.kind === "unreachable" || state.kind === "unknown") && (
          <p role="alert" className="flex items-center gap-2 px-3 pb-2 text-xs text-red-300">
            <span className="min-w-0 flex-1 break-words">{state.kind === "unreachable" ? state.error : "Couldn't check the model."}</span>
            <Button variant="ghost" size="sm" pending={statusQuery.isFetching} onClick={() => void statusQuery.refetch()}>Retry</Button>
          </p>
        )}
      </div>
      {removed}
    </div>
  );
}
