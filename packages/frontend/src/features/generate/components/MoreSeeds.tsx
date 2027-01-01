import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Dices } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { useToast } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import { TOUCH } from "@/lib/screen";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { errorText } from "@/lib/api";
import { NotSent, useAskToSend } from "../hooks/useAskToSend";
import { invalidateQueue, moreSeeds, type RemixInfo } from "../lib/generate";
import { loadDraft } from "../lib/generateDraft";
import { MAKE_PART } from "../lib/makeBar";
import { madeInPrivate } from "../lib/madeInPrivate";

/** How many a click queues, and the counts its menu has. */
const COUNT = 4;
const MORE = [8, 12];

/** More seeds of an image: a click queues four more like it, each on a new
 * seed; the arrow beside it, more of them. `tall`: finger-sized on a touch
 * screen, in the larger view's row. */
export function MoreSeedsButton({ run, pending, tall = false, bar = false }: { run: (count: number) => void; pending: boolean; tall?: boolean; /** A part of `MAKE_BAR`. */ bar?: boolean }) {
  const height = useMediaQuery(TOUCH) && tall ? "h-11" : "h-8";
  return (
    <div role="group" aria-label="More seeds" className={cn("flex items-center", bar && "flex-auto")}>
      <Tooltip className={bar ? "flex-auto" : undefined} bubble content={`${COUNT} more of this on new seeds`}>
        <Button size="sm" variant="ghost" className={bar ? MAKE_PART : cn("px-0", height)} pending={pending} onClick={() => run(COUNT)}>
          <Dices size={13} />More seeds
        </Button>
      </Tooltip>
      <DropdownMenu below portal aria-label="How many more seeds" trigger={
        <span className={cn("grid w-5 place-items-center text-muted hover:text-neutral-100 [@media(pointer:coarse)]:w-8", bar ? "h-9 w-8 border-l border-line hover:bg-raised [@media(pointer:coarse)]:h-11" : height)}>
          <ChevronDown size={12} />
        </span>
      } items={MORE.map(n => ({ label: `${n} images`, onClick: () => { if (!pending) run(n); } }))} />
    </div>
  );
}

/** The image view's: only for an image Moiré queued, whose batch says just
 * how it was made. */
export function ImageMoreSeeds({ info }: { info: RemixInfo }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const askToSend = useAskToSend();
  const queue = useMutation({
    mutationFn: async (count: number) => {
      const secret = await madeInPrivate(loadDraft(), info);
      return askToSend((confirmed) => moreSeeds(info.image_id, count, secret, confirmed));
    },
    onSuccess: (batch, count) => {
      invalidateQueue(qc);
      toast.push(`Queued ${count} more seeds`, {
        type: "success",
        action: { label: "Open batch", onClick: () => navigate(`/generations/${batch._id}`) },
      });
    },
    onError: e => {
      if (!(e instanceof NotSent)) toast.push(errorText(e), "error");
    },
  });
  if (!info.batch || info.batch.inputs.test) return null;
  return <MoreSeedsButton bar run={n => queue.mutate(n)} pending={queue.isPending} />;
}
