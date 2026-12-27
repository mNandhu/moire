// The Settings menu: the sections in groups, the open one's parts under it
// to jump to. Where the page is too narrow, the tabs stand in.
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { cn } from "@/lib/cn";
import { SETTINGS_SECTIONS, type SettingsSection } from "./registry";

// What Moiré reads from images; how it shows them; Generate; the app.
const GROUPS: string[][] = [["tagging", "prompts"], ["appearance", "sensitivity"], ["comfyui", "llm"], ["about"]];

export function SettingsNav({ active, onSelect }: { active: SettingsSection; onSelect: (id: string) => void }) {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { hash } = useLocation();
  const byId = new Map(SETTINGS_SECTIONS.map((s) => [s.id, s]));
  return (
    <nav aria-label="Settings sections" className="sticky top-[5.5rem] hidden space-y-3 self-start [@container_(min-width:52rem)]:block">
      {GROUPS.map((ids) => (
        <div key={ids[0]} className="rounded-xl border border-line bg-canvas/90 p-1.5">
          {ids.map((id) => {
            const s = byId.get(id)!;
            const on = s.id === active.id;
            return (
              <div key={id}>
                <button
                  onClick={() => onSelect(id)}
                  aria-current={on ? "page" : undefined}
                  className={cn(
                    "flex h-10 w-full items-center gap-3 rounded-lg px-3 text-[15px] transition-colors",
                    on ? "bg-white/[0.06] font-medium text-neutral-50" : "text-neutral-400 hover:bg-white/[0.03] hover:text-neutral-100",
                  )}
                >
                  <s.icon size={17} className={on ? "text-brand-300" : ""} />
                  {s.label}
                </button>
                {on && !!s.parts?.length && (
                  <div className="mb-1 ml-[1.35rem] mt-1 space-y-0.5 border-l border-line pl-3">
                    {s.parts.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => {
                          // The part scrolls itself once the hash is in (a
                          // leave dialog may hold it); the same one again
                          // changes nothing, so scroll it here.
                          if (hash === `#${p.id}`) {
                            document.getElementById(`settings-${p.id}`)?.scrollIntoView({ block: "start", behavior: "smooth" });
                            return;
                          }
                          const next = new URLSearchParams(params);
                          next.set("section", s.id);
                          navigate({ search: `?${next}`, hash: p.id }, { replace: true });
                        }}
                        className="block w-full rounded-md px-2 py-1 text-left text-sm text-neutral-400 hover:text-neutral-100"
                      >
                        {p.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ))}
    </nav>
  );
}
