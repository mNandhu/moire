import { useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, ImageUpscale } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Button, Picker } from "@/components/ui";
import { FieldHelp } from "@/components/ui/FieldHelp";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { useToast } from "@/components/ui/Toasts";
import { Tooltip } from "@/components/ui/Tooltip";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { useLocalPref } from "@/hooks/useLocalPref";
import { errorText } from "@/lib/api";
import { NotSent, useAskToSend } from "../hooks/useAskToSend";
import { fetchHires, hiresKey, invalidateQueue, makeHires, type HiresOptions, type RemixInfo } from "../lib/generate";
import { loadDraft } from "../lib/generateDraft";
import { baseKey, choiceFor, hiresText, parseChoices, scalesFor, sizeAt, DENOISES, type HiresChoice } from "../lib/hires";
import { madeInPrivate } from "../lib/madeInPrivate";

const NONE: Record<string, HiresChoice> = {};
const KEPT = { parse: parseChoices };

function Row({ label, help, children }: { label: string; help: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="flex w-[4.75rem] shrink-0 items-center gap-1 text-xs font-medium text-muted">{label}<FieldHelp label={label} text={help} /></span>
      {children}
    </div>
  );
}

/** Hires of an image Moiré queued: a click draws it again larger the way the
 * last one of its base model was; the arrow beside it, another way. */
export function ImageHires({ info }: { info: RemixInfo }) {
  const made = !!info.batch && !info.batch.inputs.test;
  const { data: options } = useQuery({
    queryKey: hiresKey(info.image_id),
    queryFn: ({ signal }) => fetchHires(info.image_id, signal),
    enabled: made,
  });
  return made && options ? <HiresButton key={info.image_id} info={info} options={options} /> : null;
}

function HiresButton({ info, options }: { info: RemixInfo; options: HiresOptions }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const nameOf = useModelName();
  const askToSend = useAskToSend();
  const anchor = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [kept, setKept] = useLocalPref("moire.generate.hires", NONE, KEPT);
  const choice = choiceFor(options, kept[baseKey(options)]);
  const choose = (patch: Partial<HiresChoice>) => setKept((all) => ({ ...all, [baseKey(options)]: { ...choice, ...patch } }));
  // The image's own unless another is picked here: never carried to the next.
  const [model, setModel] = useState<string | null>(null);
  const workflow = options.workflows.find((w) => w._id === choice.workflow);
  const other = workflow?.picks_checkpoint && model !== options.checkpoint ? model : null;
  const queue = useMutation({
    mutationFn: async () => {
      const secret = await madeInPrivate(loadDraft(), info);
      return askToSend((confirmed) => makeHires({
        image_id: info.image_id,
        scale: choice.scale,
        denoise: choice.denoise,
        generator_id: workflow!._id,
        checkpoint: other,
        private: secret,
        confirmed,
      }));
    },
    onSuccess: (batch) => {
      invalidateQueue(qc);
      toast.push("Hires queued", {
        type: "success",
        action: { label: "Open batch", onClick: () => navigate(`/generations/${batch._id}`) },
      });
    },
    onError: (e) => {
      if (!(e instanceof NotSent)) toast.push(errorText(e), "error");
    },
  });
  const scales = scalesFor(options);
  if (!scales.length) return null;
  if (!workflow) {
    return (
      <Tooltip content={`Set up a workflow${options.base ? ` for ${options.base}` : ""} that starts from an image first`}>
        <Button size="sm" variant="ghost" className="px-0" onClick={() => navigate("/generate/workflows/new")}>
          <ImageUpscale size={13} />Hires
        </Button>
      </Tooltip>
    );
  }
  return (
    <div ref={anchor} role="group" aria-label="Hires" className="flex items-center">
      <Tooltip bubble content={hiresText(choice, other && nameOf("checkpoint", other))}>
        <Button size="sm" variant="ghost" className="px-0" pending={queue.isPending} onClick={() => queue.mutate()}>
          <ImageUpscale size={13} />Hires
        </Button>
      </Tooltip>
      <button type="button" aria-label="Hires options" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(!open)}
        className="grid h-8 w-5 place-items-center text-muted hover:text-neutral-100 [@media(pointer:coarse)]:w-8">
        <ChevronDown size={12} />
      </button>
      <Popover anchor={anchor} open={open} onClose={() => setOpen(false)} label="Hires options" end takeFocus className="w-80 space-y-2.5 p-3">
        <Row label="Size" help="Multiplies the width and the height: 2x is four times the pixels. The image is scaled up first, then sampled again at that size.">
          <Segmented label="Size" value={String(choice.scale)} onChange={(v) => choose({ scale: Number(v) })}
            options={scales.map((s) => ({ value: String(s), label: `${s}x` }))} />
        </Row>
        <Row label="Denoise" help="The denoise of the second sampling pass: how far the scaled image is noised before it is sampled again. 0.35 adds detail and keeps what is there, 0.6 can change faces, hands and small shapes. Every step still runs, so a lower one is no faster.">
          <Segmented label="Denoise" value={String(choice.denoise)} onChange={(v) => choose({ denoise: Number(v) })}
            options={DENOISES.map((d) => ({ value: String(d), label: String(d) }))} />
        </Row>
        {workflow.picks_checkpoint && options.checkpoints.length > (options.checkpoint ? 1 : 0) && (
          <Row label="Model" help="The checkpoint that samples the larger image, from this image's base model. Another one than its own pulls it towards that model's style, more so at a higher denoise.">
            <Picker aria-label="Model" className="min-w-0 flex-1" searchable placeholder="Choose a model" value={model ?? options.checkpoint ?? ""} onChange={setModel}
              options={options.checkpoints.map((c) => ({ value: c, label: nameOf("checkpoint", c), hint: c === options.checkpoint ? "This image's" : undefined }))} />
          </Row>
        )}
        {options.workflows.length > 1 && (
          <Row label="Workflow" help="What runs the pass. One with an image input gets this image there. The image's own workflow, without one, is rewired: the image is scaled (Lanczos) and VAE encoded in place of the empty latent, and whatever follows the first sampler, such as a face detailer, is left out.">
            <Picker aria-label="Workflow" className="min-w-0 flex-1" value={workflow._id} onChange={(id) => choose({ workflow: id })}
              options={options.workflows.map((w) => ({ value: w._id, label: w.name }))} />
          </Row>
        )}
        <Button size="sm" variant="primary" className="w-full" pending={queue.isPending}
          // Closed first: it would lie over the question about sending.
          onClick={() => { setOpen(false); queue.mutate(); }}>
          Queue at {sizeAt(options, choice.scale)}
        </Button>
      </Popover>
    </div>
  );
}
