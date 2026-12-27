import { GitBranch } from "lucide-react";
import { cn } from "@/lib/cn";

/** "#N", with the branch icon on the baseline. */
export function Tag({ text, baseline, className }: { text: string; baseline?: boolean; className?: string }) {
  return (
    <span className={cn("flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 text-2xs font-medium tabular-nums text-white backdrop-blur-sm", className)}>
      {baseline && <GitBranch size={11} aria-label="Baseline" />}{text}
    </span>
  );
}

