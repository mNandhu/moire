import React, { useState } from "react";
import { useThumbUrl } from "@/features/images/lib/queries";
import { imageHref } from "@/features/images/lib/imageFilter";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "react-router-dom";
import { MessagesSquare, Shuffle, SlidersHorizontal, Wand2, X, type LucideIcon } from "lucide-react";
import { Badge, Button, Picker, type PickerOption } from "@/components/ui";
import { cn } from "@/lib/cn";
import { fetchRemix, remixKey, useGenerators, useRemix, type Generator, type RemixInfo } from "@/features/generate/lib/generate";
import type { GenerateForm, RemixFix } from "@/features/generate/lib/generateForm";
import { formatTag } from "@/features/tags/lib/tags";
import { loadDraft, markDraftPrivate, saveDraft } from "@/features/generate/lib/generateDraft";
import { readThreads } from "@/features/generate/lib/threadStore";
import { madePrivately } from "@/features/generate/lib/trials";
import { formFromRemix, type SeedChoice } from "@/features/generate/lib/remixForm";
import { generatorFor, InGenerateBadge } from "./InGenerate";
import { useToast } from "@/components/ui/Toasts";
import { TestBadge } from "./TestBadge";
import { FIX_OP } from "@/features/llm/lib/fixOps";
import { useLlmStatus } from "@/features/llm/lib/llmApi";
import { useLocalPref } from "@/hooks/useLocalPref";

/** How Generate is told about a remix made while it is mounted (the viewer
 * can sit over it): router state, read once. */
export type RemixState = {
  remixForm: GenerateForm;
  /** Set: it starts a conversation of its own, the draft left for the page
   * to take. `private`: made from what a private turn left. */
  conversation?: { private: boolean };
};

/** Where a remix opens, as last chosen: Manual, or a new conversation (only
 * while there is a model to talk to). */
function useRemixInto() {
  const { data: status } = useLlmStatus();
  const [chosen, choose] = useLocalPref<"manual" | "conversation">("moire.generate.remixInto", "manual");
  const canChat = !!status?.configured;
  return { canChat, into: canChat && chosen === "conversation" ? "conversation" : "manual", choose } as const;
}

/** Opens Generate on a remix of `image`, in Manual or a new conversation. */
function useOpenRemix() {
  const navigate = useNavigate();
  const { into } = useRemixInto();
  return (form: GenerateForm, image: string, batch: number | undefined) => {
    const secret = madePrivately(readThreads(form), { image, batch });
    if (into === "manual") {
      saveDraft(form);
      markDraftPrivate(secret);
    }
    navigate("/generate", { state: { remixForm: form, ...(into === "conversation" && { conversation: { private: secret } }) } satisfies RemixState });
  };
}

/** The image's workflow as set up in Generate, if it is: for an image Moiré
 * queued, the workflow its batch ran. `exact`: that workflow is the very
 * version that made the image, so the same seed can repeat it (one set up
 * from another version of the family only shares the name). */
function remixWorkflow(generators: Generator[] | undefined, info: RemixInfo) {
  const w = info.workflow;
  const ran = info.batch ? generators?.find((g) => g._id === info.batch!.generator_id) : undefined;
  const sameVersion = w?.workflow_sig ? generatorFor(generators, { sig: w.workflow_sig }) : undefined;
  const gen = ran ?? sameVersion ?? (w?.family ? generatorFor(generators, { family: w.family }) : undefined);
  return { gen, exact: !!gen && (gen === ran || gen === sameVersion) };
}

/** Where a remix of the image runs: its own workflow when set up and
 * ready, else the built-in. `own`, it runs on its own workflow; `exact`, as
 * `remixWorkflow` says. Undefined while the workflows load. */
export function remixTarget(generators: Generator[] | undefined, info: RemixInfo) {
  const { gen, exact } = remixWorkflow(generators, info);
  const target = gen?.ready ? gen : generators?.find((g) => g.kind === "builtin");
  return target && { target, own: target === gen, exact };
}

function useRemixWorkflow(info: RemixInfo) {
  const { data: generators } = useGenerators();
  return { generators, ...remixWorkflow(generators, info) };
}

/** Starts a remix of `imageId` on its own workflow (else the built-in) from
 * outside the Remix button, with `edit` applied to the draft first: the same
 * seed where that repeats the image, so the edit is the only change. `null`
 * until the image's workflow is known. */
