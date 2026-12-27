import { useState } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui";
import { PanelSection, Row, Rows } from "@/features/generate/components/models/PanelSection";
import { ckptKey, stemOf } from "@/features/metadata/lib/modelNames";
import { civitaiHref, useLinks, type CivitaiKind } from "../lib/civitai";
import { LinkDialog } from "./LinkDialog";

/** Which of CivitAI's versions an installed model is, on its page. */
export function CivitaiLink({ kind, file }: { kind: CivitaiKind; file: string }) {
  const { on, links } = useLinks();
  const [open, setOpen] = useState(false);
  if (!on || !links) return null;
  const key = kind === "checkpoint" ? ckptKey(file) : stemOf(file);
  const link = links.find((l) => l.kind === kind && l.key === key);
  return (
    <PanelSection title="CivitAI" action={link && <button type="button" onClick={() => setOpen(true)} className="shrink-0 px-1 text-xs text-brand-300 hover:text-brand-200">Change</button>}>
      {link ? (
        <Rows>
          <Row label="Model"><Link to={civitaiHref(link.model_id, link.version_id)} className="hover:text-white hover:underline">{link.model_name}</Link></Row>
          <Row label="Version">{link.version_name}</Row>
        </Rows>
      ) : <div className="p-4"><Button size="sm" className="w-full" onClick={() => setOpen(true)}>Find on CivitAI</Button></div>}
      {open && <LinkDialog kind={kind} file={file} linked={link?.version_id} onClose={() => setOpen(false)} />}
    </PanelSection>
  );
}
