/**
 * The prompt assistant's state for one draft (its desk) and the pure parts
 * of asking: what a refinement sends, how an answer lands, and a written
 * prompt taken into the draft. Pure, but for the session store.
 */
import { setCharacters } from "@/features/generate/lib/composerEdits";
import type { GenerateForm } from "@/features/generate/lib/generateForm";
import { promptTerms } from "@/features/generate/lib/prompt/promptOutline";
import { fitting, writtenProposal, type Proposal, type Suggestion } from "@/features/generate/lib/conversationLocks";
import { conversationContext } from "@/features/generate/lib/conversationContext";
import { reviseTurn, type Pending, type Turn } from "@/features/generate/lib/conversationState";
import { termsText, type LiveCall, type Term, type Written } from "./llmApi";

export type AskKind = "write" | "edit";

/** A suggestion waiting on the user. */
export type Open = Pending & {
  /** What was asked for it. */
  asked: string;
  /** The rounds before it, each refined by the next. */
  turns: Turn[];
  /** Written tags that aren't plainly known, by their words as proposed. */
  marks?: Record<string, Pick<Term, "status" | "from">>;
};

export type Desk = {
  text: string;
  /** The mode picked, and the remixed image it was picked under; unpicked,
   * it follows the draft. */
  mode?: AskKind;
  modeFor?: string;
  /** One waiting suggestion a mode, kept until used, dismissed or refined. */
  open: Partial<Record<AskKind, Open>>;
  asking?: { kind: AskKind; calls: LiveCall[] };
  error?: string;
  /** What the model said when it had nothing to propose. */
  note?: string;
};
/** Said for a message that left nothing of the open suggestion. */
export const NOTHING_LEFT = "Nothing is left of the suggestion.";
export const EMPTY_DESK: Desk = { text: "", open: {} };

/** Whether the draft holds anything an edit can change. */
export const editable = (form: GenerateForm) => !!form.prompt.trim() || form.characters.length > 0 || !!form.negative.trim();

/** The mode the desk is in for the draft `form`. A remix opens on Edit
 * (refining the image is the usual ask) unless a mode was picked for it;
 * nothing to edit is always Write. */
export function modeOf(desk: Desk, form: GenerateForm): AskKind {
  if (!editable(form)) return "write";
  const remix = form.remix?.image;
  if (desk.mode && (!remix || desk.modeFor === remix)) return desk.mode;
  return remix || (desk.open.edit && !desk.open.write) ? "edit" : "write";
}

/** What a message refining `open` tells the model: the suggestion as the
 * user left it (what they turned off, without what no longer fits the draft
 * `now`), after the rounds before it. */
export function refinement(kind: AskKind, open: Open, now: GenerateForm) {
  const asked = open.options[open.option];
  const { proposal, skipped } = fitting(asked, open.skipped, open.base, now, [], kind === "write");
  const turns = [...open.turns, reviseTurn({ message: open.asked, reply: "" }, proposal, skipped, [])];
  const kept = proposal.changes.filter((_, i) => !skipped.includes(i));
  return {
    turns,
    conversation: conversationContext({ locks: [], turns }, now),
    /** The prompt written so far, and its characters: what is still on. */
    words: wordsOf(kept),
    characters: kept.filter((c) => c.field === "Characters").map((c) => c.after),
  };
}

const wordsOf = (changes: Suggestion[]) => changes.filter((c) => c.field === "Prompt").map((c) => c.after).join(", ");

/** Written prompts as proposals, with the characters `carried` over from the
 * one they refine: the model names only the ones it adds. */
export function writtenOptions(variants: Written[], carried: string[] = []): { options: Proposal[]; marks: NonNullable<Open["marks"]> } {
  const marks: NonNullable<Open["marks"]> = {};
  for (const t of variants.flatMap((w) => w.terms)) {
    if (t.status !== "known") marks[termsText([t])] = { status: t.status, from: t.from };
  }
  const options = variants.map((w) => writtenProposal({
    ...w, characters: [...carried, ...w.characters.filter((c) => !carried.includes(c))],
  }));
  return { options, marks };
}

/** An answer on the desk: the new suggestion in place of the one it refined
 * and the message sent (unless typed over since), or, proposing nothing,
 * only what it said: the open one and the message stay, unless the message
 * took the last of it out (`closes`). */
export function landed(desk: Desk, kind: AskKind, next: Omit<Open, "option" | "skipped">, closes = false): Partial<Desk> {
  const text = desk.text.trim() === next.asked ? "" : desk.text;
  if (!next.options.some((p) => p.changes.length)) {
    const said = next.options[0];
    const skipped = [...new Set(next.options.flatMap((p) => p.dropped))];
    return {
      note: [said?.reply || (closes ? NOTHING_LEFT : "Nothing to change for that."), skipped.length && `Skipped · ${skipped.join(", ")}`].filter(Boolean).join(" "),
      ...(closes ? { open: { ...desk.open, [kind]: undefined }, text } : {}),
    };
  }
  return { open: { ...desk.open, [kind]: { ...next, option: 0, skipped: [] } }, text };
}

/** The draft with a written prompt's `selected` parts taken in: its words in
 * place of the prompt (`replace`), or those not there yet after it
 * (`append`), its characters added to the cast. No words leave the prompt
 * as it is. */
export function takeWritten(f: GenerateForm, selected: Suggestion[], mode: "replace" | "append"): GenerateForm {
  const fresh = mode === "replace" || !f.prompt.trim();
  const has = new Set(fresh ? [] : promptTerms(f.prompt).map((t) => t.name));
  const words = wordsOf(selected.filter((c) => !promptTerms(c.after).every((t) => has.has(t.name))));
  const prompt = !words ? f.prompt : fresh ? words : `${f.prompt.trim().replace(/,\s*$/, "")}, ${words}`;
  const added = selected.filter((c) => c.field === "Characters" && !f.characters.includes(c.after)).map((c) => c.after);
  return setCharacters({ ...f, prompt }, [...f.characters, ...added]);
}

const STORE = "moire.generate.assistant.v1";

/** The desks by draft, kept for the browser session: a look at an image in
 * the viewer loses nothing typed. */
export function readDesks(): Record<number, Desk> {
  try {
    const saved = JSON.parse(sessionStorage.getItem(STORE) ?? "{}") as Record<number, Desk>;
    return Object.fromEntries(Object.entries(saved).filter(([, d]) => typeof d?.text === "string" && d.open));
  } catch {
    return {};
  }
}

export function saveDesks(desks: Record<number, Desk>) {
  const kept = Object.entries(desks).filter(([, d]) => d.text || d.open.write || d.open.edit)
    .map(([id, { text, open, mode, modeFor }]) => [id, { text, open, mode, modeFor }]);
  try {
    sessionStorage.setItem(STORE, JSON.stringify(Object.fromEntries(kept)));
  } catch { /* Storage off or full: kept in memory while the page is open. */ }
}
