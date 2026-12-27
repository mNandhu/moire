import { useState } from "react";
import { ChevronDown, GitBranch, Info, Plus, RotateCcw, Sparkles, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { InlineRename } from "@/components/ui/InlineRename";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { FoldChevron } from "@/components/ui/Disclosure";
import { cn } from "@/lib/cn";
import { BranchBack } from "./BranchBack";
import {
  addItem, BRIEF_LABELS, BRIEF_LISTS, briefSize, clearVerdict, editItem, removeItem, setFeel,
  VERDICT_LABELS, type Brief, type BriefItem, type BriefList, type Branch,
} from "../lib/brief";

type Props = {
  branch: Branch;
  branches: Branch[];
  /** How the conversation names an output ("#4"). */
  label: (image: string) => string | undefined;
  busy: boolean;
  edit: (fn: (b: Brief) => Brief) => void;
  undo: () => void;
  openBranch: (id: number) => void;
  /** Back to the recipe the branch's baseline ran with. */
  restore?: () => void;
};

/** Where an entry came from, when the model took it from the user's words. */
function Said({ item }: { item: { source: string; said?: string } }) {
  if (item.source !== "chat") return null;
  return (
    <Tooltip content={item.said ? `From your message: “${item.said}”` : "From your message"}>
      <span className="inline-flex shrink-0 text-brand-300" aria-label="From your message"><Sparkles size={11} /></span>
    </Tooltip>
  );
}

const PLACEHOLDER: Record<BriefList | "feel", string> = {
  feel: "The feel you're after", keep: "Something to keep", change: "Something to change",
  avoid: "Something to avoid", concerns: "Something you're unsure about",
};

const ADD_TO: { value: BriefList | "feel"; label: string }[] = [
  { value: "feel", label: "Feel" },
  ...BRIEF_LISTS.map(k => ({ value: k, label: BRIEF_LABELS[k] })),
];

/** The working brief of the branch in use: what the user wants, to read
 * and correct, and the branches to go back to. */
export function ConversationBrief({ branch, branches, label, busy, edit, undo, openBranch, restore }: Props) {
  const [open, setOpen] = useState(true);
  const [list, setList] = useState<BriefList | "feel">("keep");
  const [text, setText] = useState("");
  const { brief } = branch;
  const size = briefSize(brief);
  const name = (b: Branch) => b.baseline ? `From ${label(b.baseline) ?? "an earlier image"}` : "Start";
  function add() {
    const t = text.trim();
    if (!t) return;
    edit(b => list === "feel" ? setFeel(b, t) : addItem(b, list, t));
    setText("");
  }
  const row = (key: BriefList, item: BriefItem) => (
    <li key={item.id} className="flex min-w-0 items-center gap-1.5">
      <Said item={item} />
      <InlineRename className="min-w-0 flex-1" textClassName="[overflow-wrap:anywhere]" iconSize={12}
        label={BRIEF_LABELS[key].toLowerCase() + " entry"} value={item.text}
        onCommit={t => edit(b => editItem(b, key, item.id, t))} />
      {item.why && <span className="truncate text-faint">· {item.why}</span>}
      <Button size="iconSm" variant="ghost" className="shrink-0 text-muted" aria-label={`Remove ${item.text}`}
        onClick={() => edit(b => removeItem(b, key, item.id))}><X size={12} /></Button>
    </li>
  );
  return (
    <section aria-label="Brief" className="rounded-xl border border-line/70 bg-surface text-xs">
      <div className="flex items-center gap-1 px-3 py-1.5">
        <button type="button" className="flex items-center gap-1.5 rounded py-1 text-sm font-semibold hover:text-brand-300"
          aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <FoldChevron open={open} size={15} className="text-muted" />
          Brief{size > 0 && <span className="font-normal tabular-nums text-muted">{size}</span>}
        </button>
        <Tooltip className="mr-auto" content="What this conversation should keep, change and avoid. Filled in from what you say, and yours to edit.">
          <span tabIndex={0} aria-label="About the brief" className="inline-flex rounded p-1 text-faint hover:text-muted"><Info size={13} /></span>
        </Tooltip>
        {branches.length > 1 && (
          <Picker aria-label="Branch" value={String(branch.id)} disabled={busy} align="right"
            onChange={v => openBranch(Number(v))}
            options={branches.map(b => ({ value: String(b.id), label: name(b), icon: <GitBranch size={13} /> }))} />
        )}
        {restore && branch.baseline && <Tooltip bubble content={`Back to ${label(branch.baseline) ?? "the baseline"}'s recipe`}>
          <Button size="iconSm" variant="ghost" aria-label={`Back to ${label(branch.baseline) ?? "the baseline"}'s recipe`} onClick={restore}>
            <BranchBack size={14} />
          </Button>
        </Tooltip>}
        {branch.undo && <Tooltip bubble content="Undo brief change">
          <Button size="iconSm" variant="ghost" aria-label="Undo brief change" onClick={undo}><Undo2 size={14} /></Button>
        </Tooltip>}
        {size > 0 && <Button size="iconSm" variant="ghost" aria-label="Reset brief" onClick={() => edit(() => ({ keep: [], change: [], avoid: [], concerns: [], verdicts: [] }))}>
          <RotateCcw size={14} />
        </Button>}
      </div>
      {open && <div className="space-y-2 border-t border-line/60 px-3 py-2">
        {branches.length <= 1 && branch.baseline && <p className="flex items-center gap-1.5 text-muted"><GitBranch size={12} />{name(branch)}</p>}
        {brief.feel && (
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="w-16 shrink-0 text-muted">Feel</span>
            <Said item={brief.feel} />
            <InlineRename className="min-w-0 flex-1" textClassName="[overflow-wrap:anywhere]" iconSize={12} label="feel" value={brief.feel.text}
              onCommit={t => edit(b => setFeel(b, t))} />
          </div>
        )}
        {BRIEF_LISTS.map(key => brief[key].length > 0 && (
          <div key={key} className="flex min-w-0 gap-1.5">
            <span className="w-16 shrink-0 pt-1 text-muted">{BRIEF_LABELS[key]}</span>
            <ul className="min-w-0 flex-1 space-y-0.5">{brief[key].map(item => row(key, item))}</ul>
          </div>
        ))}
        {brief.verdicts.length > 0 && (
          <div className="flex min-w-0 gap-1.5">
            <span className="w-16 shrink-0 pt-1 text-muted">Verdicts</span>
            <ul className="max-h-64 min-w-0 flex-1 space-y-0.5 overflow-y-auto">
              {brief.verdicts.map(v => (
                <li key={v.id} className="flex min-w-0 items-center gap-1.5">
                  <Said item={v} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="text-neutral-100">{label(v.image) ?? "Earlier image"}</span>
                    {" · "}{VERDICT_LABELS[v.verdict]}{v.facet && " · " + v.facet}
                    {v.note && <span className="text-faint"> · {v.note}</span>}
                  </span>
                  <Button size="iconSm" variant="ghost" className="shrink-0 text-muted"
                    aria-label={`Remove verdict on ${label(v.image) ?? "earlier image"}`}
                    onClick={() => edit(b => clearVerdict(b, v.image))}><X size={12} /></Button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {/* One field: which list, then the words. */}
        <form className="flex h-8 min-w-0 items-center rounded-lg border border-line bg-canvas transition-colors focus-within:border-brand-500/70 hover:border-line-strong"
          onSubmit={e => { e.preventDefault(); add(); }}>
          <Picker aria-label="Add to" value={list} onChange={v => setList(v as BriefList | "feel")} options={ADD_TO}
            trigger={({ open, label }) => (
              <span className="flex h-8 items-center gap-1 whitespace-nowrap pl-2.5 pr-1.5 text-muted hover:text-neutral-100">
                {label}
                <ChevronDown size={12} className={cn("text-faint transition-transform", open && "rotate-180")} />
              </span>
            )} />
          <span aria-hidden className="h-3.5 w-px shrink-0 bg-line" />
          <input className="h-8 min-w-0 flex-1 bg-transparent px-2 text-xs text-neutral-100 outline-none placeholder:text-faint"
            aria-label="Brief entry" placeholder={PLACEHOLDER[list]}
            value={text} maxLength={200} onChange={e => setText(e.target.value)} />
          {text.trim() && <Button type="submit" size="iconSm" variant="ghost" className="mr-0.5 h-7 w-7 shrink-0 text-brand-300" aria-label="Add to the brief">
            <Plus size={14} />
          </Button>}
        </form>
      </div>}
    </section>
  );
}
