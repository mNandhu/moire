import { useState } from "react";
import { ChevronDown, Loader2 } from "lucide-react";
import { Picker } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useLlmConnection, useLlmProfiles, useProfileModels } from "../lib/llmApi";

const DEFAULT = "Server's default";

function Trigger({ text, open, dim, busy }: { text: string; open: boolean; dim?: boolean; busy?: boolean }) {
  return (
    <span className={cn("flex min-w-0 items-center gap-1 text-xs hover:text-neutral-100", dim ? "text-faint" : "text-muted")}>
      <span className="truncate">{text}</span>
      {busy ? <Loader2 size={12} className="shrink-0 animate-spin text-brand-300" /> : <ChevronDown size={12} className={cn("shrink-0 transition-transform", open && "rotate-180")} />}
    </span>
  );
}

/** Which saved connection (provider) and which of its models the LLM
 * features use for now. A connection's own default model (Settings) stays
 * as saved; switching connection starts on it. Its models are asked for
 * once the model picker is reached for. */
export function ModelSwitch({ className, disabled, checking }: {
  className?: string;
  disabled?: boolean;
  /** The model just picked is being checked (modelState): another can still be. */
  checking?: boolean;
}) {
  const toast = useToast();
  const { data } = useLlmConnection();
  const profiles = useLlmProfiles();
  const [wanted, setWanted] = useState(false);
  const active = data?.profiles.find((p) => p.id === data.in_use && p.provider);
  const models = useProfileModels(active?.id, wanted);
  const saved = data?.profiles.filter((p) => p.provider) ?? [];
  if (!data || !saved.length) return null;

  const off = disabled || profiles.isPending;
  const use = (id: string, model = "") =>
    profiles.mutate({ op: "use", id, model }, { onError: (e) => toast.push(errorText(e), "error") });
  const model = data.in_use_model || active?.model || "";
  const listed = models.data?.models ?? [];
  const modelOptions = [
    { value: active?.model ?? "", label: active?.model || DEFAULT, hint: "Default" },
    ...listed.filter((m) => m !== active?.model).map((m) => ({ value: m, label: m })),
    ...(model && model !== active?.model && !listed.includes(model) ? [{ value: model, label: model }] : []),
  ];

  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <div className="min-w-0">
        <Picker aria-label="Provider" current={active?.name ?? "none"} value={active?.id ?? ""} side="up" disabled={off}
          options={saved.map((p) => ({ value: p.id, label: p.name, hint: p.model || DEFAULT }))}
          onChange={(id) => id !== data.in_use && use(id)}
          trigger={({ open }) => <Trigger text={active?.name ?? "No provider"} open={open} dim />} />
      </div>
      <span role="status" className="sr-only">{checking && "Checking the model…"}</span>
      {active && (
        <div className="min-w-0" onPointerEnter={() => setWanted(true)} onFocus={() => setWanted(true)}>
          <Picker aria-label="Model" current={model || DEFAULT} value={model} side="up" disabled={off}
            placeholder={models.isFetching ? "Loading models…" : undefined}
            options={modelOptions} searchable={modelOptions.length > 8}
            footer={models.error ? <p className="px-3 py-2 text-xs text-muted">Couldn't list models</p> : undefined}
            onChange={(m) => m !== model && use(active.id, m === active.model ? "" : m)}
            trigger={({ open }) => <Trigger text={model || DEFAULT} open={open} busy={checking} />} />
        </div>
      )}
    </div>
  );
}
