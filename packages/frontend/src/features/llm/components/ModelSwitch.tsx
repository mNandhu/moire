import { useState } from "react";
import { ChevronDown, ChevronRight, Loader2 } from "lucide-react";
import { Picker } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { useUndrawn } from "@/hooks/useUndrawn";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { useLlmConnection, useLlmProfiles, useProfileModels } from "../lib/llmApi";

const DEFAULT = "Server's default";
/** Before a connection's id, among model names. */
const OTHER = "connection:";
/** `google/gemma-4` on its button: the model, not whose it is. */
const short = (model: string) => model.slice(model.lastIndexOf("/") + 1);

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
export function ModelSwitch({ className, disabled, checking, providerClassName }: {
  className?: string;
  disabled?: boolean;
  /** The model just picked is being checked (modelState): another can still be. */
  checking?: boolean;
  /** Can hide the provider in a tight row: the model's menu then lists the
   * other providers too. */
  providerClassName?: string;
}) {
  const toast = useToast();
  const [oneMenu, provider] = useUndrawn<HTMLDivElement>();
  const { data } = useLlmConnection();
  const profiles = useLlmProfiles();
  const [wanted, setWanted] = useState(false);
  const active = data?.profiles.find((p) => p.id === data.in_use && p.provider);
  const models = useProfileModels(active?.id, wanted);
  const saved = data?.profiles.filter((p) => p.provider) ?? [];
  if (!data || !saved.length) return null;

  const off = disabled || profiles.isPending;
  const switchTo = (id: string, model = "") =>
    profiles.mutate({ op: "use", id, model }, { onError: (e) => toast.push(errorText(e), "error") });
  const model = data.in_use_model || active?.model || "";
  const listed = models.data?.models ?? [];
  const modelOptions = [
    { value: active?.model ?? "", label: active?.model || DEFAULT, hint: "Default" },
    ...listed.filter((m) => m !== active?.model).map((m) => ({ value: m, label: m })),
    ...(model && model !== active?.model && !listed.includes(model) ? [{ value: model, label: model }] : []),
  ];

  const others = oneMenu ? saved.filter((p) => p.id !== active?.id) : [];
  const menu = others.length ? [
    ...(active ? modelOptions.map((o) => ({ ...o, group: active.name })) : []),
    ...others.map((p) => ({ value: OTHER + p.id, label: p.name, hint: p.model || DEFAULT, group: "Other providers" })),
  ] : modelOptions;
  const pick = (m: string) => {
    if (oneMenu && m.startsWith(OTHER)) switchTo(m.slice(OTHER.length));
    else if (active && m !== model) switchTo(active.id, m === active.model ? "" : m);
  };

  return (
    <div className={cn("flex min-w-0 items-center gap-2", className)}>
      <div ref={provider} className={cn("min-w-0 max-w-[45%] shrink-0", providerClassName)}>
        <Picker aria-label="Provider" current={active?.name ?? "none"} value={active?.id ?? ""} side="up" disabled={off}
          options={saved.map((p) => ({ value: p.id, label: p.name, hint: p.model || DEFAULT }))}
          onChange={(id) => id !== data.in_use && switchTo(id)}
          trigger={({ open }) => <Trigger text={active?.name ?? "No provider"} open={open} dim />} />
      </div>
      {(active || oneMenu) && <ChevronRight size={12} aria-hidden className={cn("-mx-1 shrink-0 text-faint", providerClassName)} />}
      <span role="status" className="sr-only">{checking && "Checking the model…"}</span>
      {(active || oneMenu) && (
        <div className="min-w-0" onPointerEnter={() => setWanted(true)} onFocus={() => setWanted(true)}>
          <Picker aria-label="Model" current={active ? model || DEFAULT : "none"} value={active ? model : ""} side="up" align={oneMenu ? "right" : undefined} disabled={off}
            placeholder={models.isFetching ? "Loading models…" : undefined}
            options={menu} searchable={menu.length > 8}
            footer={models.error ? <p className="px-3 py-2 text-xs text-muted">Couldn't list models</p> : undefined}
            onChange={pick}
            trigger={({ open }) => <Trigger text={active ? short(model) || DEFAULT : "No provider"} open={open} busy={checking} />} />
        </div>
      )}
    </div>
  );
}
