import { LlmSection } from "@/features/llm/components/LlmSection";
import { MemorySection } from "@/features/llm/components/MemorySection";
import { useLlmConnection, useLlmSettings } from "@/features/llm/lib/llmApi";
import { useMemory } from "@/features/llm/lib/memoryApi";
import { SettingsPart } from "../SettingsPart";

/** Settings → LLM: the connection and what it does, then its memory. */
export function LlmSettingsSection() {
  const connection = useLlmConnection();
  const settings = useLlmSettings();
  const memory = useMemory();
  const ready = !connection.isPending && !settings.isPending && !memory.isPending;
  return (
    <div className="space-y-8">
      <LlmSection />
      <SettingsPart id="llm-memory" ready={ready}>
        <MemorySection />
      </SettingsPart>
    </div>
  );
}
