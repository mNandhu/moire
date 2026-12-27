import { plural } from "@/lib/format";
import { Tooltip } from "@/components/ui/Tooltip";
import { cn } from "@/lib/cn";
import type { ModelPageData } from "../../lib/generate";
import { strengthBins } from "../../lib/modelPage";

/** Images at each strength a LoRA was used at, on a true scale, the usual
 * one lit. Drawn like the months under it. */
export function StrengthChart({ strength }: { strength: NonNullable<ModelPageData["strength"]> }) {
  const bins = strengthBins(strength.values);
  const peak = Math.max(...bins.map((b) => b.count));
  const usual = bins.reduce((a, b) => (b.count > a.count ? b : a));
  return (
    <section>
      <h2 className="mb-2 text-2xs uppercase tracking-wider text-faint">Strength</h2>
      {/* A few strengths are a few bars, not a few blocks. */}
      <div style={{ maxWidth: `${bins.length * 1.75}rem` }}>
      <div className="flex h-14 items-end gap-0.5" role="img" aria-label={`Images at each strength, most at ${strength.usual}`}>
        {bins.map((b) => (
          <Tooltip key={b.value} bubble side="up" className="h-full flex-1 items-end"
            content={`${b.value}: ${plural(b.count, "image")}${b.average != null ? `, ★ ${b.average.toFixed(1)}` : ""}`}>
            <div className={cn("w-full rounded-sm", !b.count ? "bg-line" : b === usual ? "bg-brand-300" : "bg-brand-600/70")}
              style={{ height: b.count ? `${Math.max(8, (b.count / peak) * 100)}%` : "2px" }} />
          </Tooltip>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-2xs tabular-nums text-faint">
        <span>{bins[0].value}</span>
        <span>{bins[bins.length - 1].value}</span>
      </div>
      </div>
    </section>
  );
}
