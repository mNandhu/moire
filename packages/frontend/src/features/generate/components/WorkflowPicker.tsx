import { ChevronDown, Plus } from "lucide-react";
import { useNavigate } from "react-router-dom";
import { Picker } from "@/components/ui";
import { cn } from "@/lib/cn";
import type { Generator } from "@/features/generate/lib/generate";
import { SET_UP, testState, workflowOptions } from "@/features/generate/lib/generatorRunBar";
import { TestBadge } from "./TestBadge";

/**
 * Generate's workflow picker, in Conversation's header or (`plain`) on the
 * line of the checkpoint it loads: Built-in and every set-up workflow
 * (badged when not ready), "Set up a workflow" first (opens setup), "Manage
 * workflows" at the foot.
 */
export function WorkflowPicker({
  generators,
  value,
  onChange,
  plain,
}: {
  generators: readonly Generator[];
  value: string;
  onChange: (id: string) => void;
  /** Just its name to click, as small as a field's label. */
  plain?: boolean;
}) {
  const navigate = useNavigate();
  const chosen = generators.find((g) => g._id === value);
  const options = workflowOptions(generators, value).map((o) => {
    const g = generators.find((x) => x._id === o.value)!;
    // Only what needs attention: ready is the norm (as in Remix's picker).
    return { ...o, hint: testState(g) !== "ready" ? <TestBadge gen={g} /> : undefined };
  });
  // The page's status line says when the chosen one needs its test run.
  return (
    <div className={cn("flex min-w-0 max-w-full items-center gap-2", plain && "-ml-1")}>
      <Picker
        className="min-w-0"
        aria-label="Workflow"
        value={value}
        options={options}
        searchable={generators.length > 6}
        checks={false}
        align={plain ? "left" : "right"}
        portal
        pinned={() => ({
          value: SET_UP,
          label: "Set up a workflow",
          icon: <Plus size={14} className="text-muted" />,
        })}
        onChange={(v) => (v === SET_UP ? navigate("/generate/workflows/new") : onChange(v))}
        trigger={({ open }) => (
          <span
            className={cn(
              "max-w-full items-center",
              plain
                ? cn("-my-0.5 flex gap-1 rounded-md px-1 py-0.5 text-xs font-medium text-neutral-200 hover:bg-line hover:text-neutral-100", open && "bg-line")
                : cn("inline-flex h-8 gap-2 rounded-lg border border-line bg-raised px-3 text-sm text-neutral-100 hover:border-line-strong", open && "border-brand-500/70"),
            )}
          >
            <span className="truncate">
              {chosen?.name ?? "Built-in"}
            </span>
            <ChevronDown size={plain ? 12 : 14} className={cn("shrink-0 transition-transform", plain ? "text-muted" : "text-faint", open && "rotate-180")} />
          </span>
        )}
        footer={
          <button
            type="button"
            // Mousedown would blur the list first; the click is what navigates (keys too).
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => navigate("/models?tab=workflows")}
            className="w-full rounded-md px-3 py-1.5 text-left text-sm text-muted hover:bg-white/[0.06] hover:text-neutral-100"
          >
            Manage workflows
          </button>
        }
      />
    </div>
  );
}
