import { useState } from "react";
import { ChevronDown, GitBranch, RotateCcw, Sparkles, Undo2, X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { InlineRename } from "@/components/ui/InlineRename";
import { Input } from "@/components/ui/Input";
import { Picker } from "@/components/ui/Picker";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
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

const ADD_TO: { value: BriefList | "feel"; label: string }[] = [
  { value: "feel", label: "Feel" },
  ...BRIEF_LISTS.map(k => ({ value: k, label: BRIEF_LABELS[k] })),
];

/** The working brief of the branch in use: what the user wants, to read
 * and correct, and the branches to go back to. */
export function ConversationBrief({ branch, branches, label, busy, edit, undo, openBranch }: Props) {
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
        <button type="button" className="mr-auto flex items-center gap-1.5 rounded py-1 text-sm font-semibold hover:text-brand-300"
          aria-expanded={open} onClick={() => setOpen(o => !o)}>
          <ChevronDown size={15} className={cn("text-muted", !open && "-rotate-90")} />
          Brief{size > 0 && <span className="font-normal tabular-nums text-muted">{size}</span>}
        </button>
        {branches.length > 1 && (
          <Picker aria-label="Branch" value={String(branch.id)} disabled={busy} align="right"
            onChange={v => openBranch(Number(v))}
            options={branches.map(b => ({ value: String(b.id), label: name(b), icon: <GitBranch size={13} /> }))} />
        )}
        {branch.undo && <Button size="iconSm" variant="ghost" aria-label="Undo brief change" onClick={undo}><Undo2 size={14} /></Button>}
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
            <ul className="min-w-0 flex-1 space-y-0.5">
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
        <form className="flex items-center gap-1.5" onSubmit={e => { e.preventDefault(); add(); }}>
          <Picker aria-label="Add to" value={list} onChange={v => setList(v as BriefList | "feel")} options={ADD_TO} />
          <Input className="h-8 min-w-0 flex-1 text-xs" aria-label="Brief entry" placeholder="Add to the brief"
            value={text} maxLength={200} onChange={e => setText(e.target.value)} />
        </form>
      </div>}
    </section>
  );
}
