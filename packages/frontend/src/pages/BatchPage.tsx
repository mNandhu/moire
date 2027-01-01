import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import { ArrowLeft } from "lucide-react";
import { Badge, Button, ButtonLink } from "@/components/ui";
import { PageBody, PageHeader } from "@/app/components/PageHeader";
import { InlineRename } from "@/components/ui/InlineRename";
import { batchStats, originalStep, shownImages, stateTone, STATE_LABEL, whenLabel } from "@/features/generate/lib/batches";
import { StepListContext, useStepList } from "@/lib/stepList";
import { durationWords, plural } from "@/lib/format";
import { leftLabel } from "@/features/generate/lib/eta";
import { NotSent, useAskToSend } from "@/features/generate/hooks/useAskToSend";
import { renameBatch, requeueBatch, useBatch, type Batch } from "@/features/generate/lib/generate";
import { useBatchChanged, useCancelBatch, useRetryFailed } from "@/features/generate/hooks/useBatchActions";
import { loadDraft, replaceDraft } from "@/features/generate/lib/generateDraft";
import { readThreads } from "@/features/generate/lib/threadStore";
import { batchMadePrivately } from "@/features/generate/lib/trials";
import { formFromBatch } from "@/features/generate/lib/remixForm";
import { BatchInputs } from "@/features/generate/components/BatchInputs";
import { BatchDownloads } from "@/features/generate/components/BatchDownloads";
import { BatchResults } from "@/features/generate/components/BatchResults";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useToast } from "@/components/ui/Toasts";

function NameHeading({ b, onSaved }: { b: Batch; onSaved: (b: Batch) => void }) {
  const toast = useToast();
  const save = useMutation({
    mutationFn: (name: string) => renameBatch(b._id, name),
    onSuccess: onSaved,
    onError: (e) => toast.push(e.message, "error"),
  });
  return (
    <InlineRename
      value={b.name}
      label="batch"
      onCommit={(name) => {
        if (name && name !== b.name) save.mutate(name);
      }}
      className="inline-flex"
    />
  );
}

/** Router state a link to a batch may carry: the Generate page to return to. */
type BatchState = { back?: string };

export default function BatchPage() {
  const { id } = useParams();
  const batchId = Number(id);
  const navigate = useNavigate();
  // Where "Generate" goes back to: the mode the batch was opened from.
  const from = (useLocation().state as BatchState | null)?.back;
  const back = from?.startsWith("/generate") ? from : "/generate";
  const toast = useToast();
  const { data: b, isLoading, error } = useBatch(batchId);
  // What an image opened here steps through: this batch's images.
  const steps = useStepList(`batch:${batchId}`, b ? [...originalStep(b), ...shownImages([b])] : []);
  useDocumentTitle(b?.name);

  const changed = useBatchChanged(batchId);
  const askToSend = useAskToSend();
  const requeue = useMutation({
    mutationFn: (secret: boolean) => askToSend((confirmed) => requeueBatch(batchId, secret, confirmed)),
    onSuccess: (nb) => {
      changed();
      navigate(`/generations/${nb._id}`, { state: { back } satisfies BatchState });
    },
    onError: (e) => {
      if (!(e instanceof NotSent)) toast.push(e.message, "error");
    },
  });
  // A batch that never ran is gone: back to the list.
  const cancelAll = useCancelBatch(batchId, { onGone: () => navigate("/generations", { replace: true }) });
  const retryAll = useRetryFailed(batchId, changed);

  if (isLoading) return <PageHeader title="Batch" />;
  if (error || !b) {
    return (
      <>
        <PageHeader title="Batch not found" />
        <PageBody>
          <Link to="/generations" className="text-sm text-muted hover:text-neutral-100">
            All generations
          </Link>
        </PageBody>
      </>
    );
  }

  const { images, inLibrary, runs, perRun, took, left, failed, unfinished } = batchStats(b);

  return (
    <>
      <PageHeader
        title={<NameHeading b={b} onSaved={(nb) => changed(nb)} />}
        width="wide"
        actions={
          <div className="flex flex-wrap gap-2">
            <ButtonLink to={back} size="sm" variant="ghost">
              <ArrowLeft size={14} /> Generate
            </ButtonLink>
            {unfinished > 0 && (
              <Button size="sm" variant="ghost" onClick={() => cancelAll.mutate()} disabled={cancelAll.isPending}>
                Cancel batch
              </Button>
            )}
            {failed.length > 0 && (
              <Button size="sm" onClick={() => retryAll.mutate()} disabled={retryAll.isPending}>
                Retry failed ({failed.length})
              </Button>
            )}
            <Button
              size="sm"
              onClick={() => {
                const form = formFromBatch(b.inputs, b.auto_name ? null : b.name, b.generator._id);
                replaceDraft(form, batchMadePrivately(readThreads(form), b));
                navigate("/generate");
              }}
            >
              Edit and queue
            </Button>
            <Button size="sm" variant="primary" onClick={() => requeue.mutate(batchMadePrivately(readThreads(loadDraft()), b))} disabled={requeue.isPending}>
              Queue again
            </Button>
          </div>
        }
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted">
          <Link to="/generations" className="hover:text-neutral-100">
            Generations
          </Link>
          <span className="text-faint">/</span>
          <span>Batch {b._id}</span>
          <Badge tone={stateTone(b.state)}>{STATE_LABEL[b.state]}</Badge>
          <span className="text-faint">Queued {whenLabel(b.created_at)}</span>
        </div>
      </PageHeader>
      <PageBody width="wide">
        <div className="mb-4 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
          <span>
            {plural(images, "image")}
          </span>
          <span>
            {plural(runs, "run")}
            {perRun != null && perRun > 1 ? ` of ${perRun}` : ""}
          </span>
          {took && (
            <span>
              Took {durationWords(took.total)}
              {took.perImage != null && took.images > 1 && `, ${durationWords(took.perImage)} per image`}
            </span>
          )}
          {inLibrary < images && <span>{inLibrary} in library</span>}
          {unfinished > 0 && <span>{unfinished} running</span>}
          {left && <span>{leftLabel(left)}</span>}
          {failed.length > 0 && <span className="text-red-300">{failed.length} failed</span>}
        </div>
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            <BatchDownloads batch={b} className="mb-4 max-w-md" />
            <StepListContext.Provider value={steps}>
              <BatchResults batch={b} onChanged={changed} />
            </StepListContext.Provider>
          </div>
          <aside>
            <BatchInputs b={b} />
          </aside>
        </div>
      </PageBody>
    </>
  );
}
