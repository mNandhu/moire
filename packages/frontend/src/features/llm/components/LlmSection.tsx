import { useEffect, useRef, useState } from "react";
import { Section } from "@/components/ui/Card";
import { Badge, Button, Checkbox, Input, Picker, Tooltip } from "@/components/ui";
import { useToast } from "@/components/ui/Toasts";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useLocalPref } from "@/hooks/useLocalPref";
import { Switch } from "@/components/ui/Switch";
import { cn } from "@/lib/cn";
import { useVariant, VariantChip, type Variant } from "./Prototype";
import type { LlmSettings } from "../lib/llmApi";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import {
  KEY_MASK,
  useConnectLlm,
  useLlmConnection,
  useLlmModels,
  useLlmSettings,
  useLlmStatus,
  useSaveLlmSettings,
  type LlmConnection,
  type LlmProvider,
} from "../lib/llmApi";

const EMPTY: LlmConnection = { provider: "", model: "", base_url: "", api_key: "", ca_bundle: "" };
const pick = (c: LlmConnection): LlmConnection => ({
  provider: c.provider,
  model: c.model,
  base_url: c.base_url,
  api_key: c.api_key,
  ca_bundle: c.ca_bundle,
});
const same = (a: LlmConnection, b: LlmConnection) => JSON.stringify(pick(a)) === JSON.stringify(pick(b));

/** Whether the form has what the provider needs to be asked for its models. */
function reachable(f: LlmConnection, p: LlmProvider | undefined): boolean {
  if (!p || !p.installed) return false;
  if (p.address && !f.base_url.trim() && !p.default_address) return false;
  return p.key !== "required" || !!f.api_key.trim();
}

/** Whether the form can be saved: a hosted provider also needs its model. */
const complete = (f: LlmConnection, p: LlmProvider | undefined) =>
  reachable(f, p) && (!!p?.address || !!f.model.trim());

/** The stored key goes only where it was saved for: same provider, same address. */
const sameTarget = (f: LlmConnection, saved: LlmConnection | undefined) =>
  !!saved && f.provider === saved.provider && f.base_url.trim().replace(/\/+$/, "") === saved.base_url;

/** The saved connection's state: the model and whether it sees images. */
function StatusLine() {
  const { data: status } = useLlmStatus();
  if (!status) return <span className="text-xs text-faint">Checking…</span>;
  if (!status.configured) return <Badge tone="neutral">Not set up</Badge>;
  if (!status.ok)
    return (
      <Tooltip content={status.error}>
        <Badge tone="danger">Can't connect</Badge>
      </Tooltip>
    );
  return (
    <span className="flex min-w-0 items-center gap-2 text-xs">
      <span className="truncate text-neutral-200">{status.model}</span>
      <Badge tone={status.vision ? "success" : "neutral"}>{status.vision ? "Sees images" : "Text only"}</Badge>
    </span>
  );
}

