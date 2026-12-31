import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Section } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToast } from "@/components/ui/Toasts";
import { ChipListEditor } from "@/features/settings/components/ChipListEditor";
import { ResetButton } from "@/features/settings/components/SaveBar";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { GUESS_KEYWORDS_KEY, saveGuessKeywords, useGuessKeywords } from "@/features/tags/lib/settingsQueries";
import { canonicalName, formatTag } from "@/features/tags/lib/tags";
import { errorText } from "@/lib/api";
import { followsServer, sameList } from "@/features/settings/lib/lists";

/** Stored keyword form (mirrors prompt_guess.keyword_key on the backend). */
const keywordKey = (entry: string) => canonicalName(entry).toLowerCase();

/** The guess keywords as a draft: edited here, saved with the Prompts page. */
export function useGuessKeywordsDraft() {
  const qc = useQueryClient();
  const { push } = useToast();
  const { data: settings, isError } = useGuessKeywords();

  const [positive, setPositive] = useState<string[] | null>(null);
  const [negative, setNegative] = useState<string[] | null>(null);
  // As the boilerplate draft: a new server value replaces a list only while
  // it holds what it started from or what was sent.
  const base = useRef<{ positive: string[]; negative: string[] } | null>(null);
  const sent = useRef<{ positive: string[]; negative: string[] } | null>(null);
  useEffect(() => {
    if (!settings) return;
    const b = base.current;
    const s = sent.current;
    setPositive((cur) =>
      cur === null || followsServer(cur, b?.positive ?? null, s?.positive ?? null) ? settings.guess_positive : cur,
    );
    setNegative((cur) =>
      cur === null || followsServer(cur, b?.negative ?? null, s?.negative ?? null) ? settings.guess_negative : cur,
    );
    base.current = { positive: settings.guess_positive, negative: settings.guess_negative };
  }, [settings]);

  const dirty =
    !!settings &&
    !!positive &&
    !!negative &&
    (!sameList(positive, settings.guess_positive) || !sameList(negative, settings.guess_negative));
  const atDefaults =
    !!settings &&
    !!positive &&
    !!negative &&
    sameList(positive, settings.default_positive) &&
    sameList(negative, settings.default_negative);

  const mutation = useMutation({
    mutationFn: (lists: { positive: string[]; negative: string[] }) => {
      sent.current = lists;
      return saveGuessKeywords(lists.positive, lists.negative);
    },
    onSuccess: (saved) => qc.setQueryData(GUESS_KEYWORDS_KEY, saved),
    onError: (e) => push(`Failed to save the keywords: ${errorText(e)}`, "error"),
  });

  return {
    settings,
    /** Drawn, or failed to load: nothing more is coming. */
    settled: positive !== null || isError,
    positive,
    negative,
    setPositive,
    setNegative,
    dirty,
    atDefaults,
    reset: () => {
      if (!settings) return;
      setPositive(settings.default_positive);
      setNegative(settings.default_negative);
    },
    save: () => (positive && negative ? mutation.mutateAsync({ positive, negative }) : Promise.resolve()),
  };
}

/**
 * Keywords that give a prompt away when a workflow's graph doesn't say where
 * its prompt is (remote queues, prompts assembled by custom nodes). Every text
 * in the graph is scored by them; prompts found this way are marked Guessed.
 */
export function PromptGuessPart({
  draft,
  ready,
}: {
  draft: ReturnType<typeof useGuessKeywordsDraft>;
  /** Everything above has drawn, so a link to this part can scroll to it. */
  ready: boolean;
}) {
  const { settings, positive, negative, setPositive, setNegative } = draft;
  return (
    <SettingsPart id="prompt-guess" ready={ready}>
      <Section
        title={
          <Tooltip content="On a tie, text shown in the workflow beats stored text, then more matches win, then the longer text.">
            <span className="cursor-help underline decoration-line-strong decoration-dotted underline-offset-[3px]">
              Guessing prompts
            </span>
          </Tooltip>
        }
        description="When a workflow hides its prompt from Moiré (a remote queue, a prompt built by custom nodes), every text in it is scored by these keywords. The best match becomes the prompt, marked Guessed."
        actions={<ResetButton disabled={!settings || draft.atDefaults} onClick={draft.reset} />}
      >
        {settings && (
          <p className="text-sm text-muted">
            {settings.guessed_images === 0
              ? "No image uses a guessed prompt right now."
              : `${settings.guessed_images.toLocaleString()} ${
                  settings.guessed_images === 1 ? "image uses" : "images use"
                } a guessed prompt. To be certain for a workflow, pin its prompt on the `}
            {settings.guessed_images > 0 && (
              <>
                <Link to="/models?tab=workflows" className="text-brand-300 hover:text-brand-200">
                  Workflows tab
                </Link>
                .
              </>
            )}
          </p>
        )}
      </Section>

      <Section title="Positive keywords" description="Words a positive prompt tends to carry.">
        {positive ? (
          <KeywordList label="positive" entries={positive} onChange={setPositive} />
        ) : (
          <Skeleton className="h-20 w-full" />
        )}
      </Section>

      <Section
        title="Negative keywords"
        description="Words a negative prompt tends to carry. A text needs more matches on one side than the other to count."
      >
        {negative ? (
          <KeywordList label="negative" entries={negative} onChange={setNegative} />
        ) : (
          <Skeleton className="h-20 w-full" />
        )}
      </Section>
    </SettingsPart>
  );
}

function KeywordList({
  label,
  entries,
  onChange,
}: {
  label: string;
  entries: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <ChipListEditor
      entries={entries}
      onChange={onChange}
      toEntry={(piece) => keywordKey(piece) || null}
      label={`${label} keywords`}
      addLabel={`Add ${label} keywords`}
      placeholder="Add keywords, comma separated"
      emptyText="No keywords: this side is never guessed."
      display={formatTag}
    />
  );
}
