import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import { AssistantContext } from "./AssistantProvider";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import { useContext, useState } from "react";
import { flushSync } from "react-dom";
import { Check, ImagePlus, ChevronDown, Columns3, FilePenLine, GitCompareArrows, Loader2, Sparkles, UserRound, X } from "lucide-react";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { Button } from "@/components/ui/Button";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatTag, formatWeight } from "@/features/tags/lib/tags";
import { useThumbUrl } from "@/features/images/lib/queries";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { setCharacters } from "@/features/generate/lib/composerEdits";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { applyChanges, editContext, type Change } from "../lib/promptChanges";
import { useEditPrompt, termsText, useLlmStatus, useWritePrompt, type Term, type Written } from "../lib/llmApi";

const STATUS_CLS: Record<Term["status"], string> = {
  known: "text-neutral-100",
  library: "text-amber-200",
  fixed: "text-sky-200",
  unknown: "text-red-300 line-through decoration-red-400/60",
};

const STATUS_TIP: Record<Exclude<Term["status"], "known">, string> = {
  library: "Only your prompts use this; the model may not know it",
  fixed: "Read as a real tag",
  unknown: "Not a tag the model knows; left out",
};

function TermChip({ t }: { t: Term }) {
  const body = (
    <span className={STATUS_CLS[t.status]}>
      {formatTag(t.tag)}
      {t.weight !== undefined && t.weight !== 1 && <span className="text-faint">:{formatWeight(t.weight)}</span>}
    </span>
  );
  if (t.status === "known") return body;
  return (
    <Tooltip
      bubble
      side="up"
      className="inline"
      content={
        <div className="text-xs">
          {t.from && <div className="font-medium">{formatTag(t.from)}</div>}
          {STATUS_TIP[t.status]}
        </div>
      }
    >
      {body}
    </Tooltip>
  );
}

/** A character name without its series: `nahida_(genshin_impact)` reads Nahida. */
const shortName = (tag: string) => formatTag(tag.replace(/_\([^()]*\)$/, ""));

function Proposal({ w, onUse }: { w: Written; onUse: (mode: "replace" | "append", characters: string[]) => void }) {
  // The model's character picks are suggestions: each one can be left out.
  const [skip, setSkip] = useState<string[]>([]);
  const chosen = w.characters.filter((c) => !skip.includes(c));
  return (
    <div className="space-y-2 rounded-lg border border-line bg-raised/30 px-3 py-2">
      <div className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-sm font-medium text-neutral-100">{w.title}</span>
        <Button size="sm" variant="ghost" onClick={() => onUse("append", chosen)}>
          Add
        </Button>
        <Button size="sm" onClick={() => onUse("replace", chosen)}>
          Use prompt
        </Button>
      </div>
      {w.characters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          {w.characters.map((c) => {
            const on = !skip.includes(c);
            return (
              <button
                key={c}
                type="button"
                aria-pressed={on}
                onClick={() => setSkip((s) => (on ? [...s, c] : s.filter((x) => x !== c)))}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-colors",
                  on ? "border-brand-500/70 bg-brand-600/15 text-brand-100" : "border-line text-faint line-through",
                )}
              >
                {on ? <Check size={11} /> : <UserRound size={11} />}
                {shortName(c)}
              </button>
            );
          })}
        </div>
      )}
      <div className="text-sm leading-relaxed">
        {w.terms.map((t, i) => (
          <span key={t.tag + i}>
            <TermChip t={t} />
            {i < w.terms.length - 1 && <span className="text-line-strong">, </span>}
          </span>
        ))}
      </div>
    </div>
  );
}

function RemixThumb({ image }: { image: string }) {
  const thumb = useThumbUrl(image);
  return (
    <Tooltip bubble content={<div className="text-xs">Remixing this image</div>}>
      {thumb ? (
        <img src={thumb} alt="Remixed image" className="h-8 w-6 shrink-0 rounded object-cover ring-1 ring-brand-500/60" />
      ) : (
        <span className="h-8 w-6 shrink-0 rounded bg-raised" />
      )}
    </Tooltip>
  );
}

