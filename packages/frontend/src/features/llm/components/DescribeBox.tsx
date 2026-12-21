import { useContext, useState } from "react";
import { Check, ImagePlus, Columns3, FilePenLine, GitCompareArrows, Loader2, Sparkles, UserRound, X } from "lucide-react";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { GENERATE } from "@/lib/shortcuts";
import { Button } from "@/components/ui/Button";
import { AutoTextarea } from "@/components/ui/AutoTextarea";
import { Tooltip } from "@/components/ui/Tooltip";
import { formatTag, formatWeight } from "@/features/tags/lib/tags";
import { useThumbUrl } from "@/features/images/lib/queries";
import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import { AppliedEditContext } from "@/features/generate/lib/appliedEdit";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import type { BoardLayer } from "@/features/generate/lib/promptBoard";
import { editContext, type Change } from "../lib/promptChanges";
import { editStale, mergeProposal } from "../lib/describe";
import { modelName } from "../lib/feedback";
import { STATUS_CLS, STATUS_TIP } from "../lib/termStatus";
import { useEditPrompt, termsText, useLlmStatus, useWritePrompt, type EditRequest, type Term, type Written } from "../lib/llmApi";
import { AssistantContext, ProposalsContext, type Proposals } from "./AssistantProvider";
import { DescribeEdits } from "./DescribeEdits";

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

/** The last proposals for the draft in the form, kept by the assistant
 * (here only, without one: a lone box). */
function useProposals() {
  const store = useContext(ProposalsContext);
  const [own, setOwn] = useState<Proposals>({});
  return store ?? { proposals: own, keep: (patch: Proposals) => setOwn((k) => ({ ...k, ...patch })) };
}

/**
 * Generate's Prompt from a plain description: the LLM writes tags in the
 * user's style, each checked against tags the model knows, and may look up
 * and pick characters for the Character layer. While remixing, Write new
 * takes the remixed image as a reference for a new idea and Edit prompt
 * refines it (both see it, with a vision model). The last proposals stay
 * with their draft until used, dismissed or replaced.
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
  const { proposals, keep } = useProposals();
  const reference = assistant?.reference;
  const thumb = useThumbUrl(reference);
  const patch = useEditPrompt();
  const write = useWritePrompt();
  const [text, setText] = useState("");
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
  const target = { checkpoint: form.checkpoint, workflow: form.workflow };
  const editInputs = (): Omit<EditRequest, "text" | "variants"> => ({
    ...editContext(prompt, layers),
    ...target,
    negative_tags: promptTerms([form.negativePreset?.text, form.negative].filter(Boolean).join(", "))
      .filter((term) => term.kind === "tag")
      .map((term) => term.name),
    reference_id: ref,
    characters: form.characters,
  });
  const kept = editing ? proposals.edit : proposals.write;
  const submit = (variants: number) => {
    if (!text.trim() || request.isPending) return;
    // Bound to the draft in the form now: the answer lands with it.
    const into = keep;
    if (editing) {
      const sent = { ...editInputs(), text: text.trim(), variants };
      patch.mutateAsync(sent).then((result) => into({ edit: { sent, result } }), () => {});
      return;
    }
    const sent = {
      ...target,
      text: text.trim(),
      // A new idea: the remix's own prompt stays out, unless it's all the model can read.
      current: prompt.trim() && (remix ? !ref : reference) ? prompt : undefined,
      reference_id: ref,
      variants,
      characters: form.characters,
    };
    write.mutateAsync(sent).then((result) => into({ write: { sent, result } }), () => {});
  };
  const use = (w: Written, mode: "replace" | "append", characters: string[]) => {
    const words = termsText(w.terms);
    setForm((f) => mergeProposal(f, words, mode, characters));
    if (canEdit || words.trim() || characters.length) setEdit(true);
    keep({ write: undefined });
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
        <AutoTextarea
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            if (request.error) request.reset();
          }}
          onKeyDown={(e) => {
            // Ctrl/Cmd+Enter is Generate's Queue: left to the page.
            if (e.ctrlKey || e.metaKey || e.nativeEvent.isComposing) return;
            const three = e.shiftKey && GENERATE.describeThree.keys.includes(e.key);
            if (!three && (e.shiftKey || !GENERATE.describe.keys.includes(e.key))) return;
            e.preventDefault();
            submit(three ? 3 : 1);
          }}
          placeholder={
            editing
              ? "Change the dress to blue and keep the pose"
              : remix
                ? "Same style, a quiet library at night"
                : "Rainy rooftop at night, looking back"
          }
          aria-label={editing ? "Describe changes to the current prompt" : "Describe the image"}
          className="min-h-8 w-auto min-w-0 flex-[1_1_13rem] rounded-lg border border-line bg-surface px-3 py-1.5 text-sm text-neutral-100 transition-colors placeholder:text-faint hover:border-line-strong focus:border-brand-500/70"
          maxRows={4}
        />
        <div className="ml-auto flex items-center gap-1">
          <Tooltip
            bubble
            side="up"
            content={
              <span className="text-xs">
                {editing ? "Compare three proposed edits" : "Compare three prompt drafts"} for the same request. {GENERATE.describeThree.label}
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
      {applied && applied.removed.length > 0 && !kept && (
        <div key={applied.key} role="status" className="edit-removed flex flex-wrap items-center gap-1.5 text-xs text-red-300">
          Removed
          {applied.removed.map((tag) => (
            <del key={tag} className="rounded border border-red-400/50 bg-red-400/10 px-1.5 py-0.5">{formatTag(tag)}</del>
          ))}
        </div>
      )}
      {request.error && <div className="text-xs text-red-300">{errorText(request.error)}</div>}
      {editing && proposals.edit && (
        <DescribeEdits
          result={proposals.edit.result}
          form={form}
          stale={editStale(proposals.edit.sent, editInputs())}
          setForm={setForm}
          onApplied={(next, changes) => {
            onApply(next, changes);
            keep({ edit: undefined });
            setText("");
          }}
          onDismiss={() => keep({ edit: undefined })}
        />
      )}
      {!editing && proposals.write && (proposals.write.sent.reference_id !== ref ? (
        <div className="text-xs text-muted">Attachment changed. Request a new draft.</div>
      ) : (
        <div className="space-y-2">
          {proposals.write.result.variants.map((w, i) => (
            <Proposal key={i} w={w} onUse={(mode, chars) => use(w, mode, chars)} />
          ))}
          <div className="flex items-center gap-2 text-2xs text-faint">
            <span>
              {modelName(proposals.write.result.model)} · {proposals.write.result.secs}s
            </span>
            <span className="flex-1" />
            <button type="button" aria-label="Dismiss" onClick={() => keep({ write: undefined })} className="hover:text-neutral-200">
              <X size={12} />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
