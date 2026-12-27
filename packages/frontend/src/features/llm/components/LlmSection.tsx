import { useRef, useState } from "react";
import { ChevronsUpDown, Ellipsis, FileUp, Plus, ShieldCheck, Trash2 } from "lucide-react";
import { Section } from "@/components/ui/Card";
import { Badge, Button, Input, Picker, Tooltip } from "@/components/ui";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { InlineRename } from "@/components/ui/InlineRename";
import { useToast } from "@/components/ui/Toasts";
import { useConfirm } from "@/components/ui/ConfirmDialog";
import { useLocalPref } from "@/hooks/useLocalPref";
import { Switch } from "@/components/ui/Switch";
import { NumberStepper } from "@/features/generate/components/fields";
import { cn } from "@/lib/cn";
import { errorText } from "@/lib/api";
import { useDebouncedValue } from "@/hooks/useDebouncedValue";
import { modelState } from "../lib/llmState";
import { About } from "./MemoryEditor";
import {
  KEY_MASK,
  type LlmSettings,
  useConnectLlm,
  useLlmConnection,
  useLlmModels,
  useLlmProfiles,
  useLlmSettings,
  useLlmStatus,
  useSaveLlmSettings,
  type ConnectionInfo,
  type LlmConnection,
  type LlmProvider,
  MAX_PARALLEL,
} from "../lib/llmApi";