/**
 * Generate's Prompt from a plain description: the LLM writes tags in the
 * user's style, each checked against tags the model knows, and may look up
 * and pick characters for the Character layer. While remixing, Write new
 * takes the remixed image as a reference for a new idea and Edit prompt
 * refines it (both see it, with a vision model).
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
  const { data: status } = useLlmStatus();
  const applied = useContext(AppliedEditContext);
  const assistant = useContext(AssistantContext);
  const reference = assistant?.reference;
  const thumb = useThumbUrl(reference);
  const patch = useEditPrompt();
  const write = useWritePrompt();
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState<number | null>(null);
  // Unpicked, a remix opens on Edit: refining the image is the usual ask.
  const [edit, setEdit] = useState<boolean | null>(null);
  if (!status || !status.configured || !status.ok) return null;
  const remix = form.remix?.image;
  const prompt = form.prompt;
  const canEdit = !!prompt.trim() || form.characters.length > 0;
  const editing = (edit ?? !!remix) && canEdit;
  // A remix is its own reference (a model that can't see it reads its prompt).
  const ref = remix ? (status.vision ? remix : undefined) : reference;
  const request = editing ? patch : write;
  const context = editing ? editContext(prompt, layers) : null;
  const negativeTags = editing ? promptTerms([form.negativePreset?.text, form.negative].filter(Boolean).join(", "))
    .filter((term) => term.kind === "tag").map((term) => term.name) : [];
  const stale = JSON.stringify(negativeTags) !== JSON.stringify(patch.variables?.negative_tags) || patch.variables?.reference_id !== ref || patch.variables?.current !== prompt || patch.variables?.layers !== context?.layers ||
    JSON.stringify(patch.variables?.characters) !== JSON.stringify(form.characters) ||
    patch.variables?.checkpoint !== form.checkpoint || patch.variables?.workflow !== form.workflow;
  const target = { checkpoint: form.checkpoint, workflow: form.workflow };
  const submit = (variants: number) => {
    if (!text.trim() || request.isPending) return;
    if (context) {
      setExpanded(null);
      patch.mutate({ ...context, ...target, negative_tags: negativeTags, reference_id: ref, characters: form.characters, text: text.trim(), variants });
      return;
    }
    write.mutate({
      ...target,
      text: text.trim(),
      // A new idea: the remix's own prompt stays out, unless it's all the model can read.
      current: prompt.trim() && (remix ? !ref : reference) ? prompt : undefined,
      reference_id: ref,
      variants,
      characters: form.characters,
    });
  };
  const use = (w: Written, mode: "replace" | "append", characters: string[]) => {
    const words = termsText(w.terms);
    setForm((f) => {
      const next = mode === "replace" || !f.prompt.trim() ? words : `${f.prompt.trim().replace(/,\s*$/, "")}, ${words}`;
      const cast = [...f.characters, ...characters.filter((c) => !f.characters.includes(c))].slice(0, MAX_CHARACTERS);
      return setCharacters({ ...f, prompt: next }, cast);
    });
    if (canEdit || words.trim() || characters.length) setEdit(true);
    write.reset();
  };
  return (
    <div className="mb-2 space-y-2">
      <div className="flex flex-wrap items-center gap-1.5">
        {remix && <RemixThumb image={remix} />}
        <div role="group" aria-label="Prompt assistant" className="inline-flex shrink-0 items-center">
          {([
            [false, Sparkles, "Write new"],
            [true, FilePenLine, "Edit prompt"],
          ] as const).map(([isEdit, Icon, label]) => (
            <Button
              key={label}
              className="px-2"
              size="sm"
              variant="ghost"
              active={editing === isEdit}
              aria-pressed={editing === isEdit}
              disabled={isEdit && !canEdit}
              onClick={() => {
                if (editing === isEdit) return;
                write.reset();
                patch.reset();
                setEdit(isEdit);
              }}
            >
              <Icon size={14} /> {label}
            </Button>
          ))}
        </div>
        {!remix && assistant && (reference ? (
          <Tooltip bubble content="Remove attached image">
            <button type="button" className="relative shrink-0" aria-label="Remove attached image"
              onClick={() => assistant.attach(null)}>
              {thumb ? <img src={thumb} alt="Attached image" className="h-8 w-8 rounded object-cover ring-1 ring-brand-400" />
                : <ImagePlus size={18} />}
              <X size={13} className="absolute -right-1 -top-1 rounded-full bg-surface" />
            </button>
          </Tooltip>
        ) : assistant.latest && (
          <Tooltip bubble content="Attach latest output and its prompt">
            <Button size="iconSm" variant="ghost" aria-label="Attach latest output" onClick={() => assistant.attach(assistant.latest)}>
              <ImagePlus size={15} />
            </Button>
          </Tooltip>
        ))}
        <input
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (request.data || request.error || request.isPending) request.reset();
          }}
          onKeyDown={(e) => {
            // Ctrl/Cmd+Enter is Generate's Queue: left to the page.
            if (e.key === "Enter" && !e.ctrlKey && !e.metaKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit(e.shiftKey ? 3 : 1);
            }
          }}
          placeholder={
            editing
              ? "Change the dress to blue and keep the pose"
              : remix
                ? "Same style, a quiet library at night"
                : "Rainy rooftop at night, looking back"
          }
          aria-label={editing ? "Describe changes to the current prompt" : "Describe the image"}
          className="h-8 min-w-0 flex-[1_1_13rem] rounded-lg border border-line bg-surface px-3 text-sm text-neutral-100 placeholder:text-faint focus:border-brand-500 focus:outline-none"
        />
        <div className="ml-auto flex items-center gap-1">
          <Tooltip
            bubble
            side="up"
            content={
              <span className="text-xs">
                {editing ? "Compare three proposed edits" : "Compare three prompt drafts"} for the same request. Shift + Enter
              </span>
            }
          >
            <Button size="sm" className="px-2" variant="ghost" onClick={() => submit(3)} disabled={request.isPending || !text.trim()}>
              <Columns3 size={14} /> {editing ? "Preview 3 edits" : "Write 3 drafts"}
            </Button>
          </Tooltip>
          <Button size="sm" variant="primary" onClick={() => submit(1)} disabled={request.isPending || !text.trim()}>
            {request.isPending ? <Loader2 size={14} className="animate-spin" /> :
              editing ? <GitCompareArrows size={14} /> : <Sparkles size={14} />}
            {editing ? "Preview" : "Write"}
          </Button>
        </div>
      </div>
      {applied && applied.removed.length > 0 && !request.data && (
        <div key={applied.key} role="status" className="edit-removed flex flex-wrap items-center gap-1.5 text-xs text-red-300">
          Removed
          {applied.removed.map((tag) => (
            <del key={tag} className="rounded border border-red-400/50 bg-red-400/10 px-1.5 py-0.5">{formatTag(tag)}</del>
          ))}
        </div>
      )}
      {request.error && <div className="text-xs text-red-300">{errorText(request.error)}</div>}
      {editing && patch.data && (
        <div className="space-y-2 rounded-lg border border-line p-3 text-sm">
          <div className="flex items-center justify-between text-xs text-faint">
            {stale ? "Draft or attachment changed. Preview again." : <span />}
            <button type="button" aria-label="Dismiss" onClick={() => patch.reset()}><X size={14} /></button>
          </div>
          {!stale && patch.data.variants.map(({ changes, characters, reason, negative = [], dropped = [] }, i) => {
            const next = applyChanges(prompt, changes);
            const nextNegative = applyChanges(form.negative, negative);
            const changed = next !== prompt || nextNegative !== form.negative;
            const swaps = characters.flatMap((after, index) =>
              after === form.characters[index] ? [] : [{ before: form.characters[index] ?? "", after }],
            );
            return (
              <div key={i} className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
                <div className="flex min-w-0 flex-[1_1_16rem] flex-wrap items-center gap-x-3 gap-y-1 break-words text-xs">
                  {(patch.data?.variants.length ?? 0) > 1 && <div className="whitespace-nowrap text-muted">Option {i + 1}</div>}
                  {swaps.map(({ before, after }) => (
                    <div key={before} className="flex flex-wrap items-center gap-2">
                      <UserRound size={14} /> Character
                      {before ? <><del className="text-red-300">{formatTag(before)}</del> →</> : "+"}
                      <span className="text-emerald-300">{formatTag(after)}</span>
                    </div>
                  ))}
                  {reason && <span className="text-muted">{reason}</span>}
                  {changes.map(({ before, after }, j) => (
                    <div key={j} className="flex min-w-0 flex-wrap items-center gap-1">
                      {before && <del className="text-red-300">− {formatTag(before)}</del>}
                      {before && after && <span>→</span>}
                      {after && <ins className="text-emerald-300 no-underline">+ {formatTag(after)}</ins>}
                    </div>
                  ))}
                  {negative.map(({ after }) => (
                    <span key={after} className="text-amber-200">Negative · + {formatTag(after)}</span>
                  ))}
                  {dropped.map((tag) => (
                    <Tooltip key={tag} bubble side="up" className="inline" content={<span className="text-xs">{STATUS_TIP.unknown}</span>}>
                      <span className={STATUS_CLS.unknown}>{formatTag(tag)}</span>
                    </Tooltip>
                  ))}
                  {!changed && !swaps.length && !reason && !dropped.length && <span>No applicable changes.</span>}
                </div>
                {changed && (
                  <Button
                    size="iconSm"
                    variant="ghost"
                    aria-label={expanded === i ? "Hide full prompt" : "Show full prompt"}
                    aria-expanded={expanded === i}
                    onClick={() => setExpanded(expanded === i ? null : i)}
                  >
                    <ChevronDown size={15} className={cn(expanded === i && "rotate-180")} />
                  </Button>
                )}
                {(changed || swaps.length > 0) && (
                  <Button className="ml-auto shrink-0" size="sm" variant="primary" onClick={() => {
                    // Only a draft still as proposed is changed, and only a
                    // change made is reported (flushSync: the updater has run).
                    let applied = false;
                    flushSync(() =>
                      setForm((f) => {
                        if (f.prompt !== prompt || f.negative !== form.negative || JSON.stringify(f.characters) !== JSON.stringify(form.characters)) return f;
                        applied = true;
                        const updated = { ...f, prompt: next, negative: nextNegative };
                        return swaps.length ? setCharacters(updated, characters) : updated;
                      }),
                    );
                    if (!applied) return;
                    onApply(next, [...changes, ...swaps]);
                    patch.reset();
                    setText("");
                  }}><Check size={14} /> Apply</Button>
                )}
                {expanded === i && changed && (
                  <div className="min-w-0 basis-full whitespace-pre-wrap break-words text-xs text-muted">
                    {next !== prompt && <div>{next}</div>}
                    {nextNegative !== form.negative && <div>Negative · {nextNegative}</div>}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
      {!editing && write.data && write.variables?.reference_id !== reference && (
        <div className="text-xs text-muted">Attachment changed. Request a new draft.</div>
      )}
      {!editing && write.data && write.variables?.reference_id === reference && (
        <div className="space-y-2">
          {write.data.variants.map((w, i) => (
            <Proposal key={i} w={w} onUse={(mode, chars) => use(w, mode, chars)} />
          ))}
          <div className="flex items-center gap-2 text-2xs text-faint">
            <span>
              {write.data.model.split("/").pop()} · {write.data.secs}s
            </span>
            <span className="flex-1" />
            <button type="button" aria-label="Dismiss" onClick={() => write.reset()} className="hover:text-neutral-200">
              <X size={12} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
