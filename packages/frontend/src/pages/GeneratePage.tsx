import { MODEL_NAMES_KEY, useModelNames } from "@/features/metadata/lib/modelNamesApi";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { NotSent, useAskToSend } from "@/features/generate/hooks/useAskToSend";
import { useLastSeed } from "@/features/generate/hooks/useLastSeed";
import { AssistantProvider } from "@/features/generate/components/AssistantProvider";
import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ImagePlus, MessagesSquare, SlidersHorizontal, Sparkles, Wand2 } from "lucide-react";
import { Conversation } from "@/features/generate/components/Conversation";
import { cn } from "@/lib/cn";
import { Button, ButtonLink, EmptyState, ResizeHandle } from "@/components/ui";
import { MobileNavContext, PageBody, PageHeader } from "@/app/components/PageHeader";
import { bareTagPool } from "@/features/tags/lib/tags";
import { stemOf } from "@/features/metadata/lib/modelNames";
import { ComfyStatusLine } from "@/features/generate/components/ComfyStatusLine";
import { useNarrowPage } from "@/hooks/useNarrowPage";
import { useLocalPref } from "@/hooks/useLocalPref";
import { useMediaQuery } from "@/hooks/useMediaQuery";
import { fromImage, keepSetup, switchMode, type GenerateMode } from "@/features/generate/lib/generateModes";
import { WorkflowPicker } from "@/features/generate/components/WorkflowPicker";
import { useCivitaiOn } from "@/features/civitai/lib/civitai";
import { FromCivitai } from "@/features/civitai/components/FromCivitai";
import { savedVersion } from "@/features/metadata/lib/modelNames";
import { usePicked } from "@/features/civitai/hooks/usePicked";
import { DownloadDialog } from "@/features/generate/components/DownloadDialog";
import { awaitedFiles, planDownloads, type AskedDownload, type DownloadPlan } from "@/features/generate/lib/downloads";
import { StartStage } from "@/features/generate/components/StartImage";
import { RemixStrip, type RemixState } from "@/features/generate/components/Remix";
import { blockedReason, countModeOf, defaultBatchSize, forWorkflow, ownCheckpoint, runBarOf } from "@/features/generate/lib/generatorRunBar";
import { useCharacters } from "@/features/characters/lib/queries";
import { useNextEstimate } from "@/features/generate/components/NextBatch";
import { CalibrationHost } from "@/features/generate/components/Calibration";
import { CalibrationHere } from "@/features/generate/components/CalibrationHere";
import type { Picked } from "@/features/generate/components/RunCard";
import { withPicked } from "@/features/generate/lib/runs";
import { runHref } from "@/features/generate/lib/runHref";
import { QueueDeck } from "@/features/generate/components/QueueDeck";
import { DockedPin } from "@/features/compare/components/DockedPin";
import { keepRemixPin } from "@/features/compare/lib/pin";
import { OutputFeed } from "@/features/generate/components/OutputFeed";
import type { HeldLoras } from "@/features/generate/components/StyleLayer";
import { StyleRow } from "@/features/generate/components/StyleRow";
import { changesOf, draftOfForm, inStyle, leaveStyle, stylePresets, updateFrom } from "@/features/generate/lib/styles";
import { ModelLayers, PositiveLayers, type InspectorPart } from "@/features/generate/components/PositiveLayers";
import { RunBar, RunButton } from "@/features/generate/components/RunBar";
import { autoBatchName } from "@/features/generate/lib/batchName";
import {
  MODELS_KEY,
  OUTFITS_KEY,
  RejectedError,
  invalidateQueue,
  queueBatch,
  recipeKey,
  refreshModels,
  useComfyModels,
  useComfySettings,
  fetchDefaultOutfit,
  DEFAULT_OUTFIT,
  DEFAULT_OUTFIT_NAME,
  useComfyStatus,
  useGenerators,
  useLoraPresets,
  useStyles,
  updateStyle,
  keepStyle,
  STYLES_KEY,
  type Style,
  usePresets,
  useRecipes,
  type Batch,
  type CharacterInput,
  type GenRequest,
  type NodeError,
  type Recipe,
} from "@/features/generate/lib/generate";
import { nameWords, onLoras, previewText, toParts, toEstimateBody, toQueueBody, type GenerateForm } from "@/features/generate/lib/generateForm";
import { draftIsPrivate, loadDraft, markDraftPrivate, rekeyCast, rekeyModels } from "@/features/generate/lib/generateDraft";
import { sentLora, switchCheckpoint } from "@/features/generate/lib/baseModels";
import { useFollowDefaults, useModelBook } from "@/features/generate/hooks/useModelBook";
import { settleFresh, switchWorkflow } from "@/features/generate/lib/composerEdits";
import { boardLayersOf } from "@/features/generate/lib/boardLayers";
import { useFreshModels } from "@/features/generate/hooks/useFreshModels";
import { rejectedFields } from "@/features/generate/lib/sampling";
import { checkCountTags, countRanges, expectedTags, fixCountTags, followCast, type Kind } from "@/features/tags/lib/countTags";
import { countText, type CountMode } from "@/features/generate/lib/requests";
import { PromptInput, type PromptFlash } from "@/features/generate/components/PromptInput";
import { characterPageQuery, useTagAggregate } from "@/features/tags/lib/queries";
import { characterColours, displayName, mixColours } from "@/features/characters/lib/character";
import { useAmbientTint } from "@/lib/ambient";
import { characterInput, characterTags } from "@/features/generate/lib/recipe";
import { outfitInput, pickOf, wornTags, type OutfitPick } from "@/features/characters/lib/outfit";
import { useDocumentTitle } from "@/hooks/useDocumentTitle";
import { useToast } from "@/components/ui/Toasts";
import { TakeOutputContext } from "@/features/generate/lib/takeOutput";
import { partsText, takeParts, type TakePart } from "@/features/generate/lib/takeRecipe";
import { formFromBatch } from "@/features/generate/lib/remixForm";
import { batchMadePrivately } from "@/features/generate/lib/trials";
import { readThreads } from "@/features/generate/lib/threadStore";
import { useUndoHistory } from "@/features/generate/hooks/useUndoHistory";
import { useHotkeys } from "@/hooks/useHotkeys";
import { undoKey } from "@/lib/undoKey";
import { dropFuture, emptyTimeline, pushStep, takeRedo, takeUndo, type Timeline, type UndoAction } from "@/features/generate/lib/undoTimeline";
import { UndoActionContext } from "@/features/generate/lib/undoActions";
import { inDialog, isTextEntry } from "@/lib/dom";
import { GENERATE } from "@/lib/shortcuts";

