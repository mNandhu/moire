import { useRef, useState } from "react";
import { Check, Search } from "lucide-react";
import { Button, Input } from "@/components/ui";
import { Dialog } from "@/components/ui/Dialog";
import { FoldChevron } from "@/components/ui/Disclosure";
import { Spinner } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { errorText } from "@/lib/api";
import { shownName, stemOf } from "@/features/metadata/lib/modelNames";
import { searchWords, useCatalogue, useCivitaiModel, useSaveLink, type CivitaiKind, type CivitaiTile } from "../lib/civitai";

const isAddress = (text: string) => /civitai\.\w+\//i.test(text);

/** Says which of CivitAI's versions a file is: looked for by name, or by its
 * pasted address. */
export function LinkDialog({ kind, file, linked, onClose }: { kind: CivitaiKind; file: string; linked?: number; onClose: () => void }) {
  const { push } = useToast();
  const save = useSaveLink();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(() => searchWords(shownName(file)));
  const [opened, setOpened] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const address = isAddress(text);
  const q = useDebouncedValue(address ? "" : text.trim(), 400);
  const query = useCatalogue({ kind, base: null, q, sort: "downloads" }, q.length > 1);
  const found = query.data?.pages.flatMap((p) => p.items) ?? [];
  const link = async (to: { version_id?: number; url?: string }) => {
    setBusy(true);
    try {
      await save(kind, kind === "checkpoint" ? file : stemOf(file), to);
      onClose();
    } catch (e) {
      push(errorText(e), "error");
      setBusy(false);
    }
  };
  return (
    <Dialog open onClose={onClose} placement="top" title="Find on CivitAI" labelledBy="civitai-link" className="max-w-lg" initialFocusRef={input}
      footer={linked != null && <Button variant="ghost" disabled={busy} onClick={() => void link({})}>Not on CivitAI</Button>}>
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (address) void link({ url: text.trim() }); }}>
        <div className="relative min-w-0 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
          <Input ref={input} value={text} onChange={(e) => { setText(e.target.value); setOpened(null); }} aria-label="Name or CivitAI address" placeholder="Name or CivitAI address" className="pl-8" />
        </div>
        {address && <Button type="submit" variant="primary" disabled={busy}>Link</Button>}
      </form>
      {!address && (
        <div className="mt-3 max-h-[50vh] overflow-y-auto">
          {query.isFetching && !found.length ? <div className="grid h-24 place-items-center"><Spinner /></div>
            : query.isError ? <p className="py-6 text-center text-sm text-muted">{errorText(query.error)}</p>
            : q.length > 1 && !found.length ? <p className="py-6 text-center text-sm text-faint">No match</p>
            : <ul className="divide-y divide-line">{found.map((m) => <Found key={m.id} m={m} open={opened === m.id} onToggle={() => setOpened(opened === m.id ? null : m.id)} linked={linked} busy={busy} onPick={(v) => void link({ version_id: v })} />)}</ul>}
        </div>
      )}
    </Dialog>
  );
}

function Found({ m, open, onToggle, linked, busy, onPick }: { m: CivitaiTile; open: boolean; onToggle: () => void; linked?: number; busy: boolean; onPick: (version: number) => void }) {
  const { data, isError, error } = useCivitaiModel(m.id, open);
  return (
    <li>
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-3 py-2 pr-1 text-left text-sm hover:text-white">
        <span className="h-12 w-9 shrink-0 overflow-hidden rounded bg-raised">{m.cover && <img src={m.cover.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" className="h-full w-full object-cover" />}</span>
        <span className="min-w-0 flex-1"><span className="block truncate">{m.name}</span><span className="block truncate text-xs text-muted">{m.creator?.name}</span></span>
        <FoldChevron open={open} />
      </button>
      {open && (
        <div className="flex flex-wrap gap-1.5 pb-3 pl-12">
          {isError ? <span className="text-sm text-muted">{errorText(error)}</span> : !data ? <Spinner />
            : data.versions.map((v) => <Button key={v.id} size="sm" disabled={busy} onClick={() => onPick(v.id)}>{v.id === linked && <Check size={13} />}{v.name}</Button>)}
        </div>
      )}
    </li>
  );
}