export function useStartRemix(imageId: string) {
  const open = useOpenRemix();
  const qc = useQueryClient();
  const toast = useToast();
  const { data: info } = useRemix(imageId);
  const { data: generators } = useGenerators();
  const remix = info && remixTarget(generators, info);
  if (!remix) return null;
  const { target, own, exact } = remix;
  return async (edit: (f: GenerateForm) => GenerateForm) => {
    try {
      const doc = await qc.fetchQuery({ queryKey: remixKey(imageId, true), queryFn: () => fetchRemix(imageId) });
      const form = edit(formFromRemix(doc, target, own && exact ? "same" : "new", loadDraft(), own));
      open(form, imageId, doc.batch?.id);
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't read this image", "error");
    }
  };
}

/** The viewer's Workflow line: the workflow's name, In Generate, and Use /
 * Set up this workflow. */
export function WorkflowLine({ info, imageId }: { info: RemixInfo; imageId: string }) {
  const { generators, gen } = useRemixWorkflow(info);
  const w = info.workflow!;
  const name = gen?.name ?? w.family_name ?? w.file_name ?? "Unnamed workflow";
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="text-xs font-medium text-muted">Workflow</span>
      <span className="min-w-0 truncate text-neutral-100">
        {name}
      </span>
      {w.family && <InGenerateBadge generators={generators} family={w.family} />}
      <Link
        to={gen ? `/generate?workflow=${encodeURIComponent(gen._id)}` : `/generate/workflows/new?image=${encodeURIComponent(imageId)}`}
        className="ml-auto inline-flex shrink-0 items-center gap-1 text-xs text-brand-300 hover:text-brand-200"
      >
        <Wand2 size={12} /> {gen ? "Use this workflow" : "Set up this workflow"}
      </Link>
    </div>
  );
}