const NO_STRINGS: string[] = [];

/** "Eula", "Eula and Furina", "Eula, Furina and Zhongli". */
function andList(names: readonly string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

const castOf = (f: GenerateForm) => f.characters.join("\n");

export default function GeneratePage() {
  useDocumentTitle("Generate");
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const { data: status } = useComfyStatus();
  const { data: settings } = useComfySettings();
  const { data: models, isError: noModels } = useComfyModels();
  const { data: generators } = useGenerators();
  const { data: savedPresets } = usePresets();
  const { data: styles } = useStyles();
  // A style's words are read as the prefix they stand in for.
  const presets = useMemo(() => savedPresets && [...savedPresets, ...stylePresets(styles)], [savedPresets, styles]);
  const { data: loraPresets } = useLoraPresets();
  const { data: tagAgg } = useTagAggregate({ includePrompt: true });
  const [form, setForm] = useState<GenerateForm>(() => loadDraft());
  const [rejected, setRejected] = useState<NodeError[] | null>(null);
  // The "+" between layers asked for another character: the Character layer
  // shows a row with its picker open.
  const [addingCharacter, setAddingCharacter] = useState(false);
  const set = <K extends keyof GenerateForm>(k: K, v: GenerateForm[K]) => setForm((f) => ({ ...f, [k]: v }));
  // Ctrl/Cmd+Z takes back a change to the form (a tag taken out, a layer
  // removed); a text field keeps its own. What the page fills in on its
  // own (the first checkpoint, a new character's outfit) is marked quiet
  // where it's made, and folds into the step before it.
  // Ctrl+Z's order: the form's steps and actions outside it (rejecting an
  // image in the output column), whichever came last first.
  const timeline = useRef<Timeline>(emptyTimeline());
  // Characters picked under another of their names, and the page key their
  // recipe answered with (see the rename below). Undo and redo go through
  // it too, so a step back never brings the old name back.
  const aliases = useRef(new Map<string, string>());
  // How many changes the user has made: whether a note's Undo is still theirs.
  const edits = useRef(0);
  const history = useUndoHistory(form, setForm, {
    restore: (f) => rekeyCast(f.fresh.length ? { ...f, fresh: [] } : f, (tag) => aliases.current.get(tag) ?? tag),
    onChange: (newStep) => {
      edits.current++;
      timeline.current = newStep ? pushStep(timeline.current, { kind: "form" }) : dropFuture(timeline.current);
    },
  });
  const pushAction = useCallback((action: UndoAction) => {
    timeline.current = pushStep(timeline.current, { kind: "action", action });
  }, []);
  const step = (dir: "undo" | "redo") => {
    for (;;) {
      const r = (dir === "undo" ? takeUndo : takeRedo)(timeline.current);
      if (!r) return;
      timeline.current = r.t;
      if (r.step.kind === "action") {
        void (dir === "undo" ? r.step.action.undo() : r.step.action.redo());
        return;
      }
      if (dir === "undo" ? history.undo() : history.redo()) return;
      // The form forgot that step (reset, or past its limit): drop it, go on.
      const { past, future } = timeline.current;
      timeline.current = dir === "undo" ? { past, future: future.slice(0, -1) } : { past: past.slice(0, -1), future };
    }
  };
  // Characters just picked (here or from a character page) start wearing
  // what Settings says: none unless set to their usual clothes. A remix
  // or a replayed batch brings its own and marks none.
  const startAs = settings?.new_character_outfit;
  // Fresh characters whose Default is being asked for: asked once, though
  // the effect runs again on every change to the fresh list.
  const asking = useRef(new Set<string>());
  useEffect(() => {
    if (!form.fresh.length || !startAs) return;
    // A late answer for a tag no longer fresh changes nothing; one renamed
    // meanwhile settles under its new name.
    const settle = (tag: string, pick: OutfitPick | null) => {
      asking.current.delete(tag);
      history.setQuietly((f) => settleFresh(f, aliases.current.get(tag) ?? tag, pick));
    };
    for (const tag of form.fresh) {
      if (startAs !== "default") {
        settle(tag, null);
        continue;
      }
      // Already asked, under this name or the one it was renamed from.
      if (asking.current.has(tag) || [...asking.current].some((t) => aliases.current.get(t) === tag)) continue;
      asking.current.add(tag);
      // Its own request, not the picker's query: that one's observer
      // unmounting cancels a fetch shared through the query cache.
      void fetchDefaultOutfit(tag)
        .then((o) => settle(tag, o.tags.length ? pickOf(o) : null))
        .catch(() => settle(tag, null));
    }
  }, [form.fresh, startAs, history]);

  // Whether the draft came of a private turn: Conversation says while it
  // shows, and Manual goes on with the same draft. Both are stored by
  // Conversation, with the conversation they are of (`useThreads`).
  const [secret, setSecret] = useState(draftIsPrivate);
  // A remix made from the viewer while this page sat under it: the page
  // stayed mounted, so the draft it saved isn't read again.
  const location = useLocation();
  const remix = location.state as RemixState | null;
  // One for a new conversation is Conversation's to start.
  const remixed = remix?.conversation ? undefined : remix?.remixForm;
  const forChat = useMemo(() => remix?.remixForm && remix.conversation && { form: remix.remixForm, private: remix.conversation.private }, [remix]);
  // A cast that came with its prompt (a recipe taken whole): its count tags
  // are as they were written, not to follow the characters.
  const cameWith = useRef<string | null>(null);
  useEffect(() => {
    if (!remixed) return;
    cameWith.current = castOf(remixed);
    // A new start: nothing before it to undo to, the column's steps included.
    history.quietly();
    history.reset();
    timeline.current = emptyTimeline();
    setForm(remixed);
    setSecret(draftIsPrivate());
    navigate(".", { replace: true, state: null });
  }, [remixed, navigate, history]);
  // The original kept on screen goes with the remix, however it ends: cleared,
  // or another recipe in its place, here or from another page. Not while one
  // is on its way in, pinned before the draft is its.
  const original = form.remix?.image;
  const arriving = !!remix?.remixForm;
  useEffect(() => {
    if (!arriving) keepRemixPin(original);
  }, [original, arriving]);

  // The chosen workflow; one that is gone falls back to the built-in.
  const gen = generators?.find((g) => g._id === form.workflow) ?? generators?.[0];
  const bar = runBarOf(gen);
  // ?workflow=<id> (Use this workflow): choose it once the list has it.
  const [params, setParams] = useSearchParams();
  // Writing in the form: on a phone the keyboard is up, and a pinned Queue
  // bar would ride above it, over the field being typed in.
  const [writing, setWriting] = useState(false);
  const asked = params.get("workflow");
  const checkpoints = models?.checkpoints ?? NO_STRINGS;
  const known = useModelBook(gen, form.checkpoint);
  const { book, base } = known;
  const modelsKnown = known.ready && (!!models || noModels);
  const inConversation = params.get("mode") === "conversation";
  /** The draft set up as it last was from text or from an image. */
  const moveTo = (side: "text" | "image", to?: string) => {
    const all = generators ?? [];
    const setups = keepSetup(form, all);
    setForm((f) => switchMode(f, side, all, setups, checkpoints, book, to));
  };
  // The mode switched to, until the draft is moved there: what there is to
  // run, and what suits the checkpoint, may still be on its way.
  const [bound, setBound] = useState<"text" | "image" | null>(null);
  useEffect(() => {
    if (!bound || !generators || !known.ready) return;
    setBound(null);
    if ((bound === "image") !== fromImage(form, generators)) moveTo(bound);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bound, generators, known.ready]);
  const chooseWorkflow = (id: string) => {
    const next = generators?.find((g) => g._id === id);
    setForm((f) => switchWorkflow(f, id, next, checkpoints, book));
  };
  // Until the user picks one: the workflow's own checkpoint, else the first
  // installed that it runs, on its defaults (waited for).
  const startCheckpoint = gen && known.ready ? (ownCheckpoint(gen, checkpoints) ?? known.fitting(checkpoints)[0] ?? checkpoints[0]) : undefined;
  useEffect(() => {
    if (!form.checkpoint && startCheckpoint) history.setQuietly((f) => switchCheckpoint(f, startCheckpoint, book));
  }, [startCheckpoint, form.checkpoint, history, book]);
  useFollowDefaults(form.checkpoint, book, history.setQuietly);

  useEffect(() => {
    // With what says which checkpoint it runs, and on what.
    if (!asked || !generators?.some((g) => g._id === asked) || !modelsKnown) return;
    const needs = generators.find((g) => g._id === asked)!.starts === "needs";
    // It says what it starts from, so it picks the mode too.
    if (!inConversation && needs !== fromImage(form, generators)) moveTo(needs ? "image" : "text", asked);
    else if (asked !== form.workflow) chooseWorkflow(asked);
    setParams((p) => {
      p.delete("workflow");
      return p;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, generators, modelsKnown]);

  const style = styles?.find((s) => s._id === form.style);
  const reading = { gen, presets, loraPresets };
  const styled = { generators: generators ?? [], models, book };
  /** The draft in a style. `saved`: one just saved of it, so nothing to take back. */
  const wearStyle = (s: Style, how?: "saved") => {
    const { form: next, to } = inStyle(form, s, { ...styled, last: style, kept: !!how });
    if (how) {
      setForm(next);
      toast.push(`Saved ${s.name}`, "success");
    } else putIn(next, to ? `Using ${s.name} on ${to.name}` : `Using ${s.name}`);
  };
  const updating = useMutation({
    mutationFn: (s: Style) => updateStyle(s._id, updateFrom(form, s, reading)),
    onSuccess: (s, was) => {
      keepStyle(qc, s);
      void qc.invalidateQueries({ queryKey: STYLES_KEY });
      history.setQuietly((f) => (f.style === s._id ? inStyle(f, s, { ...styled, last: was, kept: true }).form : f));
      const { checkpoint, loras, words, negative, sampling, workflow } = was;
      toast.push(`Updated ${s.name}`, {
        type: "success",
        action: {
          label: "Undo",
          onClick: () => void updateStyle(s._id, { checkpoint, loras, words, negative, sampling, workflow })
            .then(() => qc.invalidateQueries({ queryKey: STYLES_KEY }), (e: Error) => toast.push(e.message, "error")),
        },
      });
    },
    onError: (e) => toast.push(e.message, "error"),
  });
  // ?style=<id> (a style's Use in Generate), as ?workflow= above.
  const askedStyle = params.get("style");
  useEffect(() => {
    if (!askedStyle || !styles || !generators || !modelsKnown) return;
    const s = styles.find((x) => x._id === askedStyle);
    if (s) wearStyle(s);
    else toast.push("That style is gone", "error");
    setParams((p) => {
      p.delete("style");
      return p;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askedStyle, styles, generators, modelsKnown]);

  const pool = useMemo(() => bareTagPool(tagAgg ?? []), [tagAgg]);
  const usage = useMemo(() => new Map((models?.matching ?? []).map((m) => [m.stem, m.images])), [models]);
  // What ComfyUI no longer has would be turned down: said before it is queued,
  // and asked for again, as it may just have been put back.
  const civitai = useCivitaiOn();
  // One picked on CivitAI is on its way, not lost: ComfyUI downloads it once
  // the batch is queued. A conversation's own drafts can't ask that.
  const gone = (file: string) => !civitai || savedVersion(file) == null;
  const lost = (file: string) => inConversation || gone(file);
  // An empty list may only not have been read; a ComfyUI that has none yet
  // still downloads the one picked.
  const listed = checkpoints.length > 0 || (!!models && !!status?.connected && !!form.checkpoint && !lost(form.checkpoint));
  const noCheckpoint = bar.checkpoint && !!form.checkpoint && listed && !checkpoints.includes(form.checkpoint);
  const noLoras = bar.loras && models ? onLoras(form).filter((l) => !models.loras.includes(l.name)) : [];
  const absent = noCheckpoint && lost(form.checkpoint!) ? "Checkpoint" : noLoras.some((l) => lost(l.name)) ? "LoRA" : null;
  useFreshModels(noCheckpoint || noLoras.length > 0);
  const refused = useMemo(() => rejectedFields(rejected ?? []), [rejected]);
  const flagged = {
    ...refused,
    checkpoint: refused.checkpoint || (noCheckpoint && gone(form.checkpoint!)),
    loras: new Set([...refused.loras, ...noLoras.flatMap((l) => (gone(l.name) ? [l.name] : []))]),
  };
  const { data: everyone } = useCharacters();
  const nameOf = useModelName();
  // A model file renamed since the draft was saved.
  const files = useModelNames().data?.renamed;
  useEffect(() => {
    if (files?.length) history.setQuietly((f) => rekeyModels(f, files));
  }, [files, history]);
  const { recipes, missing, failed } = useRecipes(form.characters);
  // A character picked under another of its names (a batch queued before
  // its tag changed) answers under its page key: take that one, or its
  // block never counts as loaded.
  const renamed = JSON.stringify(
    form.characters.flatMap((tag, i) => (recipes[i] && recipes[i].tag !== tag ? [[tag, recipes[i].tag]] : [])),
  );
  useEffect(() => {
    const pairs = JSON.parse(renamed) as [string, string][];
    if (!pairs.length) return;
    for (const [from, to] of pairs) {
      aliases.current.set(from, to);
      // The answer is the page key's recipe too: no second request for it.
      const r = qc.getQueryData<Recipe>(recipeKey(from));
      if (r && qc.getQueryData(recipeKey(to)) === undefined) qc.setQueryData(recipeKey(to), r);
    }
    history.setQuietly((f) => rekeyCast(f, (tag) => aliases.current.get(tag) ?? tag));
  }, [renamed, history, qc]);
  const labels = form.characters.map(
    (tag) => displayName(everyone?.find((c) => c.tag === tag) ?? { tag }).name,
  );
  // Each block as it would be sent; null until its recipe has loaded.
  const inputs = form.characters.map((tag, i) => {
    const r = recipes[i];
    if (!r || r.tag !== tag) return null;
    const input = { ...characterInput(r, labels[i], form.identityOff[tag], sentLora(r, base, book.profiles)), outfit: outfitInput(form.outfits[tag]) };
    // Its LoRA switched off for this batch: sent without it.
    return form.loraOff.includes(tag) ? { ...input, lora: null } : input;
  });
  const characters = inputs.every((c) => c) ? (inputs as CharacterInput[]) : null;
  const oneWorn = form.characters.length === 1 ? form.outfits[form.characters[0]] : undefined;
  const autoName = autoBatchName({
    number: null,
    generator: gen?.name ?? "Built-in",
    extra: nameWords(form),
    character: labels.length ? labels.join(" & ") : null,
    // As the backend names it: one character's outfit, unless an unrenamed Default.
    outfit:
      oneWorn && oneWorn.name && wornTags(oneWorn).length && !(oneWorn.id === DEFAULT_OUTFIT && oneWorn.name === DEFAULT_OUTFIT_NAME)
        ? oneWorn.name
        : null,
  });

  // The page takes the picked characters' colours: one character's own
  // three, else one from each (their colour in the character list).
  const one = form.characters.length === 1 ? form.characters[0] : "";
  const { data: onePage } = useQuery({ ...characterPageQuery(one), enabled: !!one });
  useAmbientTint(
    onePage && one
      ? characterColours(onePage)
      : mixColours(form.characters.map((tag) => {
          const c = everyone?.find((e) => e.tag === tag)?.color;
          return c ? [c] : [];
        })),
  );
  const defaultPerRequest = defaultBatchSize(gen, settings?.builtin_per_request ?? 1);
  // How the backend will split the count, per workflow.
  const countMode: CountMode = countModeOf(gen, form.perRequest, settings?.builtin_per_request ?? 1);
  const setupLink = gen?.kind === "custom" ? { text: "Open its setup", to: `/generate/workflows/${gen._id}` } : undefined;
  const connected = !!status?.connected;

  // Counts presses, so each one starts the "Queued" moment over.
  const [queuedTick, setQueuedTick] = useState(0);
  const [justQueued, setJustQueued] = useState(false);
  useEffect(() => {
    if (!queuedTick) return;
    setJustQueued(true);
    const t = setTimeout(() => setJustQueued(false), 1500);
    return () => clearTimeout(t);
  }, [queuedTick]);
  const parts = toParts(form, presets, loraPresets);
  const awaited = civitai && models && !inConversation
    ? awaitedFiles({
        checkpoint: noCheckpoint ? form.checkpoint : null,
        loras: noLoras.map((l) => l.name),
        text: `${previewText(parts.positive, [])} ${previewText(parts.negative, [])}`,
      }, models)
    : [];
  const versions = usePicked(awaited.map((f) => f.name), NO_STRINGS);
  const download = awaited.length ? [...versions.values()].reduce((n, v) => n + (v?.size ?? 0), 0) : null;
  const queueBody = (f: GenerateForm) => {
    const body = forWorkflow(toQueueBody(f, gen?._id ?? "builtin", characters ?? [], presets, loraPresets), bar);
    return conversation ? { ...body, composer: { ...body.composer, conversation: true } } : body;
  };
  const [lastSeed, noteSeed] = useLastSeed();
  // A conversation shows no starting image, so it sends none.
  const start = !inConversation && gen?.starts ? form.start : null;
  // Drawing over an image: what comes of it shows beside it, so the output
  // column goes and the composer has its room.
  const staged = !!gen && !inConversation && (bound ? bound === "image" : fromImage(form, generators));
  const mode: GenerateMode = inConversation ? "conversation" : staged ? "image" : "manual";
  // The address follows the draft, through an undo too. Not while one is on
  // its way in, or a workflow or style asked for there.
  const astray = !!gen && !inConversation && staged !== (params.get("mode") === "image") && !asked && !askedStyle && !arriving && !bound;
  useEffect(() => {
    if (astray) setParams((p) => {
      if (staged) p.set("mode", "image");
      else p.delete("mode");
      return p;
    }, { replace: true });
  }, [astray, staged, setParams]);
  const askToSend = useAskToSend();
  const queue = useMutation({
    mutationFn: async ({ secret, downloads }: { secret: boolean; downloads?: AskedDownload[] }) => {
      const body = { ...queueBody(form), private: secret, downloads };
      if (!start) return queueBatch(body);
      return askToSend((confirmed) => queueBatch({ ...body, start: { image_id: start.image, denoise: start.denoise, confirmed } }));
    },
    onMutate: () => setRejected(null),
    // No toast: the button says so and the batch glows where it lands in the deck.
    onSuccess: (batch, { downloads }) => {
      noteSeed(batch);
      setPlan(null);
      // The files may go by other names now.
      if (downloads?.length) void qc.invalidateQueries({ queryKey: MODEL_NAMES_KEY });
      setQueuedTick((n) => n + 1);
      history.quietly();
      set("name", null);
      invalidateQueue(qc);
      // A shared outfit just worn joins that character's list.
      if (Object.keys(form.outfits).length) void qc.invalidateQueries({ queryKey: [...OUTFITS_KEY, "list"] });
    },
    onError: (e) => {
      if (e instanceof NotSent) return;
      if (e instanceof RejectedError) {
        setRejected(e.nodeErrors);
        if (!e.nodeErrors.length) toast.push(e.message, "error");
        // Queued from the header: what was refused is said by the settings.
        if (queueAway) queueButton?.scrollIntoView({ block: "center" });
      } else if (!plan) toast.push(e.message, "error");
    },
  });
  // What has to be downloaded first is asked about, once.
  const [plan, setPlan] = useState<DownloadPlan | null>(null);
  const planning = useMutation({
    mutationFn: planDownloads,
    onSuccess: (p) => {
      if (p.items.some((i) => !i.coming)) setPlan(p);
      else queue.mutate({ secret, downloads: p.items.map(({ kind, name }) => ({ kind, name })) });
    },
    onError: (e) => toast.push(e.message, "error"),
  });
  const queueing = queue.isPending || planning.isPending;
  const press = () => {
    if (!awaited.length) return queue.mutate({ secret });
    queue.reset();
    planning.mutate(awaited);
  };
  const refresh = useMutation({
    mutationFn: refreshModels,
    onSuccess: (m) => qc.setQueryData(MODELS_KEY, m),
  });

  // Count tags (1girl, solo...) in the main prompt against the cast, once
  // every picked character's recipe is in.
  const genders =
    recipes.length && form.characters.every((tag, i) => recipes[i]?.tag === tag)
      ? JSON.stringify(recipes.map((r) => r!.gender))
      : null;
  const counts = useMemo(
    () => (genders ? checkCountTags(form.prompt, JSON.parse(genders) as (Kind | null)[]) : null),
    [form.prompt, genders],
  );

  // The cast's count tags (1girl, solo / 1girl, 1boy / 2girls...) follow the
  // picked characters into the prompt, unless the user wrote their own.
  // Null while a recipe is loading or a gender can't be told.
  const castKey =
    form.characters.length === 0
      ? ""
      : genders && !(JSON.parse(genders) as (Kind | null)[]).includes(null)
        ? expectedTags(JSON.parse(genders) as Kind[]).join(",")
        : null;
  const lastCast = useRef<string[] | null>(null);
  const [flash, setFlash] = useState<PromptFlash | null>(null);
  const [boardGlow, setBoardGlow] = useState<number | null>(null);
  // Before paint: the old tags against the new cast would show the check's
  // amber outline for a frame.
  useLayoutEffect(() => {
    if (castKey == null) return;
    const after = castKey ? castKey.split(",") : [];
    const before = lastCast.current;
    lastCast.current = after;
    const asWritten = cameWith.current === castOf(form);
    cameWith.current = null;
    // The page opening on a saved draft isn't a change of cast.
    if (before == null || asWritten) return;
    const was = form.prompt;
    const next = followCast(was, before, after);
    if (next == null) return;
    // It has its own Undo, on the note.
    history.quietly();
    set("prompt", next);
    const undo = () => set("prompt", was);
    // The words lit with a note to undo them, and the Subject box if it's open.
    setBoardGlow(Date.now());
    setFlash({
      key: Date.now(),
      ranges: countRanges(next).filter((r) => after.includes(r.tag)),
      note: (
        <>
          <Sparkles size={13} className="shrink-0 text-brand-300" />
          <span className="min-w-0 flex-1">For {andList(labels)}</span>
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              undo();
              setFlash(null);
            }}
            className="rounded px-1.5 py-0.5 text-brand-200 hover:bg-line"
          >
            Undo
          </button>
        </>
      ),
    });
    // Only a change of cast moves the tags; typing in the prompt doesn't.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [castKey]);

  // Ctrl/Cmd+Enter queues from anywhere on the page, the prompt included;
  // set below, once it's known whether Queue can run.
  const queueKey = useRef<() => void>(() => {});
  // A dialog over the page has the keys to itself.
  useHotkeys(
    [
      {
        ...GENERATE.queue,
        mods: "ctrl",
        match: (e) => e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !inDialog(e.target),
        run: (e) => {
          e.preventDefault();
          queueKey.current();
        },
      },
    ],
    { fields: true },
  );
  useHotkeys([
    {
      ...GENERATE.undo,
      mods: "any",
      // Sliders and checkboxes have no undo of their own; text fields do.
      match: (e) => undoKey(e) != null && !inDialog(e.target) && !isTextEntry(e.target),
      run: (e) => {
        e.preventDefault();
        step(undoKey(e) === "undo" ? "undo" : "redo");
      },
    },
  ], { fields: true });

  // How long the form's batch would take, for the next-batch card.
  const estimate = useNextEstimate(gen?.ready && connected ? { ...toEstimateBody(form, gen._id), ...(start && { start: { image_id: start.image, denoise: start.denoise } }) } : null, {
    busy: !!status?.active.length,
  });

  const openNav = useContext(MobileNavContext);
  const phone = useNarrowPage();
  // Room for the models and settings in a column beside the prompt.
  const roomy = useMediaQuery(`(min-width: ${staged ? 1100 : 1440}px)`);
  // The settings in a column of their own need about 1300px beside the
  // sidebar; with less they are the foot of the first one.
  const [navFolded] = useLocalPref("sidebar:collapsed", false);
  const wide = useMediaQuery(`(min-width: ${(navFolded ? 1440 : 1600) - (staged ? 340 : 0)}px)`);
  // Folded to a strip, the first column leaves them that room anywhere (and
  // has no foot to hold them).
  const [aroundFolded, setAroundFolded] = useLocalPref("moire.generate.aroundFolded", false);
  const four = roomy && (wide || aroundFolded);
  // Dragged widths, in px; none is the layout's own. Held in CSS to what
  // leaves the other columns room, so one picked on a wider screen still fits.
  const [aroundWidth, setAroundWidth] = useLocalPref("moire.generate.aroundWidth", 0);
  const [outputWidth, setOutputWidth] = useLocalPref("moire.generate.outputWidth", 0);
  const split = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const output = useRef<HTMLElement>(null);
  const measureAround = useCallback(() => parseFloat(getComputedStyle(sheet.current!).gridTemplateColumns), []);
  const measureOutput = useCallback(() => output.current!.offsetWidth, []);
  const splitStyle = {
    "--output": outputWidth ? `${outputWidth}px` : roomy ? "max(20rem, 26%)" : "30rem",
    "--split": `minmax(0, 1fr) clamp(16rem, var(--output), calc(100% - 1.25rem - ${!roomy ? "24rem" : !four ? "38rem" : aroundFolded ? "41.25rem" : "56rem"}))`,
  } as React.CSSProperties;
  const sheetStyle = {
    "--around-width": aroundWidth ? `${aroundWidth}px` : four ? "min(28%, 23rem)" : "22rem",
    "--around": aroundFolded && four ? "3.25rem" : `clamp(18rem, var(--around-width), calc(100% - ${four ? "38rem" : "20rem"}))`,
    gridTemplateColumns: `var(--around) minmax(0, 1fr)${four ? " 18rem" : ""}`,
  } as React.CSSProperties;
  // Its Queue button scrolls away over a long board: the header has one then.
  const [queueButton, setQueueButton] = useState<HTMLElement | null>(null);
  const [queueAway, setQueueAway] = useState(false);
  useEffect(() => {
    if (!queueButton) return;
    const seen = new IntersectionObserver(([e]) => setQueueAway(!e.isIntersecting), { rootMargin: "-64px 0px 0px" });
    seen.observe(queueButton);
    return () => {
      seen.disconnect();
      setQueueAway(false);
    };
  }, [queueButton]);
  const conversation = inConversation;
  const setMode = (to: GenerateMode) => {
    if (to === mode) return;
    const next = new URLSearchParams(window.location.search);
    if (to === "manual") next.delete("mode");
    else next.set("mode", to);
    setParams(next, { replace: true });
    // A conversation starts from text too.
    setBound(to === "image" ? "image" : "text");
  };
  const modes = (
    <div className="flex shrink-0 rounded-xl border border-line bg-surface p-0.5">
      {/* Icons on a phone, so the workflow fits on the same row. */}
      {([["manual", "Manual", SlidersHorizontal], ["image", "Image to image", ImagePlus], ["conversation", "Conversation", MessagesSquare]] as const).map(([id, label, Icon]) => (
        <Button key={id} size="sm" variant="ghost" active={mode === id} aria-label={label} className="max-[359px]:px-1.5"
          aria-pressed={mode === id} onClick={() => setMode(id)}>
          <Icon size={16} className="sm:hidden" /><span className="max-sm:hidden">{label}</span>
        </Button>
      ))}
    </div>
  );

  if (!conversation && status && !status.configured) {
    return (
      <>
        <PageHeader title="Generate">{modes}</PageHeader>
        <PageBody>
          <EmptyState
            icon={Wand2}
            title="Connect ComfyUI"
            actions={<ButtonLink to="/settings?section=comfyui" variant="primary">ComfyUI settings</ButtonLink>}
          />
        </PageBody>
      </>
    );
  }

  const positive = previewText(
    parts.positive,
    recipes.flatMap((r) => (r ? [characterTags(r, form.identityOff[r.tag]), wornTags(form.outfits[r.tag])] : [])),
  );
  const negative = previewText(parts.negative, []);
  const countFix = counts?.expected?.length
    ? {
        label: `Use ${counts.expected.join(", ")}`,
        apply: () => set("prompt", fixCountTags(form.prompt, counts.expected!)),
      }
    : null;
  const promptEditor = (
    <PromptInput
      label="Prompt"
      value={form.prompt}
      onChange={(v) => set("prompt", v)}
      suggestions={pool}
      embeddings={models?.embeddings ?? NO_STRINGS}
      rows={conversation ? 3 : roomy && !four ? 9 : 6}
      placeholder="Scene, pose, lighting"
      // The card is already outlined; no focus ring inside it.
      className="text-[15px] leading-relaxed focus-visible:shadow-none"
      marks={counts?.marks}
      fix={countFix}
      flash={flash}
    />
  );
  const boardLayers = boardLayersOf(parts.positive, recipes, everyone, form, setForm);
  // As the backend merges them: characters' LoRAs first, each file once.
  const sentLoras = [...(characters ?? []).flatMap((c) => (c.lora ? [c.lora] : [])), ...onLoras(form)].filter(
    (l, i, all) => all.findIndex((x) => stemOf(x.name) === stemOf(l.name)) === i,
  );
  // A style LoRA a character brings too goes once, at the character's strength.
  const heldLoras: HeldLoras = new Map();
  (characters ?? []).forEach((c, i) => {
    if (c.lora && !heldLoras.has(stemOf(c.lora.name))) heldLoras.set(stemOf(c.lora.name), { by: labels[i], strength: c.lora.strength });
  });
  const ready = !!gen?.ready;
  const blocked = blockedReason({
    connected,
    ready,
    outputLibraryId: settings?.output_library_id,
    picked: form.characters.length,
    loaded: !!characters,
    missing: missing.length,
    failed: failed.length,
    absent,
    noStart: staged && !form.start,
  });
  queueKey.current = () => {
    if (!conversation && !blocked && !queueing) press();
  };

  const takePicked = (values: Picked, checkpoint: string | null) =>
    setForm((f) => withPicked(f, values, bar.checkpoint ? checkpoint : null));

  /** Another draft in this one's place, with a note to take it back. */
  function putIn(next: GenerateForm, note: string) {
    const before = form;
    const taken = edits.current + 1;
    if (castOf(next) !== castOf(form)) cameWith.current = castOf(next);
    setForm(next);
    toast.push(note, {
      action: {
        label: "Undo",
        // Changed since: only an untouched draft is put back.
        onClick: () => {
          // Later changes aren't this note's to take back.
          if (edits.current !== taken) return toast.push("The draft has changed since. Ctrl+Z takes back one change at a time.");
          if (castOf(next) !== castOf(before)) cameWith.current = castOf(before);
          setForm(before);
        },
      },
    });
  }

  /** Parts of an output's recipe into the draft. */
  const takeOutput = (batch: Batch, req: GenRequest, parts: readonly TakePart[]) => {
    const recipe: GenerateForm = { ...formFromBatch(batch.inputs, null, batch.generator._id), seed: { mode: "fixed", value: req.seed } };
    putIn(takeParts(recipe, form, parts), `Using this image's ${partsText(parts)}`);
    // What a private turn made stays private in the next batch.
    if (batchMadePrivately(readThreads(form), batch)) {
      markDraftPrivate(true);
      setSecret(true);
    }
  };

  const sentPreview = (
    <div className="mt-2 space-y-2 font-mono text-xs text-neutral-300 break-words">
      <p>{positive || "(empty)"}</p>
      <p className="text-faint">{negative || "(no negative)"}</p>
      {sentLoras.length > 0 && (
        <p className="text-muted">
          {sentLoras.map((l) => `<lora:${nameOf("lora", l.name)}:${l.strength}>`).join(" ")}
        </p>
      )}
    </div>
  );
  const asSent = (
    <details className="mt-auto border-t border-line px-4 py-2.5 text-sm">
      <summary className="cursor-pointer text-muted">Prompt as sent</summary>
      {sentPreview}
    </details>
  );
  const hasExtras = form.blocks.some(block => block.kind === "text" || block.kind === "preset");
  const modelLayers = (column?: boolean) => (
    <ModelLayers held={heldLoras} column={column} form={form} setForm={setForm} bar={bar} models={models} base={base} usage={usage}
      rejectedLoras={flagged.loras} loraPresets={loraPresets} presets={presets} setupLink={setupLink} />
  );
  const sources = (
    <>
      {form.remix && <RemixStrip remix={form.remix} seed={form.seed} onClear={() => set("remix", null)} />}
      {form.from && <FromCivitai from={form.from} onClear={() => set("from", null)} />}
    </>
  );
  const layers = (part?: InspectorPart) => (
    <>
      {part === "Prompt" && sources}
      {(part !== "Extras" || hasExtras) && <PositiveLayers
        part={part}
        columns={!part && roomy ? { around: four ? null : runBar("foot"), prompt: asSent, settings: four && runBar("column"), folded: aroundFolded, onFold: setAroundFolded } : undefined}
        styleRow={<StyleRow styles={styles} current={style} changes={style ? changesOf(form, style, reading) : NO_STRINGS} models={models}
          draft={() => draftOfForm(form, reading)} onUse={wearStyle} onNone={() => setForm((f) => leaveStyle(f, style, book))}
          onUpdate={updating.mutate} updating={updating.isPending} />}
        modelLayers={modelLayers(!part && roomy)}
        form={form}
        setForm={setForm}
        gen={gen}
        bar={bar}
        presets={presets}
        models={models}
        base={base}
        pool={pool}
        rejected={rejected}
        rejectedLoras={flagged.loras}
        promptEditor={promptEditor}
        onFlash={setFlash}
        boardLayers={boardLayers}
        boardGlow={boardGlow}
        setupLink={setupLink}
        addingCharacter={addingCharacter}
        setAddingCharacter={setAddingCharacter}
      />}
      {!part && !roomy && asSent}
      {part === "Extras" && (
        <section className={hasExtras ? "border-t border-line py-3 text-sm" : "text-sm"}>
          <h4 className="font-medium">Prompt as sent</h4>
          {sentPreview}
        </section>
      )}
    </>
  );

  const run = { blocked, ready, connected, pending: queueing, download, justQueued, onQueue: press, estimate };
  const runBar = (place?: "column" | "foot") => (
    <RunBar
      workflow={!!generators?.length && <WorkflowPicker plain mode={mode} generators={generators} value={gen?._id ?? "builtin"} onChange={chooseWorkflow} />}
      place={place}
      buttonRef={setQueueButton}
      gen={gen}
      bar={bar}
      form={form}
      setForm={setForm}
      models={models}
      flagged={flagged}
      awaited={awaited.some((f) => f.kind === "checkpoint")}
      setupLink={setupLink}
      countMode={countMode}
      defaultPerRequest={defaultPerRequest}
      lastSeed={lastSeed}
      autoName={autoName}
      rejected={rejected}
      onRefresh={() => refresh.mutate()}
      refreshing={refresh.isPending}
      onDismissRejected={() => setRejected(null)}
      writing={writing}
      run={run}
    />
  );

  const calibration = (
  <CalibrationHere canUseWorkflow={id => !generators || generators.some(g => g._id === id)} takePicked={(values, checkpoint, id) => {
      const workflow = generators?.find(g => g._id === id);
      if (!workflow) return;
      setForm(f => withPicked(f.workflow === id ? f : switchWorkflow(f, id, workflow, checkpoints, book), values, runBarOf(workflow).checkpoint ? checkpoint : null));
    }} />
  );

  return (
    <AssistantProvider form={form} setForm={setForm} layers={boardLayers}>
      <div className={conversation ? "flex h-full flex-col" : "contents"}>
      {/* On the right: one status, with ComfyUI's state and the Generator's
          test run folded into a word. Before it in Conversation, which
          Generator it runs: Manual has that over its checkpoint. */}
      {!(phone && conversation) && <PageHeader title="Generate" width="full"
        // On a phone the mode switch sits where Conversation's own header has it.
        className="max-sm:[&>div]:py-1.5 max-sm:[&>div]:gap-y-1">
        {/* The toolbar slot, not actions: on a phone it is a row of its own,
            the workflow at its start (the name cut short if it must), the
            status at its end, just its dot while all is well. */}
        <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
          {modes}
          <div className="flex-1 max-sm:hidden" />
          {!conversation ? <div className="flex-1 sm:hidden" /> : generators && generators.length > 0 ? (
            <div className="flex min-w-0 justify-end max-sm:flex-1 max-sm:basis-32">
              <WorkflowPicker mode={mode} generators={generators} value={gen?._id ?? "builtin"} onChange={chooseWorkflow} />
            </div>
          ) : (
            <span className="text-muted">
              Workflow <span className="font-medium text-neutral-100">Built-in</span>
            </span>
          )}
          <ComfyStatusLine short ready={gen ? ready : undefined} />
          {!conversation && queueAway && <RunButton {...run} count={form.count} countMode={countMode} small />}
        </div>
      </PageHeader>}
      {phone && conversation && status?.configured && !status.connected && (
        <div className="px-3 pt-1"><ComfyStatusLine ready={gen ? ready : undefined} /></div>
      )}
      <Conversation openNav={openNav} phoneStatus={<ComfyStatusLine dot ready={gen ? ready : undefined} />}
        phoneModes={modes}
        phoneTools={<>
          <ComfyStatusLine dot ready={gen ? ready : undefined} />
          {generators?.length ? <WorkflowPicker mode={mode} generators={generators} value={gen?._id ?? "builtin"} onChange={chooseWorkflow} />
            : <span className="text-xs text-muted">Built-in</span>}
        </>}
        board={boardLayers} blocked={blocked} queuePending={queue.isPending}
        enqueue={(secret) => queue.mutateAsync({ secret })} queueBody={queueBody}
        switchDraft={draft => {
          history.quietly();
          history.reset();
          timeline.current = emptyTimeline();
          setRejected(null);
          cameWith.current = castOf(draft);
          setForm(draft);
        }}
        remix={forChat || undefined} remixStarted={() => {
          setSecret(!!forChat && forChat.private);
          navigate("/generate?mode=conversation", { replace: true, state: null });
        }}
        visible={conversation} draftPrivate={secret} tellPrivate={setSecret} layers={layers} form={form} setForm={setForm}
        gen={gen} models={models} autoName={autoName} defaultPerRequest={defaultPerRequest} />
      {!conversation && <CalibrationHost workflow={gen?._id ?? "builtin"} checkpoints={known.fitting(checkpoints)} thread={null} private={secret} blocked={blocked}
        where={(thread) => (thread ? "a conversation" : undefined)} use={takePicked} started={(run) => navigate(runHref(run.id, null), { replace: true })}
        body={(checkpoint) => queueBody({ ...form, checkpoint: checkpoint ?? form.checkpoint })}><PageBody width="full" className="pb-0">
        {/* The output gives way first: the settings need 24rem, more than an
            open sidebar leaves them beside a full column on a small laptop. */}
        <div ref={split} style={splitStyle} className={cn("grid grid-cols-1 gap-5", !staged && "lg:grid-cols-[var(--split)] lg:items-start")}>
          {/* From lg the run bar pins to the bottom of the view; long layers scroll above it. A phone has no room to spare for it. */}
          <div
            className={cn("relative flex min-w-0 flex-col gap-4 lg:min-h-[calc(100dvh-5.5rem)]", roomy && "pb-6")}
            onFocus={(e) => setWriting((e.target as HTMLElement).matches("input:not([type=checkbox]):not([type=radio]), textarea, [contenteditable]"))}
            onBlur={() => setWriting(false)}
          >
            {sources}
            {/* One sheet under everything the image is made from. */}
            <div role="group" aria-label="Composer" ref={sheet} style={roomy ? sheetStyle : undefined}
              className={cn("relative rounded-2xl border border-white/[0.07] bg-surface shadow-panel", roomy && "grid flex-1", roomy && (staged ? (four ? "grid-rows-[auto_auto_1fr]" : "grid-rows-[auto_1fr]") : four && "grid-rows-[auto_1fr]"))}>
              {staged && <StartStage form={form} setForm={setForm} gen={gen} className="col-span-full rounded-t-2xl border-b border-line" />}
              {roomy ? layers() : <div className="flex min-w-0 flex-col">{layers()}</div>}
              {roomy && !aroundFolded && (
                <ResizeHandle key={four ? "four" : "three"} label="Left column width" before measure={measureAround} onResize={(px) => setAroundWidth(px ?? 0)}
                  preview={(px) => sheet.current?.style.setProperty("--around-width", `${px}px`)} className={cn("left-[calc(var(--around)-0.375rem)] z-[4] w-3", staged && "row-start-2 row-end-[-1]")} />
              )}
            </div>
            {!roomy && <><div className="flex-1" />{runBar()}</>}
            {staged && calibration}
            {!staged && <ResizeHandle label="Output column width" measure={measureOutput} onResize={(px) => setOutputWidth(px ?? 0)}
              preview={(px) => split.current?.style.setProperty("--output", `${px}px`)} className="-right-5 w-5 max-lg:hidden" />}
          </div>

          {!staged && <aside
            ref={output}
            // Scrolls without a bar: it sat over the batches' edge.
            className="space-y-4 pb-6 [scrollbar-width:none] lg:sticky lg:top-[5.5rem] lg:max-h-[calc(100dvh-5.5rem)] lg:overflow-y-auto [&::-webkit-scrollbar]:hidden"
            aria-label="Output"
          >
            <DockedPin list="generate" />
            {calibration}
            <QueueDeck />
            <UndoActionContext.Provider value={pushAction}>
              <TakeOutputContext.Provider value={takeOutput}>
                <OutputFeed />
              </TakeOutputContext.Provider>
            </UndoActionContext.Provider>
          </aside>}
        </div>
      </PageBody></CalibrationHost>}
      {plan && (
        <DownloadDialog plan={plan} queue={`Queue ${countText(form.count, countMode)}`} busy={queue.isPending}
          error={queue.error && !(queue.error instanceof RejectedError) ? queue.error.message : null}
          onConfirm={(downloads) => queue.mutate({ secret, downloads })} onClose={() => setPlan(null)} />
      )}
      </div>
    </AssistantProvider>
  );
}
