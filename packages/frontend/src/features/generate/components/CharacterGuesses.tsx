import { useMemo, useState } from "react";
import { UserRound, X } from "lucide-react";
import { Button } from "@/components/ui";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { displayName } from "@/features/characters/lib/character";
import { useCharacters } from "@/features/characters/lib/queries";
import { useCharacterGuess, type CharacterGuess } from "@/features/generate/lib/generate";
import { MAX_CHARACTERS } from "@/features/generate/lib/generationLimits";

/** Under the Character layer: who the prompt names, or looks to be of, and
 * isn't picked yet. One closed stays closed. */
export function CharacterGuesses({ prompt, picked, onTake }: {
  prompt: string;
  picked: readonly string[];
  onTake: (guess: CharacterGuess) => void;
}) {
  const { data: everyone } = useCharacters();
  const [closed, setClosed] = useState<readonly string[]>([]);
  const room = MAX_CHARACTERS - picked.length;
  const guesses = useCharacterGuess(prompt, picked, room > 0);
  const byTag = useMemo(() => new Map((everyone ?? []).map((c) => [c.tag, c])), [everyone]);
  const shown = guesses.filter((g) => !closed.includes(g.tag)).slice(0, room);
  if (!shown.length) return null;
  return (
    <ul aria-label="Suggested characters" className="mt-1.5 space-y-1.5">
      {shown.map((g) => {
        const entry = byTag.get(g.tag);
        const { name } = displayName(entry ?? { tag: g.tag });
        return (
          <li key={g.tag} className="flex min-h-[2.75rem] items-center gap-2.5 rounded-lg border border-dashed border-brand-700/70 bg-brand-950/20 px-3.5 py-1.5 text-sm">
            {entry
              ? <CharacterAvatar src={entry.thumb_url} face={entry.face} focus={entry.focus} aspect={entry.aspect} letter={name} className="h-7 w-7 text-xs ring-1 ring-line" />
              : <UserRound size={18} className="shrink-0 text-faint" />}
            <span className="min-w-0 flex-1 truncate text-muted">
              {g.by === "name" ? "In the prompt: " : "Looks like "}
              <span className="font-semibold text-neutral-50">{name}</span>
            </span>
            <Button size="sm" onClick={() => onTake(g)} aria-label={`Use ${name}`}>Use</Button>
            <Button size="iconSm" variant="ghost" onClick={() => setClosed((c) => [...c, g.tag])} aria-label={`Not ${name}`}>
              <X size={14} />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}
