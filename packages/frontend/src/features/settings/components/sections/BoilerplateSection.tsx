import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Section } from "@/components/ui/Card";
import { Skeleton } from "@/components/ui/Skeleton";
import { useToast } from "@/components/ui/Toasts";
import { ChipListEditor } from "@/features/settings/components/ChipListEditor";
import { ResetButton } from "@/features/settings/components/SaveBar";
import { SettingsPart } from "@/features/settings/components/SettingsPart";
import { TAG_SETTINGS_KEY, saveTagSettings, useTagSettings } from "@/features/tags/lib/settingsQueries";
import { useTagAggregate } from "@/features/tags/lib/queries";
import { compileBoilerplate, normalizeTagName } from "@/features/tags/lib/boilerplate";
import { formatTag } from "@/features/tags/lib/tags";
import { followsServer, sameList } from "@/features/settings/lib/lists";
import { errorText } from "@/lib/api";

const PREVIEW = 30;

/** A typed piece as a list entry: trimmed, lowercase; null when it is blank or
 * only wildcards. */
function boilerplateEntry(piece: string): string | null {
  const entry = piece.trim().toLowerCase();
  const key = normalizeTagName(entry);
  return !key || key.replace(/[*\s]/g, "") === "" ? null : entry;
}

/** The boilerplate list as a draft: edited here, saved with the Prompts page. */
export function useBoilerplateDraft() {
  const qc = useQueryClient();
  const { push } = useToast();
  const { data: settings } = useTagSettings();

  const [draft, setDraft] = useState<string[] | null>(null);
  // What the draft started from, and what was last sent: a new server value
  // replaces the draft only while it holds one of them, so an edit made
  // while a save was on its way stays.
  const base = useRef<string[] | null>(null);
  const sent = useRef<string[] | null>(null);
  useEffect(() => {
    if (!settings) return;
    setDraft((cur) => (cur === null || followsServer(cur, base.current, sent.current) ? settings.boilerplate : cur));
    base.current = settings.boilerplate;
  }, [settings]);

  const mutation = useMutation({
    mutationFn: (list: string[]) => {
      sent.current = list;
      return saveTagSettings(list);
    },
    onSuccess: (saved) => qc.setQueryData(TAG_SETTINGS_KEY, saved),
    onError: (e) => push(`Failed to save the boilerplate list: ${errorText(e)}`, "error"),
  });

  return {
    draft,
    setDraft,
    dirty: !!settings && !!draft && !sameList(draft, settings.boilerplate),
    atDefaults: !!draft && !!settings && sameList(draft, settings.default_boilerplate),
    resetDisabled: !settings,
    reset: () => settings && setDraft(settings.default_boilerplate),
    save: () => (draft ? mutation.mutateAsync(draft) : Promise.resolve()),
  };
}

/**
 * The boilerplate list: tags that ride along on nearly every prompt. Edited
 * as chips, with a live preview of which of the library's tags it catches,
 * because a pattern like `score_*` is only trustworthy once you see its
 * matches.
 */
export function BoilerplatePart({
  form,
  ready,
}: {
  form: ReturnType<typeof useBoilerplateDraft>;
  /** Everything above has drawn, so a link to this part can scroll to it. */
  ready: boolean;
}) {
  const { draft, setDraft } = form;
  const { data: tags } = useTagAggregate({ includePrompt: true });

  // Distinct names the list catches, merged across sources, most used first.
  const matches = useMemo(() => {
    if (!draft || !tags) return null;
    const isBp = compileBoilerplate(draft);
    const byName = new Map<string, number>();
    for (const t of tags) {
      if (!isBp(t._id)) continue;
      const name = formatTag(t._id);
      byName.set(name, (byName.get(name) ?? 0) + t.count);
    }
    return [...byName.entries()].sort((a, b) => b[1] - a[1]);
  }, [draft, tags]);

  return (
    <SettingsPart id="boilerplate" ready={ready}>
      <Section
        title="Boilerplate tags"
        description="Tags that ride along on almost every prompt. They're folded away in the image view, hidden on the Tags page and suggested last in search. Searching and filtering by them still works."
        actions={<ResetButton disabled={form.resetDisabled || form.atDefaults} onClick={form.reset} />}
      >
        {!draft ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          <div className="space-y-3">
            <ChipListEditor
              entries={draft}
              onChange={setDraft}
              toEntry={boilerplateEntry}
              keyOf={normalizeTagName}
              label="Boilerplate entries"
              addLabel="Add boilerplate entries"
              placeholder="Add tags or patterns, comma separated (score_*, best quality)"
              emptyText="Nothing is treated as boilerplate."
              entryClass={(entry) => (entry.includes("*") ? "font-mono" : undefined)}
            />
            <p className="text-xs text-faint">
              <span className="font-mono">*</span> matches anything. Case, and spaces vs
              underscores, don't matter. Applies to AI, manual and prompt tags alike.
            </p>
          </div>
        )}
      </Section>

      <Section
        title="What this catches"
        description={
          matches
            ? `${matches.length.toLocaleString()} ${matches.length === 1 ? "tag" : "tags"} in your library, most used first.`
            : undefined
        }
      >
        {!matches ? (
          <Skeleton className="h-16 w-full" />
        ) : matches.length === 0 ? (
          <p className="text-sm text-faint">No tags in your library match this list.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {matches.slice(0, PREVIEW).map(([name, count]) => (
              <span
                key={name}
                className="inline-flex items-center gap-1.5 h-7 px-2.5 rounded-full border border-line text-xs text-muted"
              >
                {name}
                <span className="text-faint tabular-nums">{count.toLocaleString()}</span>
              </span>
            ))}
            {matches.length > PREVIEW && (
              <span className="inline-flex items-center h-7 px-1 text-xs text-faint">
                and {(matches.length - PREVIEW).toLocaleString()} more
              </span>
            )}
          </div>
        )}
      </Section>
    </SettingsPart>
  );
}
