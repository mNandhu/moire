import { plural } from "@/lib/format";
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { CheckpointList } from "@/features/generate/components/CheckpointList";
import { TestBadge } from "@/features/generate/components/TestBadge";
import { GENERATORS_KEY, RejectedError, startTest, useComfyModels, useComfyStatus, useGenerators } from "@/features/generate/lib/generate";
import { canRunTest, ownCheckpoint, testState } from "@/features/generate/lib/generatorRunBar";

/** A saved workflow's test run: start it (again), follow it. Gone once
 * it passed. */
export function TestStep({ id }: { id: string }) {
  const qc = useQueryClient();
  const { data: generators } = useGenerators();
  const { data: status } = useComfyStatus();
  const { data: models } = useComfyModels();
  const gen = generators?.find((g) => g._id === id);
  const checkpoints = models?.checkpoints ?? [];
  const [picked, setPicked] = useState<string | null>(null);
  // What the server runs on when none is named (generator_test.py).
  const checkpoint = picked ?? ownCheckpoint(gen, checkpoints) ?? checkpoints[0] ?? null;
  const run = useMutation({
    mutationFn: () => startTest(id, gen?.slots.checkpoint ? checkpoint : null),
    onSettled: () => qc.invalidateQueries({ queryKey: GENERATORS_KEY }),
  });
  if (!gen) return null;
  const t = gen.test;
  const state = testState(gen);
  if (state === "ready") return null;
  const connected = !!status?.connected;
  const rejected = run.error instanceof RejectedError ? run.error.nodeErrors : null;
  return (
    <div className="mb-6 space-y-2 border-b border-line pb-5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <TestBadge gen={gen} plain />
        <div className="ml-auto flex min-w-0 items-center gap-2 max-sm:w-full">
          {gen.slots.checkpoint && (
            <CheckpointList
              value={checkpoint}
              options={checkpoints}
              onChange={setPicked}
              disabled={state === "running" || run.isPending}
              className="w-72 min-w-0 max-sm:w-auto max-sm:flex-1"
              side="down"
            />
          )}
          <Tooltip
            content={
              connected
                ? "One image with the default prompt and, where it can, one LoRA at strength 0: proves the prompts, the output folder and the insertion point."
                : "Waiting for ComfyUI"
            }
          >
            <Button variant="primary" disabled={!connected || run.isPending || !canRunTest(state)} onClick={() => run.mutate()}>
              {(run.isPending || state === "running") && <Loader2 size={14} className="animate-spin" />}
              {state === "running" ? "Running" : state === "untested" ? "Run test image" : "Run again"}
            </Button>
          </Tooltip>
        </div>
      </div>
      {state === "failed" && t?.error && (
        <p className="font-mono text-xs text-red-300">
          {t.error.class_type} {t.error.node && `node ${t.error.node}`}: {t.error.message}
        </p>
      )}
      {state === "failed" && t?.state === "done" && <p className="text-xs text-red-300">Returned 0 images</p>}
      {state === "waiting" && (
        <p className="text-xs text-muted">
          It made {plural(t?.outputs ?? 0, "image")}; waiting for the library scan. If nothing arrives, check
          that the workflow saves into ComfyUI's output folder.
        </p>
      )}
      {rejected ? (
        <ul className="space-y-1 font-mono text-xs text-red-300">
          {rejected.map((e, i) => (
            <li key={i}>
              {e.class_type ?? "Node"} {e.added ? "(added by Moiré)" : `#${e.node}`}: {e.input ? `${e.input}: ` : ""}
              {e.message}
            </li>
          ))}
        </ul>
      ) : (
        run.error && <p className="text-xs text-red-300">{run.error.message}</p>
      )}
    </div>
  );
}
