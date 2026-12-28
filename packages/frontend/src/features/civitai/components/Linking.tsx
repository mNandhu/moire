import { useMutation } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { Button } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { modelHref } from "@/features/generate/lib/modelPage";
import { useLinking } from "../hooks/useLinking";
import { useModelName } from "../hooks/useModelName";
import { useLinkOf, useSaveLink, type LinkTarget } from "../lib/civitai";

/** Saves which version the file is (none: not one of CivitAI's), then goes
 * back to its page. */
function useLinkTo({ kind, file }: LinkTarget) {
  const save = useSaveLink();
  const navigate = useNavigate();
  const { push } = useToast();
  const link = useMutation({
    mutationFn: (version_id: number | undefined) => save(kind, file, { version_id }),
    onError: (e) => push(errorText(e), "error"),
  });
  // Only who still waits here is taken back.
  const run = (version_id?: number) => link.mutate(version_id, { onSuccess: () => void navigate(modelHref(kind, file), { replace: true }) });
  return { run, isPending: link.isPending };
}

/** Over CivitAI's pages while one is looked for: the file it is for. */
export function LinkingBar() {
  const target = useLinking();
  return target && <Bar target={target} />;
}

function Bar({ target }: { target: LinkTarget }) {
  const { kind, file } = target;
  const nameOf = useModelName();
  const linked = useLinkOf(kind, file);
  const link = useLinkTo(target);
  return (
    <div role="region" aria-label="Linking" className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line pb-3 text-sm">
      <p className="min-w-0 flex-1 basis-48 truncate text-muted">Linking <span className="font-medium text-neutral-50">{nameOf(kind, file)}</span></p>
      {linked && <Button size="sm" variant="ghost" disabled={link.isPending} onClick={() => link.run()}>Not on CivitAI</Button>}
      <Link to={modelHref(kind, file)} className="inline-flex min-h-8 items-center text-muted hover:text-neutral-100">Cancel</Link>
    </div>
  );
}

/** What a version's page offers meanwhile. */
export function LinkVersion({ target, version }: { target: LinkTarget; version: number }) {
  const link = useLinkTo(target);
  const linked = useLinkOf(target.kind, target.file);
  const same = linked?.version_id === version && linked.by === "user";
  return <Button variant="primary" className="h-11 w-full" disabled={same || link.isPending} onClick={() => link.run(version)}>{same ? "Linked" : "Link this version"}</Button>;
}