/** A small either / or under the Remix list. */
function Switch<T extends string>({ label, value, onChange, options }: {
  label: string;
  value: T;
  onChange: (v: T) => void;
  options: readonly { value: T; label: string; Icon?: LucideIcon }[];
}) {
  return (
    <div className="flex items-center gap-2.5 px-2 py-1">
      <span className="w-12 shrink-0 text-xs font-medium text-muted">{label}</span>
      <div role="radiogroup" aria-label={label} className="inline-flex gap-0.5 rounded-lg border border-line bg-canvas p-0.5">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={value === o.value}
            onClick={() => onChange(o.value)}
            className={cn(
              "inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs",
              value === o.value ? "bg-raised text-neutral-50" : "text-muted hover:text-neutral-100",
            )}
          >
            {o.Icon && <o.Icon size={13} />}
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const SEEDS = [{ value: "same", label: "Same" }, { value: "new", label: "New" }] as const;
const PLACES = [
  { value: "manual", label: "Manual", Icon: SlidersHorizontal },
  { value: "conversation", label: "Conversation", Icon: MessagesSquare },
] as const;

/**
 * Remix: start Generate from this image with any workflow, searchable. Its
 * own workflow (if set up) leads, then the others, Built-in last. Same /
 * New seed applies to its own workflow; another one starts on a new seed.
 * With a model set up, it opens in Manual or a new conversation, as last
 * chosen.
 * The full read (prompt split, settings checked) happens on the pick.
 */
export function RemixButton({ info, words }: {
  info: RemixInfo;
  /** On its word (a tight row drops it, keeping the icon). */
  words?: string;
}) {
  const open = useOpenRemix();
  const qc = useQueryClient();
  const toast = useToast();
  const { canChat, into, choose } = useRemixInto();
  const { generators, gen, exact } = useRemixWorkflow(info);
  // The same seed only repeats the image on the workflow version that made it.
  const [seed, setSeed] = useState<SeedChoice | null>(null);
  const seedChoice: SeedChoice = seed ?? (exact && gen?.ready ? "same" : "new");
  const builtin = generators?.find((g) => g.kind === "builtin");
  const own = gen;
  const go = async (target: Generator) => {
    const mine = target === own;
    try {
      const doc = await qc.fetchQuery({ queryKey: remixKey(info.image_id, true), queryFn: () => fetchRemix(info.image_id) });
      const form = formFromRemix(doc, target, mine ? seedChoice : "new", loadDraft(), mine);
      open(form, info.image_id, doc.batch?.id);
      if (doc.prompt_from === "ai_tags") {
        toast.push("This image has no prompt. Remix used AI Tags");
      }
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't read this image", "error");
    }
  };
  if (!builtin || !generators) return null;
  const others = generators.filter((g) => g.kind !== "builtin" && g !== own);
  const ordered = [...(own ? [own] : []), ...others, ...(own === builtin ? [] : [builtin])];
  const label = (
    <>
      <Shuffle size={13} /> <span className={words}>Remix</span>
    </>
  );
  // Built-in alone, and only Manual to open: nothing to choose.
  if (ordered.length === 1 && !own && !canChat) {
    return (
      <Button size="sm" variant="primary" className="mx-0.5 px-2" aria-label="Remix" onClick={() => void go(builtin)}>
        {label}
      </Button>
    );
  }
  const options: PickerOption[] = ordered.map((g) => ({
    value: g._id,
    label: g.name,
    group: own ? (g === own ? "This image's workflow" : "Other workflows") : undefined,
    // Only a workflow that can't run yet says why.
    hint: g.ready ? undefined : <TestBadge gen={g} />,
  }));
  return (
    <Picker
      value=""
      options={options}
      onChange={(id) => {
        const target = ordered.find((g) => g._id === id);
        if (target) void go(target);
      }}
      aria-label="Remix with"
      searchable
      portal
      checks={false}
      align="right"
      trigger={() => (
        <span className="mx-0.5 inline-flex h-8 items-center gap-1.5 rounded-lg border border-transparent bg-brand-600 px-2 text-xs font-medium text-white hover:bg-brand-500">
          {label}
        </span>
      )}
      footer={(own || canChat) && <>
        {own && <Switch label="Seed" value={seedChoice} onChange={setSeed} options={SEEDS} />}
        {canChat && <Switch label="Open in" value={into} onChange={choose} options={PLACES} />}
      </>}
    />
  );
}

/** Generate's "Remixing an image" strip, until cleared. */
export function RemixStrip({
  remix,
  seed,
  onClear,
}: {
  remix: NonNullable<GenerateForm["remix"]>;
  /** The form's seed now: the badge follows edits to it. */
  seed: GenerateForm["seed"];
  onClear: () => void;
}) {
  const to = imageHref(remix.image);
  const thumb = useThumbUrl(remix.image);
  const same = seed.mode === "fixed" && seed.value != null && seed.value === remix.seed;
  return (
    <div className="flex items-center gap-3 rounded-xl border border-brand-600/60 bg-surface px-3 py-2">
      {thumb ? (
        <img src={thumb} alt="" className="h-11 w-8 shrink-0 rounded-md object-cover" />
      ) : (
        <span className="h-11 w-8 shrink-0 rounded-md bg-raised" />
      )}
      <span className="text-sm text-neutral-50">Remixing an image</span>
      <Badge tone="neutral">
        {same ? `Same seed ${remix.seed}` : seed.mode === "fixed" && seed.value != null ? `Seed ${seed.value}` : "New seed"}
      </Badge>
      <Link to={to} className="text-sm text-brand-300 hover:text-brand-200">
        Open it
      </Link>
      {remix.fixes?.length ? <RemixFixes fixes={remix.fixes} /> : null}
      <Button size="sm" variant="ghost" className="ml-auto" onClick={onClear}>
        <X size={14} /> Clear
      </Button>
    </div>
  );
}

/** The LLM's fixes the user chose to try in this remix, as applied. */
function RemixFixes({ fixes }: { fixes: RemixFix[] }) {
  return (
    <ul aria-label="Fixes tried" className="flex min-w-0 flex-wrap items-center gap-1">
      {fixes.map((f) => (
        <li
          key={`${f.where}:${f.tag}`}
          aria-label={`${FIX_OP[f.op].done}${f.where === "negative" ? " in the negative" : ""}: ${formatTag(f.tag)}`}
          className={cn(
            "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-xs",
            f.where === "negative" ? "bg-red-950/50 text-red-200" : "bg-raised text-neutral-100",
          )}
        >
          {React.createElement(FIX_OP[f.op].Icon, { size: 11 })}
          {formatTag(f.tag)}
        </li>
      ))}
    </ul>
  );
}
