// The settings panels, loaded together on first use (see `registry.tsx`):
// the search palette reads the registry at boot for the section names, and
// importing the panels there put every one of them in the main bundle.
export { TaggingSection } from "./sections/TaggingSection";
export { PromptsSection } from "./sections/PromptsSection";
export { AppearanceSection } from "./sections/AppearanceSection";
export { SensitivitySection } from "./sections/SensitivitySection";
export { ComfySection } from "./sections/ComfySection";
export { LlmSettingsSection as LlmSection } from "./sections/LlmSettingsSection";
export { AboutSection } from "@/features/update/components/AboutSection";