/** Which provider and model Moiré talks to, saved together by Save and test. */
const HOSTED_OK = {
  parse: (raw: string) => {
    try {
      const ids: unknown = JSON.parse(raw);
      return Array.isArray(ids) ? ids.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  },
  serialize: (ids: string[]) => JSON.stringify(ids),
};

function Connection() {
  const toast = useToast();
  const confirm = useConfirm();
  const [hostedOk, setHostedOk] = useLocalPref<string[]>("moire.llm.hostedOk", [], HOSTED_OK);
  const { data } = useLlmConnection();
  const [form, setForm] = useState<LlmConnection>(EMPTY);
  // Follow the stored connection only when it changes (a save, a first load):
  // a refetch must not wipe what is being typed.
  const synced = useRef<LlmConnection | null>(null);
  useEffect(() => {
    if (!data || (synced.current && same(synced.current, data))) return;
    synced.current = pick(data);
    setForm(pick(data));
  }, [data]);

  const providers = data?.providers ?? [];
  const p = providers.find((x) => x.id === form.provider);
  const dirty = !!data && !same(form, data);
  const set = (patch: Partial<LlmConnection>) => setForm((f) => ({ ...f, ...patch }));

  // Typing an address or a key settles before the models are asked for. A
  // key field cleared by focusing it still means the stored key.
  const settled = useDebouncedValue(form, 500);
  const asked =
    !settled.api_key && data?.api_key === KEY_MASK && sameTarget(settled, data) ? { ...settled, api_key: KEY_MASK } : settled;
  const askedReady = reachable(asked, providers.find((x) => x.id === asked.provider));
  const models = useLlmModels(asked, askedReady);
  const listed = models.data?.models ?? [];
  const options = [
    ...(p?.address ? [{ value: "", label: "Server's default" }] : []),
    ...listed.map((m) => ({ value: m, label: m })),
    ...(form.model && !listed.includes(form.model) ? [{ value: form.model, label: form.model }] : []),
  ];

  const connect = useConnectLlm();
  const run = async () => {
    // A hosted provider gets the user's images: said once per provider.
    if (dirty && p && !p.address && !hostedOk.includes(p.id)) {
      const ok = await confirm({
        title: `Send images to ${p.label}?`,
        message: `Checks and the prompt assistant send ${p.label} thumbnails of your images with their prompts and tags. A server you run yourself keeps them on your network.`,
        confirmLabel: `Use ${p.label}`,
        tone: "warning",
      });
      if (!ok) return;
      setHostedOk((ids) => [...ids, p.id]);
    }
    connect.mutate(dirty ? form : null, {
      onSuccess: ({ saved, status }) => {
        const prefix = saved ? "Saved. " : "";
        if (!status.configured) toast.push(saved ? "Saved" : "Not set up", saved ? "success" : "error");
        else if (status.ok) toast.push(`${prefix}Connected to ${status.model}`, "success");
        else toast.push(`${prefix}Can't connect: ${status.error}`, "error");
      },
      onError: (e) => toast.push(e.message, "error"),
    });
  };

  const https = form.base_url.trim().startsWith("https://");
  return (
    <fieldset disabled={!data} className="min-w-0">
      <Section
        title="Connection"
        actions={
          dirty ? (
            <Badge tone="warning">Unsaved changes</Badge>
          ) : data?.env ? (
            <Tooltip content="From the LLM settings in Moiré's .env file. Saving a connection here replaces it.">
              <StatusLine />
            </Tooltip>
          ) : (
            <StatusLine />
          )
        }
      >
        <div className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <div className="mb-1.5 text-xs font-medium text-muted">Provider</div>
              <Picker
                aria-label="Provider"
                value={form.provider}
                placeholder="Not set"
                options={[
                  { value: "", label: "Not set" },
                  ...providers.map((x) => ({
                    value: x.id,
                    label: x.label,
                    dim: !x.installed,
                    hint: x.installed ? undefined : "Not installed",
                  })),
                ]}
                onChange={(id) => {
                  if (id === form.provider) return;
                  // Back to the saved provider: its saved fields (and key) again.
                  if (data && id === data.provider) return setForm(pick(data));
                  const next = providers.find((x) => x.id === id);
                  set({ provider: id, model: "", api_key: "", ca_bundle: "", base_url: next?.default_address ?? "" });
                }}
              />
            </div>
            {p && p.installed && (
              <div>
                <div className="mb-1.5 text-xs font-medium text-muted">Model</div>
                {listed.length || models.isFetching ? (
                  <Picker
                    aria-label="Model"
                    value={form.model}
                    placeholder={models.isFetching ? "Loading models…" : "Choose a model"}
                    options={options}
                    searchable={options.length > 8}
                    onChange={(model) => set({ model })}
                  />
                ) : (
                  <Tooltip
                    className="flex"
                    content={models.error ? `Couldn't list models: ${models.error.message}` : undefined}
                  >
                    <Input
                      aria-label="Model"
                      value={form.model}
                      placeholder={p.address ? "Server's default" : "Model name"}
                      onChange={(e) => set({ model: e.target.value })}
                      className="font-mono"
                    />
                  </Tooltip>
                )}
              </div>
            )}
            {p && !p.installed && (
              <div className="flex items-end">
                <Tooltip content={`Install ${p.package} in Moiré's Python environment to use ${p.label}.`}>
                  <Badge tone="warning">Not installed</Badge>
                </Tooltip>
              </div>
            )}
          </div>
          {p?.address && (
            <div>
              <label htmlFor="llm-address" className="mb-1.5 block text-xs font-medium text-muted">
                Address
              </label>
              <Input
                id="llm-address"
                value={form.base_url}
                placeholder={p.default_address || "http://127.0.0.1:8000/v1"}
                // A new address doesn't get the stored key: it is typed again.
                onChange={(e) => {
                  const next = { ...form, base_url: e.target.value };
                  set({ base_url: next.base_url, ...(form.api_key === KEY_MASK && !sameTarget(next, data) ? { api_key: "" } : {}) });
                }}
                className="font-mono"
              />
            </div>
          )}
          {p && p.key !== "none" && (
            <div>
              <label htmlFor="llm-key" className="mb-1.5 block text-xs font-medium text-muted">
                {p.key === "optional" ? "API key (optional)" : "API key"}
              </label>
              <Input
                id="llm-key"
                type={form.api_key === KEY_MASK ? "text" : "password"}
                value={form.api_key}
                autoComplete="off"
                onFocus={() => form.api_key === KEY_MASK && set({ api_key: "" })}
                // Left empty: keep the stored key rather than erase it.
                onBlur={() => !form.api_key && data?.api_key === KEY_MASK && sameTarget(form, data) && set({ api_key: KEY_MASK })}
                onChange={(e) => set({ api_key: e.target.value })}
                className="font-mono"
              />
            </div>
          )}
          {p?.address && https && (
            <div>
              <label htmlFor="llm-cert" className="mb-1.5 block text-xs font-medium text-muted">
                <Tooltip content="For a self-signed certificate: the PEM file to trust for this server">
                  <span>TLS certificate (optional)</span>
                </Tooltip>
              </label>
              <Input
                id="llm-cert"
                value={form.ca_bundle}
                placeholder="/path/to/server.crt"
                onChange={(e) => set({ ca_bundle: e.target.value })}
                className="font-mono"
              />
            </div>
          )}
          <div className="flex justify-end gap-2">
            {dirty && data && (
              <Button variant="ghost" onClick={() => setForm(pick(data))} disabled={connect.isPending}>
                Discard
              </Button>
            )}
            <Button
              variant={dirty ? "primary" : "secondary"}
              onClick={() => void run()}
              disabled={connect.isPending || (dirty ? !!form.provider && !complete(form, p) : !data?.provider && !data?.env)}
            >
              {dirty ? "Save and test" : "Test"}
            </Button>
          </div>
        </div>
      </Section>
    </fieldset>
  );
}

// PROTOTYPE: how many switches Generate's LLM settings take.
const TOGGLES: readonly Variant<"five" | "switch" | "three">[] = [
  { id: "five", label: "Five checkboxes (now)" },
  { id: "switch", label: "Switch, then which images" },
  { id: "three", label: "Off / Last / Every" },
];

type Checks = "off" | "last" | "every";
const checksOf = (s: LlmSettings): Checks => (!s.check_generated ? "off" : s.check_all ? "every" : "last");
/** Checking new images brings its insights and corrections with it. */
const withChecks = (s: LlmSettings, c: Checks): LlmSettings => ({
  ...s,
  check_generated: c !== "off",
  check_all: c === "every",
  show_insights: c !== "off",
  suggest_fixes: c !== "off",
});

function Segmented<T extends string>({ value, options, onChange, disabled, label }: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <div role="radiogroup" aria-label={label} className={cn("inline-flex gap-0.5 rounded-lg border border-line bg-canvas p-0.5", disabled && "opacity-50")}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={value === v}
          disabled={disabled}
          onClick={() => onChange(v)}
          className={cn("h-7 rounded-md px-3 text-xs", value === v ? "bg-raised text-neutral-50" : "text-muted hover:text-neutral-100")}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/** One setting: its name on the left, its control on the right. */
function SettingRow({ label, children, why }: { label: string; children: React.ReactNode; why?: string | null }) {
  const row = (
    <div className="flex min-h-9 items-center justify-between gap-4 py-1">
      <span className={cn("text-sm", why ? "text-faint" : "text-neutral-100")}>{label}</span>
      {children}
    </div>
  );
  return why ? <Tooltip content={why}>{row}</Tooltip> : row;
}

function FewerToggles({ variant, settings, off, busy, save }: {
  variant: "switch" | "three";
  settings: LlmSettings;
  off: string | null;
  busy: boolean;
  save: (s: LlmSettings) => void;
}) {
  const checks = checksOf(settings);
  return (
    <div className="divide-y divide-line/60">
      {variant === "switch" ? (
        <>
          <SettingRow label="Check new images" why={off}>
            <Switch size="md" aria-label="Check new images" on={checks !== "off"} disabled={!!off || busy}
              onChange={(on) => save(withChecks(settings, on ? "last" : "off"))} />
          </SettingRow>
          {checks !== "off" && (
            <SettingRow label="Which images">
              <Segmented label="Which images" value={checks === "every" ? "every" : "last"} disabled={!!off || busy}
                options={[["last", "Last of each request"], ["every", "Every image"]]}
                onChange={(v) => save(withChecks(settings, v))} />
            </SettingRow>
          )}
        </>
      ) : (
        <SettingRow label="Check new images" why={off}>
          <Segmented label="Check new images" value={checks} disabled={!!off || busy}
            options={[["off", "Off"], ["last", "Last image"], ["every", "Every image"]]}
            onChange={(v) => save(withChecks(settings, v))} />
        </SettingRow>
      )}
      <SettingRow label="Attach the latest output to assistant requests" why={off}>
        <Switch size="md" aria-label="Attach the latest output to assistant requests" on={settings.attach_latest}
          disabled={!!off || busy} onChange={(on) => save({ ...settings, attach_latest: on })} />
      </SettingRow>
    </div>
  );
}

const TASTE_LABEL = "Write prompts in my taste";

/** Whether Write gets what sets the user's liked images apart. Kept for the
 * kind of connection in use: off at first for a hosted provider, so the
 * profile only goes to a company when the user sends it. */
function Taste({ settings, busy, save, checkbox, off }: {
  settings: LlmSettings;
  busy: boolean;
  save: (s: LlmSettings) => void;
  checkbox: boolean;
  off: string | null;
}) {
  const control = checkbox ? (
    <Checkbox id="llm_use_taste" checked={settings.use_taste} label={TASTE_LABEL} disabled={!!off || busy}
      onChange={(v) => save({ ...settings, use_taste: v })} />
  ) : (
    <SettingRow label={TASTE_LABEL} why={off}>
      <Switch size="md" aria-label={TASTE_LABEL} on={settings.use_taste} disabled={!!off || busy}
        onChange={(on) => save({ ...settings, use_taste: on })} />
    </SettingRow>
  );
  return (
    <Tooltip content={off ?? "Tags your 4 and 5 star images favour. Set apart for hosted providers and your own server."}>
      <div className={cn(!checkbox && "border-t border-line/60")}>{control}</div>
    </Tooltip>
  );
}

/** Settings: the LLM Moiré talks to, and what it does on its own. */
export function LlmSection() {
  const toggles = useVariant(TOGGLES);
  const { data: status } = useLlmStatus();
  const { data: settings } = useLlmSettings();
  const save = useSaveLlmSettings();
  const vision = !!status?.configured && status.ok && status.vision;
  return (
    <div className="space-y-4">
      <Connection />
      <Section
        title={
          <Tooltip content="Analysis and attachments send a thumbnail and the prompt to the model above.">
            <span>Generate</span>
          </Tooltip>
        }
      >
        <VariantChip variants={TOGGLES} what="Toggles" />
        {settings && toggles !== "five" && (
          <FewerToggles
            variant={toggles}
            settings={settings}
            busy={save.isPending}
            save={(next) => save.mutate(next)}
            off={!status?.configured ? "Set up a model above first" : !vision ? "Needs a model that can see images" : null}
          />
        )}
        {settings && toggles === "five" && ([
          ["check_generated", "Analyze the last image of each completed request"],
          ["check_all", "Analyze every image in multi-image requests"],
          ["show_insights", "Show insights beneath generated images"],
          ["suggest_fixes", "Offer prompt corrections in insights"],
          ["attach_latest", "Include the latest output in assistant requests by default"],
        ] as const).map(([key, label]) => {
          const why = !status?.configured
            ? "Set up a model above first"
            : !vision
              ? "Needs a model that can see images"
              : key === "check_all" && !settings.check_generated
                ? "Turn on analyzing the last image first"
                : key === "suggest_fixes" && !settings.show_insights
                  ? "Turn on showing insights first"
                  : null;
          const box = (
            <Checkbox key={key} id={`llm_${key}`} checked={settings[key]} label={label}
              disabled={!!why || save.isPending}
              onChange={(v) => save.mutate({ ...settings, [key]: v })} />
          );
          return why ? (
            <Tooltip key={key} content={why}>
              <div>{box}</div>
            </Tooltip>
          ) : box;
        })}
        {settings && (
          <Taste settings={settings} busy={save.isPending} save={(next) => save.mutate(next)}
            checkbox={toggles === "five"} off={!status?.configured ? "Set up a model above first" : null} />
        )}
      </Section>
    </div>
  );
}
