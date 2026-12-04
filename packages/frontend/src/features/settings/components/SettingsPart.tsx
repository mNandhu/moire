import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";
import { SectionPartLabel } from "@/components/ui/Card";
import { settingsPart } from "./registry";

/**
 * One part of a settings page (what used to be a tab of its own): a heading
 * over its panel of rows. The URL's hash names it
 * (`?section=prompts#boilerplate`), and it scrolls into view, clear of the
 * sticky page header, once `ready`, when what's above it has drawn.
 */
export function SettingsPart({ id, ready = true, children }: { id: string; ready?: boolean; children: ReactNode }) {
  const { hash } = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  // A link opening the page lands at once; a jump on the page glides.
  const landed = useRef(false);
  useEffect(() => {
    if (!ready) return;
    if (hash === `#${id}`) ref.current?.scrollIntoView({ block: "start", behavior: landed.current ? "smooth" : "auto" });
    landed.current = true;
  }, [hash, id, ready]);
  const part = settingsPart(id);
  return (
    <div ref={ref} id={`settings-${id}`} className="scroll-mt-[5.5rem]">
      {part && (
        <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-neutral-200">
          <part.icon size={15} className="text-brand-300" />
          {part.label}
        </h2>
      )}
      <SectionPartLabel.Provider value={part?.label ?? null}>{children}</SectionPartLabel.Provider>
    </div>
  );
}