const EMPTY: LlmConnection = { provider: "", model: "", base_url: "", api_key: "", ca_bundle: "", max_output_tokens: null, max_parallel: null };
const pick = (c: LlmConnection): LlmConnection => ({
  provider: c.provider,
  model: c.model,
  base_url: c.base_url,
  api_key: c.api_key,
  ca_bundle: c.ca_bundle,
  max_output_tokens: c.max_output_tokens ?? null,
  max_parallel: c.max_parallel ?? null,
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
  (f.max_output_tokens == null || (Number.isInteger(f.max_output_tokens) && f.max_output_tokens > 0 && f.max_output_tokens <= 1048576)) &&
  reachable(f, p) && (!!p?.address || !!f.model.trim());

/** The stored key goes only where it was saved for: same provider, same address. */
const sameTarget = (f: LlmConnection, saved: LlmConnection | undefined) =>
  !!saved && f.provider === saved.provider && f.base_url.trim().replace(/\/+$/, "") === saved.base_url;

/** The saved connection's state: the model and whether it sees images. */
function StatusLine() {
  const query = useLlmStatus();
  const status = query.data;
  if (!status || modelState(query).kind === "checking") return <span className="text-xs text-faint">Checking…</span>;
  const [tone, label, more] = !status.configured
    ? ["bg-neutral-500", "Not set up", null]
    : !status.ok
      ? ["bg-red-500", "Can't connect", status.error]
      : ["bg-emerald-400", "Connected", `${status.model} · ${status.vision ? "Sees images" : "Text only"}`];
  return (
    <span className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-1 text-sm">
      <span className={cn("h-2 w-2 rounded-full", tone)} />
      <span className={status.configured && !status.ok ? "text-red-200" : "text-neutral-100"}>{label}</span>
      {more && <span className="col-start-2 text-xs text-muted [overflow-wrap:anywhere]">{more}</span>}
    </span>
  );
}

/** The saved connections: the one in use by name (renamed in place), a
 * switch between them, a new one, and removing it. */
function Profiles({ data, busy }: { data: ConnectionInfo; busy: boolean }) {
  const toast = useToast();
  const confirm = useConfirm();
  const profiles = useLlmProfiles();
  const providers = data.providers;
  const off = busy || profiles.isPending;
  const run = (o: Parameters<typeof profiles.mutate>[0]) =>
    profiles.mutate(o, { onError: (e) => toast.push(errorText(e), "error") });
  const remove = async () => {
    const ok = await confirm({
      title: `Delete ${data.name}?`,
      message: "Its address, key and certificate go with it.",
      confirmLabel: "Delete",
      tone: "danger",
    });
    if (ok) run({ op: "delete", id: data.id });
  };
  return (
    <div className="flex min-w-0 items-center gap-2">
      {data.id ? (
        <InlineRename className="min-w-0" textClassName="truncate font-medium" label="connection" value={data.name}
          onCommit={(name) => name && name !== data.name && run({ op: "rename", id: data.id, name })} />
      ) : (
        <span className="text-sm text-muted">No saved connections</span>
      )}
      {data.profiles.length > 1 && (
        <Picker aria-label="Switch connection" value={data.active} disabled={off}
          options={data.profiles.map((x) => ({
            value: x.id,
            label: x.name,
            hint: [providers.find((p) => p.id === x.provider)?.label, x.model].filter(Boolean).join(" · ") || "Not set up",
          }))}
          onChange={(id) => id !== data.active && run({ op: "use", id })}
          trigger={() => (
            <span className="flex h-7 w-7 items-center justify-center rounded-md text-muted hover:bg-raised">
              <ChevronsUpDown size={15} />
            </span>
          )} />
      )}
      <Button className="ml-auto shrink-0" size="sm" variant="ghost" disabled={off} onClick={() => run({ op: "add", name: "" })}>
        <Plus size={14} /> New connection
      </Button>
      {data.id && (
        <DropdownMenu aria-label="Connection options" size="sm" icon={<Ellipsis size={16} />} items={[
          { label: "Delete connection", variant: "danger", icon: <Trash2 size={14} />, onClick: () => void remove() },
        ]} />
      )}
    </div>
  );
}

/** The certificate a self-signed server is checked against: pasted PEM
 * text or a file's path, or read from a file. */
function Certificate({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const toast = useToast();
  const file = useRef<HTMLInputElement>(null);
  const pem = value.includes("-----BEGIN");
  const [editing, setEditing] = useState(false);
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-2">
        <label htmlFor="llm-cert" className="text-xs font-medium text-muted">
          <Tooltip content="For a self-signed server: the certificate to trust, as PEM text or a file's path on the machine running Moiré">
            <span>TLS certificate (optional)</span>
          </Tooltip>
        </label>
        <Button className="ml-auto" size="sm" variant="ghost" onClick={() => file.current?.click()}>
          <FileUp size={14} /> From file
        </Button>
        {value && (
          <Button size="sm" variant="ghost" onClick={() => { onChange(""); setEditing(false); }}>
            Remove
          </Button>
        )}
        <input ref={file} type="file" accept=".pem,.crt,.cer,.ca-bundle" className="hidden" aria-label="Certificate file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (!f) return;
            const text = (await f.text()).trim();
            if (!text.includes("-----BEGIN")) return toast.push(`${f.name} isn't a PEM certificate`, "error");
            setEditing(false);
            onChange(text);
          }} />
      </div>
      {pem && !editing ? (
        <button type="button" id="llm-cert" onClick={() => setEditing(true)} aria-label="TLS certificate (optional)"
          className="flex h-9 w-full items-center gap-2 rounded-lg border border-line bg-canvas px-3 text-left text-sm text-neutral-100 hover:border-line-strong">
          <ShieldCheck size={14} className="shrink-0 text-emerald-300" />
          <span className="mr-auto">Certificate added</span>
          <span className="text-xs text-muted">Edit</span>
        </button>
      ) : (
        <textarea
          id="llm-cert"
          autoFocus={editing}
          value={value}
          rows={pem ? 4 : 1}
          spellCheck={false}
          placeholder="-----BEGIN CERTIFICATE-----"
          // Folded only as loaded: a pasted one stays open.
          onChange={(e) => { setEditing(true); onChange(e.target.value); }}
          className="block w-full resize-y rounded-lg border border-line bg-canvas px-3 py-2 font-mono text-xs text-neutral-100 placeholder:text-faint focus:border-brand-400 focus:outline-none"
        />
      )}
    </div>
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
  // Another connection switched to is its own form, even with the same fields.
  // Sync before committing the layout so a Memory link lands below the full form.
  const [synced, setSynced] = useState<{ id: string; connection: LlmConnection } | null>(null);
  if (data && (!synced || synced.id !== data.id || !same(synced.connection, data))) {
    const connection = pick(data);
    setSynced({ id: data.id, connection });
    setForm(connection);
  }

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
    connect.mutate(dirty ? { ...form, max_output_tokens: form.max_output_tokens ?? 0, max_parallel: form.max_parallel ?? 0 } : null, {
      onSuccess: ({ saved, status }) => {
        const prefix = saved ? "Saved. " : "";
        if (!status.configured) toast.push(saved ? "Saved" : "Not set up", saved ? "success" : "error");
        else if (status.ok) toast.push(`${prefix}Connected to ${status.model}`, "success");
        else toast.push(`${prefix}Can't connect: ${status.error}`, "error");
      },
      onError: (e) => toast.push(errorText(e), "error"),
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
          {data && <Profiles data={data} busy={connect.isPending} />}
          <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))]">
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
                  set({ provider: id, model: "", api_key: "", ca_bundle: "", max_output_tokens: null, max_parallel: null, base_url: next?.default_address ?? "" });
                }}
              />
            </div>
            {p && p.installed && (
              <div>
                <div className="mb-1.5 text-xs font-medium text-muted">
                  <Tooltip content="The one used unless another is picked where you chat">
                    <span>Default model</span>
                  </Tooltip>
                </div>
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
                    content={models.error ? `Couldn't list models: ${errorText(models.error)}` : undefined}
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
          {p && (p.address || p.key !== "none") && (
            <div className="grid gap-4 grid-cols-[repeat(auto-fill,minmax(min(100%,11rem),1fr))]">
              {p.address && (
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
              {p.key !== "none" && (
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
            </div>
          )}
          {p?.address && (https || !!form.ca_bundle) && (
            <Certificate key={data?.id} value={form.ca_bundle} onChange={(ca_bundle) => set({ ca_bundle })} />
          )}
          {p && <div className="space-y-1">
            <label className="block text-xs font-medium text-muted" htmlFor="output-tokens">
              <Tooltip content="The most one model call may write. The server may allow less.">
                <span>Max output tokens</span>
              </Tooltip>
            </label>
            <Input id="output-tokens" type="number" min={1} max={1048576} step={1} className="w-40"
              placeholder="Automatic" value={form.max_output_tokens ?? ""}
              onChange={e => set({ max_output_tokens: e.target.value === "" ? null : Number(e.target.value) })} />
          </div>}
          <div className="flex items-end gap-2">
            {p && (
              <div className="mr-auto">
                <Tooltip content="Model calls sent together. A server you run often answers one at a time.">
                  <span className="mb-1.5 block w-fit text-xs font-medium text-muted">Calls at once</span>
                </Tooltip>
                <NumberStepper label="Calls at once" hideLabel compact step={1} min={1} max={MAX_PARALLEL}
                  value={form.max_parallel ?? (p.address ? 1 : 4)}
                  // The default is no saved number: it follows the provider.
                  onChange={(n) => set({ max_parallel: n === (p.address ? 1 : 4) ? null : n })} />
              </div>
            )}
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

type Checks = "off" | "last" | "every";
const checksOf = (s: LlmSettings): Checks => (!s.check_generated ? "off" : s.check_all ? "every" : "last");
const withChecks = (s: LlmSettings, c: Checks): LlmSettings => ({
  ...s,
  check_generated: c !== "off",
  check_all: c === "every",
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
function SettingRow({ label, children, why, about }: { label: string; children: React.ReactNode; why?: string | null; about?: string }) {
  const row = (
    <div className={cn("flex min-h-9 items-center justify-between gap-y-1 py-1", about ? "flex-wrap gap-x-2 whitespace-nowrap" : "gap-x-4")}>
      <span className={cn("flex items-center gap-1 text-sm", why ? "text-faint" : "text-neutral-100")}>
        {label}
        {about && !why && <About what={label.toLowerCase()}>{about}</About>}
      </span>
      {children}
    </div>
  );
  return why ? <Tooltip content={why} className="block">{row}</Tooltip> : row;
}

/** Which new images get checked (each check also shows its insights and
 * fixes), and whether assistant requests attach the latest output. */
function GenerateToggles({ settings, off, busy, save }: {
  settings: LlmSettings;
  off: string | null;
  busy: boolean;
  save: (s: LlmSettings) => void;
}) {
  return (
    <div className="divide-y divide-line/60">
      <SettingRow label="Check new images" why={off} about="Each check sends a small copy of the image and its prompt to the model above, hosted or not. Images from private turns never go to a hosted model.">
        <Segmented label="Check new images" value={checksOf(settings)} disabled={!!off || busy}
          options={[["off", "Off"], ["last", "Last image"], ["every", "Every image"]]}
          onChange={(v) => save(withChecks(settings, v))} />
      </SettingRow>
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
function Taste({ settings, busy, save, off }: {
  settings: LlmSettings;
  busy: boolean;
  save: (s: LlmSettings) => void;
  off: string | null;
}) {
  return (
    <Tooltip className="block" content={off ?? "Tags your 4 and 5 star images favour. Set apart for hosted providers and your own server."}>
      <div className="border-t border-line/60">
        <SettingRow label={TASTE_LABEL}>
          <Switch size="md" aria-label={TASTE_LABEL} on={settings.use_taste} disabled={!!off || busy}
            onChange={(on) => save({ ...settings, use_taste: on })} />
        </SettingRow>
      </div>
    </Tooltip>
  );
}

/** Settings: the LLM Moiré talks to, and what it does on its own. */
export function LlmSection() {
  const { data: status } = useLlmStatus();
  const { data: settings } = useLlmSettings();
  const saving = useSaveLlmSettings();
  const toast = useToast();
  const save = (next: LlmSettings) =>
    saving.mutate(next, { onError: (e) => toast.push(`Couldn't save the setting: ${errorText(e)}`, "error") });
  const vision = !!status?.configured && status.ok && status.vision;
  return (
    <div className="space-y-4">
      <Connection />
      <Section
        title={
          <Tooltip content="Checks and attachments send a thumbnail and the prompt to the model above.">
            <span>Generate</span>
          </Tooltip>
        }
      >
        {settings && (
          <>
            <GenerateToggles
              settings={settings}
              busy={saving.isPending}
              save={save}
              off={!status?.configured ? "Set up a model above first" : !vision ? "Needs a model that can see images" : null}
            />
            <Taste settings={settings} busy={saving.isPending} save={save}
              off={!status?.configured ? "Set up a model above first" : null} />
          </>
        )}
      </Section>
    </div>
  );
}
