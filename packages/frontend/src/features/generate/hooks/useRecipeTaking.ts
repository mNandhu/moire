import { useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { remixTarget } from "../components/Remix";
import { activeBranch, branchesOf, buildFrom, switchBranch } from "../lib/brief";
import type { Thread, Turn } from "../lib/conversationState";
import { pendingTurn, withOpenLast } from "../lib/conversationTurns";
import { fetchRemix, remixKey, useGenerators, type BatchInputs } from "../lib/generate";
import { restore } from "../lib/generateDraft";
import type { GenerateForm } from "../lib/generateForm";
import { formFromBatch, formFromRemix } from "../lib/remixForm";
import { takeRecipe } from "../lib/takeRecipe";
import { imageMadePrivately, restoreBaseline } from "../lib/trials";
import { fetchBaseline } from "../lib/trialsApi";
import type { Shot } from "./useConversationRuns";
import type { ThreadPatch } from "./useThreads";

/** `shot` made the active image, and the one its batch shows. */
export const selection = (shot: Shot) => (t: Thread) => ({
  active: shot.image._id, follow: undefined, selections: { ...t.selections, [shot.run.id]: shot.image._id },
});

/** `took` added to the thread after `edits`, the user's so far, the recipe now
 * `next`. A proposal still waiting stays after it: Apply and Dismiss
 * settle it. */
export const logged = (took: Turn, next: GenerateForm, edits: Turn[]) => (t: Thread) => (
  { seen: next, turns: withOpenLast(t.turns, pendingTurn(t)?.id, [...edits, took]) });

/** Taking a recipe into the draft: an output's, a branch's, the baseline's
 * or a library image's, each logged as a turn. */
export function useRecipeTaking({ threads, thread, updateThread, form, setForm, edits, shots, seeds, number, label, busy, setTaking, setError, latest }: {
  threads: Thread[];
  thread: Thread;
  updateThread: (id: number, patch: ThreadPatch) => void;
  form: GenerateForm;
  setForm: (form: GenerateForm) => void;
  /** What the user changed since the model's last turn, as a turn. */
  edits: Turn[];
  shots: Shot[];
  seeds: Map<string, number | null>;
  number: (shot: Shot) => number;
  label: (image: string) => string | undefined;
  busy: boolean;
  /** A recipe is being read: claimed at once, like a turn. */
  setTaking: (on: boolean) => void;
  setError: (error: string) => void;
  /** What shows now, for what a wait finds when it ends. */
  latest: { current: { id: number; visible: boolean; form: GenerateForm; edits: Turn[] } };
}) {
  const qc = useQueryClient();
  const { data: generators } = useGenerators();
  const takingRef = useRef(false);
  const update = (patch: ThreadPatch) => updateThread(thread.id, patch);
  const branch = activeBranch(thread);
  const branches = branchesOf(thread);
  /** Take an output's settings and seed into the draft, and its prompt too
   * when asked. Count and batch size stay as they are. */
  function takenForm(shot: Shot, withPrompt: boolean) {
    const recipe = restore(shot.run.recipe);
    const seed = seeds.get(shot.image._id);
    return takeRecipe(recipe, seed != null ? { mode: "fixed", value: seed } : recipe.seed, form, withPrompt);
  }
  function takeImage(shot: Shot, withPrompt: boolean, message = "", keepText = false) {
    const next = takenForm(shot, withPrompt);
    setForm(next);
    const n = number(shot);
    const took = { message, recipe: true, took: shot.image._id, reply: withPrompt ? `Using the prompt, settings and seed of #${n}` : `Using the settings and seed of #${n}` };
    update(t => ({ ...(keepText ? {} : { text: "" }), ...selection(shot)(t), ...logged(took, next, edits)(t) }));
  }
  /** Go back to branch `id`: the draft it was left with (its image's
   * recipe when it has none), logged as a turn. The draft left is kept on
   * the branch left. */
  function openBranch(id: number) {
    const target = branches.find(b => b.id === id);
    if (busy || !target || target.id === branch.id) return;
    const shot = target.baseline ? shots.find(s => s.image._id === target.baseline) : undefined;
    const next = target.draft ? restore(target.draft) : shot ? takenForm(shot, true) : form;
    setForm(next);
    const name = target.baseline ? label(target.baseline) ?? "an earlier image" : "";
    const took: Turn = { message: "", recipe: true, reply: target.baseline ? `Back to ${name}` : "Back to the start" };
    update(t => ({ ...switchBranch(t, id, form), ...(shot ? selection(shot)(t) : {}), ...logged(took, next, edits)(t) }));
  }
  /** Build the conversation from `shot`: its prompt, settings and seed
   * taken, on a branch of its own whose brief starts as the current one.
   * The branch already built from it is opened instead. */
  function build(shot: Shot) {
    const existing = branches.find(b => b.baseline === shot.image._id);
    if (existing) return openBranch(existing.id);
    if (busy) return;
    const next = takenForm(shot, true);
    setForm(next);
    const took: Turn = { message: "", recipe: true, took: shot.image._id, reply: `Continuing from #${number(shot)}` };
    update(t => ({ ...buildFrom(t, shot.image._id, form), ...selection(shot)(t), ...logged(took, next, edits)(t) }));
  }
  /** Back to the recipe the branch's baseline actually ran with (never the
   * branch's saved draft): its batch on this thread, else on the server,
   * else its file's metadata. Logged as a turn; a deleted or hidden
   * baseline says so. */
  async function backToBaseline() {
    const base = branch.baseline;
    if (!base || busy || takingRef.current) return;
    takingRef.current = true;
    setTaking(true);
    setError("");
    const owner = latest.current.id;
    const here = () => latest.current.id === owner && latest.current.visible;
    const name = label(base) ?? "the baseline";
    try {
      const info = await fetchBaseline(base).catch(() => null);
      if (!here()) return;
      let metadata: GenerateForm | null = null;
      if (!thread.turns.some(t => t.batch?.outputs?.includes(base)) && !info?.batch) {
        try {
          const doc = await qc.fetchQuery({ queryKey: remixKey(base, true), queryFn: () => fetchRemix(base) });
          const remix = remixTarget(generators, doc);
          if (remix) metadata = formFromRemix(doc, remix.target, "same", latest.current.form, remix.own);
        } catch { /* Nothing in its file either. */ }
        if (!here()) return;
      }
      const got = restoreBaseline({
        baseline: base, turns: thread.turns, seed: seeds.get(base), info, metadata,
        fromBatch: b => formFromBatch(b.inputs as BatchInputs, null, b.generator_id),
      });
      const Name = name[0].toUpperCase() + name.slice(1);
      const gone = got.state === "deleted" ? ` ${Name} itself was deleted.` : got.state === "hidden" ? ` ${Name} is hidden.` : "";
      if (!got.form) {
        setError(`Nothing is known of ${name}'s recipe.${gone}`);
        return;
      }
      const next = restore(got.form);
      setForm(next);
      const took: Turn = { message: "", recipe: true,
        reply: `Back to ${name}'s recipe${got.from === "metadata" ? ", read from its file" : ""}.${gone}${got.exact ? "" : " It may not repeat exactly."}` };
      const shot = shots.find(s => s.image._id === base);
      updateThread(owner, t => ({ ...(shot ? selection(shot)(t) : {}), ...logged(took, next, latest.current.edits)(t) }));
    } finally {
      takingRef.current = false;
      setTaking(false);
    }
  }

  /** The same from a library image the model showed: read as Remix reads
   * it, on its own workflow when set up (the same seed where that repeats
   * it), else the built-in. */
  async function takeLibrary(id: string, withPrompt: boolean) {
    if (busy || takingRef.current) return;
    takingRef.current = true;
    setTaking(true);
    setError("");
    const owner = latest.current.id;
    // Still this thread's draft once read, and not Manual's (hidden).
    const here = () => latest.current.id === owner && latest.current.visible;
    try {
      const doc = await qc.fetchQuery({ queryKey: remixKey(id, true), queryFn: () => fetchRemix(id) });
      if (!here()) return;
      const remix = remixTarget(generators, doc);
      if (!remix) throw new Error("No workflow is set up to make this image");
      // The form as it is now: edits made while it loaded stay, and are logged.
      const now = latest.current.form;
      // Asked for its seed: kept, even where another workflow may not repeat it.
      const recipe = formFromRemix(doc, remix.target, "same", now, remix.own);
      const next = takeRecipe(recipe, recipe.seed, now, withPrompt);
      setForm(next);
      // Made privately in any conversation: no run may start from it here.
      const secret = imageMadePrivately(threads, doc);
      const took: Turn = { message: "", recipe: true, images: [id], ...(secret ? { kept: "recipe" as const } : {}),
        reply: withPrompt ? "Using the prompt, settings and seed of this image" : "Using the settings and seed of this image" };
      updateThread(owner, logged(took, next, latest.current.edits));
    } catch (e) {
      if (here()) setError(llmErrorText(e));
    } finally {
      takingRef.current = false;
      setTaking(false);
    }
  }

  return { takenForm, takeImage, openBranch, build, backToBaseline, takeLibrary };
}
