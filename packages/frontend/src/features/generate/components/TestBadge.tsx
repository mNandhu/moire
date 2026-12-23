import { Badge } from "@/components/ui";
import type { Generator } from "@/features/generate/lib/generate";
import { testState, type TestState } from "@/features/generate/lib/generatorRunBar";

const STATE: Record<TestState, { tone: "success" | "warning" | "danger" | "brand"; label: string }> = {
  ready: { tone: "success", label: "Ready" },
  untested: { tone: "warning", label: "Needs a test run" },
  running: { tone: "brand", label: "Testing" },
  waiting: { tone: "brand", label: "Waiting for scan" },
  failed: { tone: "danger", label: "Test failed" },
};

const TEXT = { success: "text-emerald-300", warning: "text-amber-200", danger: "text-red-300", brand: "text-brand-300" };

/** A workflow's test-run state as a badge, or as `plain` text. */
export function TestBadge({ gen, plain }: { gen: Generator; plain?: boolean }) {
  const s = STATE[testState(gen)];
  if (plain) return <span className={`text-sm font-medium ${TEXT[s.tone]}`}>{s.label}</span>;
  return <Badge tone={s.tone}>{s.label}</Badge>;
}
