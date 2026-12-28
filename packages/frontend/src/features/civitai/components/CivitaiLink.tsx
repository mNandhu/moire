import { Link, useNavigate } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { Boxes } from "lucide-react";
import { Button, ButtonLink } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { PanelSection, Row, Rows } from "@/features/generate/components/models/PanelSection";
import { shownName, stemOf } from "@/features/metadata/lib/modelNames";
import { civitaiHref, linkingHref, useCivitaiOn, useSaveLink, useFindLink, useLinkOf, useLinks, useUnmatched, type CivitaiKind } from "../lib/civitai";

/** From an installed model's page to its own on CivitAI, once known. */
export function OnCivitai({ kind, file }: { kind: CivitaiKind; file: string }) {
  const link = useLinkOf(kind, file);
  return link ? <ButtonLink size="sm" to={civitaiHref(link.model_id, link.version_id)}><Boxes size={14} /> On CivitAI</ButtonLink> : null;
}

/** Which of CivitAI's versions an installed model is, on its page. */
export function CivitaiLink({ kind, file }: { kind: CivitaiKind; file: string }) {
  const on = useCivitaiOn();
  const { links } = useLinks();
  const link = useLinkOf(kind, file);
  const unmatched = useUnmatched(kind, file);
  const { push } = useToast();
  const navigate = useNavigate();
  const target = { kind, file: kind === "checkpoint" ? file : stemOf(file) };
  const byHand = linkingHref(target, shownName(file));
  const findLink = useFindLink();
  // By its file's name first (the answer moves on only who still waits here); looked for by hand only when that doesn't settle it.
  const find = useMutation({
    mutationFn: () => findLink(kind, target.file),
    onError: (e) => push(errorText(e), "error"),
  });
  const save = useSaveLink();
  const confirm = useMutation({
    mutationFn: (version_id: number) => save(kind, target.file, { version_id }),
    onError: (e) => push(errorText(e), "error"),
  });
  if (!on || !links) return null;
  const guessed = link?.by === "guess";
  return (
    <PanelSection title="CivitAI" action={link && (
      <span className="flex shrink-0 items-center gap-2 text-xs">
        {guessed && <button type="button" disabled={confirm.isPending} onClick={() => confirm.mutate(link.version_id)} className="px-1 text-brand-300 hover:text-brand-200 disabled:opacity-50">Confirm</button>}
        <Link to={byHand} className="px-1 text-brand-300 hover:text-brand-200">Change</Link>
      </span>
    )}>
      {link ? (
        <Rows>
          <Row label="Model"><Link to={civitaiHref(link.model_id, link.version_id)} className="hover:text-white hover:underline">{link.model_name}</Link></Row>
          <Row label="Version">{link.version_name}</Row>
          {guessed && <Row label="Match"><span className="text-amber-300">Guessed</span></Row>}
        </Rows>
      ) : unmatched ? <>
        <Rows><Row label="Match"><span className="text-muted">None by its name</span></Row></Rows>
        <div className="p-4"><ButtonLink size="sm" className="w-full" to={byHand}>Search CivitAI</ButtonLink></div>
      </> : <div className="p-4"><Button size="sm" className="w-full" disabled={find.isPending} onClick={() => find.mutate(undefined, { onSuccess: (found) => { if (!found) void navigate(byHand); } })}>{find.isPending ? "Looking" : "Find on CivitAI"}</Button></div>}
    </PanelSection>
  );
}
