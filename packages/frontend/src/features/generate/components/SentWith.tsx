import type { ReactNode } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { changesLine } from "@/features/llm/lib/advice";
import type { MemoryPreview } from "@/features/llm/lib/memoryApi";

const WITHHELD: Record<string, string> = {
  private: "None, this turn is private",
  paused: "None, memory is paused",
  sharing_off: "None, sharing is off",
};

/** What goes to the model with the next message; `sent` missing: it
 * couldn't be found out. */
export function SentWith({ sent, model, close }: { sent?: MemoryPreview; model?: string; close: () => void }) {
  const notes = sent ? [...sent.notes, ...sent.examples].map(n => n.text).filter(Boolean) : [];
  const trials = sent?.observations ?? [];
  const images = sent?.attach.length ?? 0;
  return <>
    <div className="mb-2 flex items-center justify-between gap-2">
      <h3 className="text-sm font-medium text-neutral-100">Sent with your message</h3>
      <Button type="button" size="iconSm" variant="ghost" aria-label="Close" className="-mr-1 -mt-1" onClick={close}><X size={14} /></Button>
    </div>
    {!sent ? <p role="alert" className="text-red-300">Couldn’t check what gets sent.</p>
      : <dl className="grid max-h-64 grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 overflow-auto [overflow-wrap:anywhere]">
        <Row name="To">{model} ({sent.hosted ? "hosted" : "local"})</Row>
        <Row name="Chat">Prompt and recent messages</Row>
        <Row name="Images">{images || "None"}</Row>
        <Row name="Memories">{notes.length ? <List of={notes} /> : WITHHELD[sent.withheld ?? ""] ?? "None"}</Row>
        {trials.length > 0 && <Row name="Past trials"><List of={trials.map(o => `${changesLine(o)}: ${o.summary}`)} /></Row>}
      </dl>}
  </>;
}

function Row({ name, children }: { name: string; children: ReactNode }) {
  return <>
    <dt className="text-muted">{name}</dt>
    <dd className="text-neutral-200">{children}</dd>
  </>;
}

function List({ of }: { of: string[] }) {
  return <ul className="space-y-1">{of.map((line, i) => <li key={i}>{line}</li>)}</ul>;
}
