import { useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { Loader2, Merge } from "lucide-react";
import { cn } from "@/lib/cn";
import { Picker } from "@/components/ui/Picker";
import { Button } from "@/components/ui/Button";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { invalidateFeeds } from "@/features/images/lib/feedCache";
import { MERGE_SUGGESTIONS_KEY, TAG_RULES_KEY } from "@/features/tags/lib/queries";
import { TAG_SAMPLES_KEY } from "@/features/tags/lib/tagSamples";
import { makeMainCharacter, mergeCharacter, unmergeCharacter } from "@/features/tags/lib/tagMutations";
import { loadDraft, rekeyCast, saveDraft } from "@/features/generate/lib/generateDraft";
import { GEN_KEY, OUTFITS_KEY } from "@/features/generate/lib/generate";
import { useCharacters } from "@/features/characters/lib/queries";
import { characterHref, characterName, displayName, type CharacterPage } from "@/features/characters/lib/character";
import { characterOptions } from "./CharacterPicker";

const images = (n: number) => `${n.toLocaleString()} ${n === 1 ? "image" : "images"}`;

/** What a merge or an unmerge changes: which page lists which images, the
 * tag views, and outfits that moved. */
function afterMerge(qc: QueryClient) {
  invalidateFeeds(qc);
  for (const queryKey of [TAG_SAMPLES_KEY, TAG_RULES_KEY, MERGE_SUGGESTIONS_KEY, [...GEN_KEY, "recipe"], OUTFITS_KEY])
    void qc.invalidateQueries({ queryKey });
}

/**
 * Merge this character into another: pick who, see what moves, confirm.
 * Their names become the other's aliases, so every image goes along; the
 * other's page can unmerge them again (`MergedCharacters`).
 */
export function MergeCharacterButton({
  c,
  fromName,
  onMerged,
  disabled,
}: {
  c: CharacterPage;
  fromName: string;
  onMerged: () => void;
  disabled?: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const confirm = useConfirm();
  const { push } = useToast();
  const { data } = useCharacters();
  const [pending, setPending] = useState(false);

  const others = useMemo(() => {
    const own = new Set([c.tag, ...c.aliases]);
    return (data ?? []).filter((e) => !own.has(e.tag));
  }, [data, c.tag, c.aliases]);
  const options = useMemo(() => characterOptions(others), [others]);

  const pick = async (into: string) => {
    const target = others.find((e) => e.tag === into);
    const intoName = target ? displayName(target).name : into;
    setPending(true);
    try {
      const plan = await mergeCharacter(c.tag, into, true);
      const ok = await confirm({
        title: `Merge ${fromName} into ${intoName}?`,
        message: `${images(plan.images)} and ${fromName}'s outfits move to ${intoName}. Unmerge on ${intoName}'s page brings them back.`,
        confirmLabel: "Merge",
      });
      if (!ok) return;
      const res = await mergeCharacter(c.tag, into);
      rekeyDraft([c.tag, ...c.aliases], res.into);
      // Off this page first: refetching it now would ask for a page the
      // merge has folded away.
      onMerged();
      navigate(characterHref(res.into));
      afterMerge(qc);
      push(`Merged ${fromName} into ${intoName}`, "success");
    } catch (e) {
      push(`Couldn't merge: ${errorText(e)}`, "error");
    } finally {
      setPending(false);
    }
  };

  return (
    <Picker
      value=""
      options={options}
      onChange={(v) => void pick(v)}
      placeholder="Merge into"
      side="up"
      searchable
      disabled={disabled || pending}
      aria-label="Merge into"
      trigger={() => (
        // Inside the picker's own button, so a span styled as a ghost button.
        <span
          className={cn(
            "inline-flex h-9 items-center gap-2 rounded-lg px-3.5 text-sm text-muted transition-colors",
            !(disabled || pending) && "hover:bg-raised hover:text-neutral-100",
          )}
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : <Merge size={14} />} Merge into…
        </span>
      )}
    />
  );
}

/** Not left picked under a name now merged away in the composer: the pick
 * moves with what it wears, as a rename does. */
function rekeyDraft(gone: Iterable<string>, into: string) {
  const names = new Set(gone);
  const draft = loadDraft();
  const moved = rekeyCast(draft, (t) => (names.has(t) ? into : t));
  if (moved !== draft) saveDraft(moved);
}

/** The pages merged into this one, each with Unmerge and Make main (the
 * merge the other way round). */
export function MergedCharacters({
  c,
  onMain,
}: {
  c: CharacterPage;
  /** Make main moved the page: the dialog closes. */
  onMain: () => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { push } = useToast();
  // Which button is working: `tag` plus the action.
  const [pending, setPending] = useState<string | null>(null);

  const run = async (tag: string, main: boolean) => {
    setPending(`${main ? "main" : "unmerge"}:${tag}`);
    try {
      if (main) {
        await makeMainCharacter(tag);
        rekeyDraft([c.tag, ...c.aliases], tag);
        onMain();
        navigate(characterHref(tag));
        push(`${characterName(tag).name} is the main page now`, "success");
      } else {
        await unmergeCharacter(tag);
        push(`Unmerged ${characterName(tag).name}`, "success");
      }
      afterMerge(qc);
    } catch (e) {
      push(`Couldn't ${main ? "swap" : "unmerge"}: ${errorText(e)}`, "error");
    } finally {
      setPending(null);
    }
  };

  return (
    <ul className="space-y-1.5">
      {c.merged.map((tag) => (
        <li key={tag} className="flex items-center gap-2 rounded-lg border border-line py-1.5 pl-3 pr-1.5 text-sm">
          <span className="min-w-0 flex-1 truncate">{characterName(tag).name}</span>
          <Button size="sm" variant="ghost" pending={pending === `main:${tag}`} disabled={pending !== null} onClick={() => void run(tag, true)}>
            Make main
          </Button>
          <Button size="sm" variant="ghost" pending={pending === `unmerge:${tag}`} disabled={pending !== null} onClick={() => void run(tag, false)}>
            Unmerge
          </Button>
        </li>
      ))}
    </ul>
  );
}
