import { useEffect, useRef, useState } from "react";
import { PatternCard } from "@/features/llm/components/PatternCard";
import { useEditMemory, type Memory } from "@/features/llm/lib/memoryApi";
import { useLook, usePatterns, type PatternOffer } from "@/features/llm/lib/patternsApi";
import { Button } from "@/components/ui/Button";
import { llmErrorText } from "@/features/llm/lib/llmErrors";
import { branchesOf } from "../lib/brief";
import { saidIds } from "../lib/said";
import { SavedMemory } from "./ConversationMemory";
import type { Thread } from "./conversationState";

/** How long after something was said a look starts: it is on the server by
 * then (a change is sent within a second), and a burst makes one look. */
const LOOK_AFTER = 3000;

/** A saved note replaced: Undo puts back what it said. */
function Replaced({ note, was, undone }: { note: Memory; was: string; undone: () => void }) {
  const edit = useEditMemory();
  const { id, revision, scope, scope_key, facet } = note;
  return <p role="status" className="text-xs text-muted">
    Note replaced.
    <Button type="button" variant="ghost" size="sm" pending={edit.isPending}
      onClick={() => edit.mutate({ id, revision, scope, scope_key, facet, text: was }, { onSuccess: undone })}>Undo</Button>
    {edit.error && <span role="alert">{llmErrorText(edit.error)}</span>}
  </p>;
}

/** At the end of a conversation: a note offered from what was said here and
 * in another one. Looks for one after the user says something new, unless
 * `quiet` (a turn on its way, a proposal open, a private turn). Mounted
 * once per conversation. */
export function ConversationPattern({ thread, quiet }: { thread: Thread; quiet: boolean }) {
  const { data } = usePatterns();
  const { mutate: look } = useLook();
  const [saved, setSaved] = useState<{ note: Memory & { created: boolean }; was?: string }>();
  const said = saidIds(branchesOf(thread));
  const words = [...said].sort().join();
  const known = useRef(said);
  const key = thread.key!;
  useEffect(() => {
    if (quiet) return;
    const now = new Set(words ? words.split(",") : []);
    const more = [...now].some(x => !known.current.has(x));
    if (!more) { known.current = now; return; }
    const timer = setTimeout(() => { known.current = now; look(key); }, LOOK_AFTER);
    return () => clearTimeout(timer);
  }, [words, quiet, key, look]);

  if (saved) {
    const undone = () => setSaved(undefined);
    return saved.was != null ? <Replaced note={saved.note} was={saved.was} undone={undone} />
      : <SavedMemory id={saved.note.id} created={saved.note.created} undone={undone} />;
  }
  const offer: PatternOffer | undefined = quiet ? undefined : data?.find(o => o.threads.includes(key));
  return offer && <PatternCard key={offer.id} offer={offer} saved={note => setSaved({ note, was: offer.replaces?.text })} />;
}
