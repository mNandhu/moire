import { ArrowDown, ArrowUp, Minus, Plus, type LucideIcon } from "lucide-react";
import type { RemixFix } from "@/features/generate/lib/generateForm";

/** How a prompt fix's op reads: its icon, as a suggestion (`label`) and as
 * done in a remix (`done`). */
export const FIX_OP: Record<RemixFix["op"], { Icon: LucideIcon; label: string; done: string }> = {
  add: { Icon: Plus, label: "Add", done: "Added" },
  remove: { Icon: Minus, label: "Remove", done: "Removed" },
  weight_up: { Icon: ArrowUp, label: "Stronger", done: "Stronger" },
  weight_down: { Icon: ArrowDown, label: "Weaker", done: "Weaker" },
};
