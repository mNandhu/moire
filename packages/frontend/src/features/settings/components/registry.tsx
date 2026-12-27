import type { LucideIcon } from "lucide-react";
import { Tags, FileText, Plug, Palette, ShieldCheck, Info, ScanFace, Lasso, UserCheck, Tag, Wand2, EyeOff, Highlighter, GalleryHorizontal, Bell, Sparkles, Brain, Boxes } from "lucide-react";
import type { ComponentType } from "react";
import { lazyPage } from "@/lib/lazyPage";

type Panels = typeof import("./panels");

/** A panel from `panels.ts`, loaded on first render (reloading once if a
 * rebuild removed the chunk). All of them share one chunk, so switching
 * tabs loads nothing more. */
const panel = (name: keyof Panels): ComponentType =>
  lazyPage(() => import("./panels").then((m) => ({ default: m[name] })));

/** A part of a section that used to be a tab of its own: its old id still
 * lands on it (`?section=boilerplate` opens Prompts at `#boilerplate`), and the
 * search palette lists it by name. */
type SettingsPartEntry = { id: string; label: string; icon: LucideIcon };

/**
 * One settings page section: a tab + the panel it renders.
 *
 * To add a new settings section: write a `*Section` component, export it from
 * `panels.ts`, then append one entry to `SETTINGS_SECTIONS` below. The tab
 * strip, routing (`?section=<id>`) and active highlight all derive from this
 * registry. A setting that fits an existing section goes there as a part
 * (`SettingsPart`), not a new tab.
 */
export type SettingsSection = {
  /** URL slug (`?section=<id>`) and stable key. */
  id: string;
  label: string;
  icon: LucideIcon;
  /** Line shown above the panel. */
  description?: string;
  /** Rendered under the tab strip when active (lazy: wrap it in Suspense). */
  Component: ComponentType;
  parts?: SettingsPartEntry[];
};

/** Every section, in tab order. */
export const SETTINGS_SECTIONS: SettingsSection[] = [
  {
    id: "tagging",
    label: "Tagging",
    icon: Tags,
    description: "How the AI tagger, the face detector, the insight outlines and the character likeness run, and what they keep.",
    Component: panel("TaggingSection"),
    parts: [
      { id: "face-detection", label: "Face detection", icon: ScanFace },
      { id: "insight-outlines", label: "Insight outlines", icon: Lasso },
      { id: "character-likeness", label: "Character likeness", icon: UserCheck },
    ],
  },
  {
    id: "prompts",
    label: "Prompts",
    icon: FileText,
    description: "What Moiré reads out of the prompt embedded in each image (A1111 / ComfyUI).",
    Component: panel("PromptsSection"),
    parts: [
      { id: "prompt-tags", label: "Prompt tags", icon: Tag },
      { id: "prompt-guess", label: "Prompt guessing", icon: Wand2 },
      { id: "boilerplate", label: "Boilerplate", icon: EyeOff },
    ],
  },
  {
    id: "appearance",
    label: "Appearance",
    icon: Palette,
    description: "How things look, move and tell you what finished. Kept on this device, and applied the moment you change them.",
    Component: panel("AppearanceSection"),
    parts: [
      { id: "tag-colours", label: "Tag colours", icon: Highlighter },
      { id: "image-view", label: "Image view", icon: GalleryHorizontal },
      { id: "notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    id: "sensitivity",
    label: "Sensitivity",
    icon: ShieldCheck,
    description: "Which images show, by how explicit their tags are.",
    Component: panel("SensitivitySection"),
  },
  {
    id: "comfyui",
    label: "ComfyUI",
    icon: Plug,
    description: "The ComfyUI that Generate queues on.",
    Component: panel("ComfySection"),
    parts: [{ id: "civitai", label: "CivitAI", icon: Boxes }],
  },
  {
    id: "llm",
    label: "LLM",
    icon: Sparkles,
    description: "The language model behind image feedback and prompt writing.",
    Component: panel("LlmSection"),
    parts: [{ id: "llm-memory", label: "Memory", icon: Brain }],
  },
  {
    id: "about",
    label: "About",
    icon: Info,
    description: "This copy of Moiré, and keeping it up to date.",
    Component: panel("AboutSection"),
  },
];

/** Ids of sections that became parts, where their part's id differs. */
const OLD_IDS: Record<string, string> = { characters: "face-detection" };

/** Where a `?section=` id leads: its section, and the part to scroll to when
 * the id names one (or an old tab now inside a section). Unknown ids open the
 * first section. */
export function resolveSettingsSection(id: string | null): { section: SettingsSection; part?: string } {
  const part = (id && OLD_IDS[id]) ?? id;
  for (const section of SETTINGS_SECTIONS) {
    if (section.id === id) return { section };
    if (section.parts?.some((p) => p.id === part)) return { section, part: part! };
  }
  return { section: SETTINGS_SECTIONS[0] };
}

/** The link to a section, or to one of its parts. */
export const settingsHref = (section: string, part?: string) =>
  `/settings?${new URLSearchParams({ section })}${part ? `#${part}` : ""}`;

/** A part's entry, by id. */
export const settingsPart = (id: string): SettingsPartEntry | undefined =>
  SETTINGS_SECTIONS.flatMap((s) => s.parts ?? []).find((p) => p.id === id);
