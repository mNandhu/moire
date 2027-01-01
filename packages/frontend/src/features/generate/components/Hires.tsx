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

/** Hires of an image: a click draws it again larger the way the last one of
 * its base model was; the arrow beside it, another way. With no workflow that
 * suits it (another base model's, or nothing says how it was made), a click
 * asks for one. */
export function ImageHires({ info }: { info: RemixInfo }) {
  const { data: options } = useQuery({
    queryKey: hiresKey(info.image_id),
    queryFn: ({ signal }) => fetchHires(info.image_id, signal),
    // No ComfyUI, or a size nobody knows: asking again changes nothing.
    retry: false,
  });
  return options ? <HiresButton key={info.image_id} info={info} options={options} /> : null;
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
  // This image's alone, as the model is; the kept one is where the next starts.
  const [picked, setPicked] = useState<string>();
  const choice = choiceFor(options, kept[baseKey(options)], picked);
  const choose = (patch: Partial<HiresChoice>) => setKept((all) => ({ ...all, [baseKey(options)]: { ...choice, ...patch } }));
  // The image's own unless another is picked here: never carried to the next.
  const [model, setModel] = useState<string | null>(null);
  const workflow = options.workflows.find((w) => w._id === choice.workflow);
  const runs = workflow?.picks_checkpoint ? (model ?? workflow.checkpoint) : null;
  const other = runs !== options.checkpoint ? runs : null;
  const able = !!workflow && (!workflow.picks_checkpoint || !!runs || workflow.suits);
  const queue = useMutation({
    mutationFn: async () => {
      const secret = await madeInPrivate(loadDraft(), info);
      return askToSend((confirmed) => makeHires({
        image_id: info.image_id,
        scale: choice.scale,
        denoise: choice.denoise,
        generator_id: workflow!._id,
        checkpoint: model,
        private: secret,
        confirmed,
      }));
    },
    onSuccess: (batch) => {
      invalidateQueue(qc);
      toast.push(options.prompt_from === "ai_tags" ? "Hires queued, prompted with its AI tags" : "Hires queued", {
        type: "success",
        action: { label: "Open batch", onClick: () => navigate(`/generations/${batch._id}`) },
      });
    },
    onError: (e) => {
      if (!(e instanceof NotSent)) toast.push(errorText(e), "error");
    },
  });
  const scales = scalesFor(options);
  const mixed = options.workflows.some((w) => w.suits) && options.workflows.some((w) => !w.suits);
  if (!scales.length) return null;
  if (!options.workflows.length) {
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
      <Tooltip bubble content={!able ? `Choose a ${workflow ? "model" : "workflow"} for this image` : hiresText(choice, workflow.suits ? other && nameOf("checkpoint", other) : workflow.name)}>
        <Button size="sm" variant="ghost" className="px-0" pending={queue.isPending} onClick={() => (able ? queue.mutate() : setOpen(true))}>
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
        {(options.workflows.length > 1 || !options.workflows[0].suits) && (
          <Row label="Workflow" help="What runs the pass. One with an image input gets this image there. The image's own workflow, without one, is rewired: the image is scaled (Lanczos) and VAE encoded in place of the empty latent, and whatever follows the first sampler, such as a face detailer, is left out. Under Others, this image's prompt goes along, but not LoRAs made for another base model.">
            <Picker aria-label="Workflow" className="min-w-0 flex-1" placeholder="Choose a workflow" value={workflow?._id ?? ""}
              onChange={(id) => { setPicked(id); setModel(null); choose({ workflow: id }); }}
              options={options.workflows.map((w) => ({ value: w._id, label: w.name, group: mixed ? (w.suits ? "For this image" : "Others") : undefined }))} />
          </Row>
        )}
        {workflow?.picks_checkpoint && workflow.checkpoints.length > (workflow.checkpoint ? 1 : 0) && (
          <Row label="Model" help="The checkpoint that samples the larger image. Another than the one it was made with pulls it towards that model's style, more so at a higher denoise.">
            <Picker aria-label="Model" className="min-w-0 flex-1" searchable placeholder="Choose a model" value={runs ?? ""} onChange={setModel}
              options={workflow.checkpoints.map((c) => ({ value: c, label: nameOf("checkpoint", c), hint: c === options.checkpoint ? "This image's" : undefined }))} />
          </Row>
        )}
        <Button size="sm" variant="primary" className="w-full" disabled={!able} pending={queue.isPending}
          // Closed first: it would lie over the question about sending.
          onClick={() => { setOpen(false); queue.mutate(); }}>
          Queue at {sizeAt(options, choice.scale)}
        </Button>
      </Popover>
    </div>
  );
}
