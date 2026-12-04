import { useEffect, useRef, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

/**
 * One part of a settings page (what used to be a tab of its own): the URL's
 * hash names it (`?section=prompts#boilerplate`), and it scrolls into view
 * once `ready`, when what's above it has drawn.
 */
export function SettingsPart({ id, ready = true, children }: { id: string; ready?: boolean; children: ReactNode }) {
  const { hash } = useLocation();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ready && hash === `#${id}`) ref.current?.scrollIntoView({ block: "start" });
  }, [hash, id, ready]);
  return (
    <div ref={ref} id={`settings-${id}`} className="scroll-mt-6 space-y-5">
      {children}
    </div>
  );
}
