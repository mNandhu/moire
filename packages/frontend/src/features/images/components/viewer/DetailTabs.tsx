import React, { useState } from "react";
import { useLocalPref } from "@/hooks/useLocalPref";
import { TabActionsSlot } from "./TabActions";

type DetailTab = "generation" | "tags" | "feedback";
const DETAIL_TAB_KEY = "imageView:tab";

/** Brings the Tags tab to the front, from inside it. */
export const ShowTagsTab = React.createContext<() => void>(() => {});

/**
 * Generation data and tags as two tabs, so neither waits below the other.
 * Generation first: most people come back to an image for its recipe. The
 * last tab picked sticks across images and visits, so a tagging session
 * stays on Tags. An image with no generation data keeps its tabs but opens on
 * Tags, and what is picked there holds for that image alone.
 * Both panels stay mounted (the hidden one display:none): the tags panel
 * owns a running AI job's watch, which must outlive a look at Generation.
 */
export function DetailTabs({
  imageId,
  hasGen,
  tagCount,
  generation,
  tags,
  insights,
}: {
  imageId: string;
  hasGen: boolean;
  tagCount: number;
  generation: React.ReactNode;
  tags: React.ReactNode;
  /** The LLM's check of the image against its prompt, as a tab of its own;
   * none: no tab. Without generation data the tab says why it can't. */
  insights?: React.ReactNode;
}) {
  const [picked, pick] = useLocalPref<DetailTab>(DETAIL_TAB_KEY, "generation", {
    parse: (raw) => (raw === "tags" ? "tags" : raw === "feedback" ? "feedback" : "generation"),
  });
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [bare, setBare] = useState<{ image: string; tab: DetailTab } | null>(null);
  const want = hasGen ? picked : bare?.image === imageId ? bare.tab : "tags";
  const tab: DetailTab = want === "feedback" && !insights ? "generation" : want;
  const show = (to: DetailTab) => (hasGen ? pick(to) : setBare({ image: imageId, tab: to }));
  const tabs: { id: DetailTab; label: string; count?: number }[] = [
    { id: "generation", label: "Generation" },
    { id: "tags", label: "Tags", count: tagCount },
    ...(insights ? [{ id: "feedback" as const, label: "AI Insights" }] : []),
  ];
  return (
    <>
      {/* Sticks under the panel header while its tab scrolls. A narrow panel
          drops the actions' words, then the room around the tabs and counts;
          sooner with three tabs. */}
      <div className="sticky top-0 z-10 border-b border-line bg-surface pl-1 pr-2 [container-type:inline-size]">
      <div data-tabs={tabs.length} className="group/bar flex flex-wrap items-center">
      <div role="tablist" aria-label="Image details" className="flex">
        {tabs.map((t) => {
          const on = t.id === tab;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => show(t.id)}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap px-2.5 py-2.5 text-sm [@container_(max-width:21rem)]:px-1.5 group-data-[tabs=3]/bar:[@container_(max-width:24rem)]:px-1.5 group-data-[tabs=3]/bar:[@container_(max-width:20.75rem)]:!px-1 border-b-2 -mb-px transition-colors ${
                on ? "border-brand-400 text-neutral-50 font-medium" : "border-transparent text-muted hover:text-neutral-100"
              }`}
            >
              {t.label}
              {!!t.count && <span className="text-xs text-faint tabular-nums [@container_(max-width:21rem)]:hidden group-data-[tabs=3]/bar:[@container_(max-width:22.5rem)]:hidden">{t.count}</span>}
            </button>
          );
        })}
      </div>
      <div ref={setSlot} className="ml-auto flex items-center gap-0.5" />
      </div>
      </div>
      {/* Only the shown tab's actions go to the bar; the hidden one's stay
          in its own (hidden) row. */}
      <TabActionsSlot.Provider value={tab === "generation" ? slot : null}>
        <div role="tabpanel" hidden={tab !== "generation"}>{generation}</div>
      </TabActionsSlot.Provider>
      <TabActionsSlot.Provider value={tab === "tags" ? slot : null}>
        <div role="tabpanel" hidden={tab !== "tags"}>
          <ShowTagsTab.Provider value={() => show("tags")}>{tags}</ShowTagsTab.Provider>
        </div>
      </TabActionsSlot.Provider>
      {insights && (
        <TabActionsSlot.Provider value={tab === "feedback" ? slot : null}>
          <div role="tabpanel" hidden={tab !== "feedback"} className="px-4 py-4">
            {tab === "feedback" && (hasGen ? insights
              : <p className="text-sm text-muted">AI Insights compares an image with its prompt, and this file has none.</p>)}
          </div>
        </TabActionsSlot.Provider>
      )}
    </>
  );
}
