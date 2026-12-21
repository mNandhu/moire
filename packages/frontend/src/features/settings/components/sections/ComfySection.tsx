import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, RefreshCw, Settings2, X } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { Section } from "@/components/ui/Card";
import { Badge, Button, Checkbox, Input, Picker, Tooltip } from "@/components/ui";
import { ComfyStatusLine } from "@/features/generate/components/ComfyStatusLine";
import { TestBadge } from "@/features/generate/components/TestBadge";
import {
  GEN_KEY,
  HEADER_MASK,
  MODELS_KEY,
  SETTINGS_KEY,
  putSettings,
  refreshModels,
  setLoraChoice,
  useComfyModels,
  useComfySettings,
  useConnectComfy,
  useGenerators,
  type ComfySettings,
  type LoraMatch,
} from "@/features/generate/lib/generate";
import { useToast } from "@/components/ui/Toasts";
import { NumberStepper } from "@/features/generate/components/fields";
import { COUNT_MAX, DEFAULT_COUNT_KEY, DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { useLocalPref } from "@/hooks/useLocalPref";
import { PER_REQUEST_MAX } from "@/features/generate/lib/generationLimits";

type HeaderRow = { name: string; value: string };

/** Every workflow set up to run in Generate: its test state and setup page. */
function WorkflowsList() {
  const { data: generators } = useGenerators();
  const ref = useRef<HTMLSpanElement>(null);
  // "Manage workflows" lands here: a client-side route change doesn't scroll to the hash.
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#workflows" && generators) ref.current?.scrollIntoView({ block: "start" });
  }, [hash, generators]);
  const custom = (generators ?? []).filter((g) => g.kind === "custom");
  return (
    <Section
      title={
        <span id="workflows" ref={ref} className="scroll-mt-24">
          Workflows
        </span>
      }
      actions={
        <Link to="/generate/workflows/new" className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200">
          <Plus size={13} /> Set up a workflow
        </Link>
      }
    >
      {custom.length === 0 ? (
        <p className="text-sm text-faint">Only the built-in so far.</p>
      ) : (
        <ul className="divide-y divide-line">
          {custom.map((g) => (
            <li key={g._id} className="flex items-center gap-3 py-2 text-sm">
              <span className="min-w-0 flex-1 truncate text-neutral-100">{g.name}</span>
              <TestBadge gen={g} />
              <Link
                to={`/generate/workflows/${g._id}`}
                className="inline-flex items-center gap-1 text-xs text-brand-300 hover:text-brand-200"
              >
                <Settings2 size={13} /> Setup
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function MatchRow({ m, onPick }: { m: LoraMatch; onPick: (name: string) => void }) {
  let status: React.ReactNode;
  if (!m.files.length) status = <Badge tone="neutral">Not installed</Badge>;
  else if (!m.name) status = <Badge tone="warning">Choose one</Badge>;
  else status = <Badge tone="success">Matched</Badge>;
  return (
    <tr className="border-t border-line">
      <td className="py-2 pr-3 font-mono text-xs text-neutral-100">{m.stem}</td>
      <td className="py-2 pr-3 text-right tabular-nums text-xs text-muted">{m.images.toLocaleString()}</td>
      <td className="py-2 pr-3 text-xs">
        {m.files.length > 1 ? (
          <span>
            <Picker
              aria-label={`File for ${m.stem}`}
              value={m.name ?? ""}
              options={m.files.map((f) => ({ value: f, label: f }))}
              onChange={onPick}
              placeholder={`Choose one of ${m.files.length} files`}
            />
          </span>
        ) : (
          <span className="font-mono text-muted">{m.files[0] ?? "none"}</span>
        )}
      </td>
      <td className="py-2 text-right">{status}</td>
    </tr>
  );
}

/** ComfyUI: connection, output folder, installed models and LoRA matching. */
export function ComfySection() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: settings } = useComfySettings();
  const { data: models } = useComfyModels();
  const [address, setAddress] = useState("");
  const [caCert, setCaCert] = useState("");
  const [headers, setHeaders] = useState<HeaderRow[]>([]);
  const [outputPath, setOutputPath] = useState("");
  const [outputRoot, setOutputRoot] = useState("");
  const [perRequest, setPerRequest] = useState(1);
  const [defaultImages, setDefaultImages] = useLocalPref(DEFAULT_COUNT_KEY, DEFAULT_FORM.count);

  const resetConnection = (s: ComfySettings) => {
    setAddress(s.address);
    setCaCert(s.ca_cert ?? "");
    setHeaders(Object.entries(s.headers).map(([name, value]) => ({ name, value })));
  };
  // Each field follows only its own stored value: a save of one field (and
  // the refetch after it) must not wipe what is being typed in another. The
  // fields a save sent are set from its answer instead (onSuccess below),
  // which also covers a value the server stored unchanged (a cleaned-up
  // path, a clamped count, a masked header).
  const synced = useRef<ComfySettings | null>(null);
  useEffect(() => {
    if (!settings) return;
    const prev = synced.current;
    synced.current = settings;
    if (
      !prev ||
      prev.address !== settings.address ||
      prev.ca_cert !== settings.ca_cert ||
      JSON.stringify(prev.headers) !== JSON.stringify(settings.headers)
    )
      resetConnection(settings);
    if (!prev || prev.output_path !== settings.output_path) setOutputPath(settings.output_path ?? "");
    if (!prev || prev.output_root !== settings.output_root) setOutputRoot(settings.output_root ?? "");
    if (!prev || prev.builtin_per_request !== settings.builtin_per_request) setPerRequest(settings.builtin_per_request);
  }, [settings]);

  const headerMap = () => Object.fromEntries(headers.filter((h) => h.name.trim()).map((h) => [h.name.trim(), h.value]));
  // The connection fields are saved together, by Save and test.
  const dirty =
    !!settings &&
    (address.trim() !== settings.address ||
      caCert.trim() !== (settings.ca_cert ?? "") ||
      JSON.stringify(headerMap()) !== JSON.stringify(settings.headers));

  const save = useMutation({
    mutationFn: (patch: Partial<ComfySettings> & { output_path?: string | null }) => putSettings(patch),
    onSuccess: (s, patch) => {
      if ("output_path" in patch) setOutputPath(s.output_path ?? "");
      if ("output_root" in patch) setOutputRoot(s.output_root ?? "");
      if ("builtin_per_request" in patch) setPerRequest(s.builtin_per_request);
      qc.setQueryData(SETTINGS_KEY, s);
      void qc.invalidateQueries({ queryKey: GEN_KEY });
      toast.push("Saved", "success");
    },
    onError: (e) => toast.push(e.message, "error"),
  });
  const { connect } = useConnectComfy();
  const test = useMutation({
    mutationFn: () => connect(dirty ? { address: address.trim(), ca_cert: caCert.trim(), headers: headerMap() } : null),
    onSuccess: ({ saved, result: r }) => {
      if (saved) resetConnection(saved);
      const prefix = saved ? "Saved. " : "";
      toast.push(
        r.ok ? `${prefix}Connected` : `${prefix}Can't reach ComfyUI${r.error ? `: ${r.error}` : ""}`,
        r.ok ? "success" : "error",
      );
    },
    onError: (e) => toast.push(e.message, "error"),
  });
  const refresh = useMutation({
    mutationFn: refreshModels,
    onSuccess: (m) => qc.setQueryData(MODELS_KEY, m),
    onError: (e) => toast.push(e.message, "error"),
  });
  const choose = useMutation({
    mutationFn: ({ stem, name }: { stem: string; name: string }) => setLoraChoice(stem, name),
    onSuccess: () => qc.invalidateQueries({ queryKey: MODELS_KEY }),
  });

  const matched = models?.matching.filter((m) => m.name).length ?? 0;
  const needChoice = models?.matching.filter((m) => m.files.length > 1 && !m.name).length ?? 0;

  return (
    // Until the stored settings arrive, nothing takes input: the first load
    // sets every field and would overwrite what was typed before it.
    <fieldset disabled={!settings} className="min-w-0 space-y-5">
      <Section
        title="Connection"
        actions={dirty ? <Badge tone="warning">Unsaved changes</Badge> : <ComfyStatusLine withActions={false} />}
      >
        <div className="space-y-4">
          <div>
            <label htmlFor="comfy-address" className="mb-1.5 block text-xs font-medium text-muted">
              Address
            </label>
            <div className="flex gap-2">
              <Input
                id="comfy-address"
                value={address}
                placeholder="127.0.0.1:8188"
                onChange={(e) => setAddress(e.target.value)}
                className="font-mono"
              />
              {dirty && settings && (
                <Button variant="ghost" onClick={() => resetConnection(settings)} disabled={test.isPending}>
                  Discard
                </Button>
              )}
              <Button
                variant={dirty ? "primary" : "secondary"}
                onClick={() => test.mutate()}
                disabled={!address.trim() || test.isPending}
                className="shrink-0"
              >
                {dirty ? "Save and test" : "Test"}
              </Button>
            </div>
          </div>
          {address.trim().startsWith("https://") && (
            <div>
              <label htmlFor="comfy-cert" className="mb-1.5 block text-xs font-medium text-muted">
                <Tooltip content="For a self-signed certificate: the PEM file to trust for this server">
                  <span>TLS certificate (optional)</span>
                </Tooltip>
              </label>
              <Input
                id="comfy-cert"
                value={caCert}
                placeholder="/path/to/comfy.crt"
                onChange={(e) => setCaCert(e.target.value)}
                className="font-mono"
              />
            </div>
          )}
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted">
              <Tooltip content="Sent with every request to ComfyUI, for a proxied or secured server. Kept on this machine.">
                <span>Request headers (optional)</span>
              </Tooltip>
            </div>
            <div className="space-y-2">
              {headers.map((h, i) => (
                <div key={i} className="flex gap-2">
                  <Input
                    aria-label="Header name"
                    placeholder="Authorization"
                    value={h.name}
                    onChange={(e) => setHeaders(headers.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))}
                    className="w-48 font-mono"
                  />
                  <Input
                    aria-label="Header value"
                    type={h.value === HEADER_MASK ? "text" : "password"}
                    value={h.value}
                    onFocus={() => {
                      if (h.value === HEADER_MASK) setHeaders(headers.map((x, j) => (j === i ? { ...x, value: "" } : x)));
                    }}
                    onBlur={() => {
                      // Left empty: keep the stored secret rather than erase it.
                      if (!h.value && settings?.headers[h.name] === HEADER_MASK)
                        setHeaders(headers.map((x, j) => (j === i ? { ...x, value: HEADER_MASK } : x)));
                    }}
                    onChange={(e) => setHeaders(headers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))}
                    className="font-mono"
                  />
                  <Button
                    size="icon"
                    variant="ghost"
                    aria-label="Remove header"
                    onClick={() => setHeaders(headers.filter((_, j) => j !== i))}
                  >
                    <X size={15} />
                  </Button>
                </div>
              ))}
              <Button size="sm" variant="ghost" onClick={() => setHeaders([...headers, { name: "", value: "" }])}>
                <Plus size={14} /> Add header
              </Button>
            </div>
          </div>
        </div>
      </Section>

      <Section title="Output folder">
        <div className="flex gap-2">
          <Input
            aria-label="Output folder"
            value={outputPath}
            placeholder="ComfyUI/output"
            onChange={(e) => setOutputPath(e.target.value)}
            className="font-mono"
          />
          <Button
            onClick={() => save.mutate({ output_path: outputPath })}
            disabled={save.isPending || outputPath === (settings?.output_path ?? "")}
          >
            Save
          </Button>
        </div>
        <div className="mt-4 space-y-1.5">
          <Tooltip content="ComfyUI's own output folder as Moiré sees it, found from the first image a library already holds. Images there are linked where they are, not downloaded.">
            <span className="text-sm text-neutral-200">ComfyUI saves to</span>
          </Tooltip>
          <div className="flex gap-2">
            <Input
              aria-label="ComfyUI saves to"
              value={outputRoot}
              placeholder="Not found yet"
              onChange={(e) => setOutputRoot(e.target.value)}
              className="font-mono"
            />
            <Button
              onClick={() => save.mutate({ output_root: outputRoot.trim() })}
              disabled={save.isPending || outputRoot.trim() === (settings?.output_root ?? "")}
            >
              Save
            </Button>
          </div>
        </div>
        <Tooltip
          className="mt-4 flex"
          content="For a ComfyUI on another machine, whose output folder isn't shared with this one: Moiré copies each finished image here. Images already in the folder are left alone."
        >
          <Checkbox
            checked={settings?.download_outputs ?? true}
            onChange={(v) => save.mutate({ download_outputs: v })}
            label="Download images from ComfyUI"
            disabled={save.isPending}
          />
        </Tooltip>
      </Section>

      <WorkflowsList />

      <Section title="Defaults">
        <div className="flex gap-4">
          <NumberStepper label="Images" value={defaultImages} onChange={setDefaultImages} step={1} min={1} max={COUNT_MAX} compact />
          <NumberStepper
            label="Per request"
            value={perRequest}
            onChange={(n) => {
              setPerRequest(n);
              if (n !== settings?.builtin_per_request) save.mutate({ builtin_per_request: n });
            }}
            step={1}
            min={1}
            max={PER_REQUEST_MAX}
            compact
          />
        </div>
      </Section>

      <Section
        title="Installed models"
        actions={
          <Button size="sm" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
            <RefreshCw size={13} className={refresh.isPending ? "animate-spin" : undefined} /> Refresh
          </Button>
        }
      >
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5 text-sm">
          {[
            ["Checkpoints", models?.checkpoints.length ?? 0],
            ["LoRAs", models?.loras.length ?? 0],
            ["Embeddings", models?.embeddings.length ?? 0],
            ["Matched to library", matched],
            ["Need a choice", needChoice],
          ].map(([k, v]) => (
            <div key={k} className="rounded-lg border border-line px-3 py-2">
              <dt className="text-xs text-faint">{k}</dt>
              <dd className="tabular-nums text-neutral-100">{Number(v).toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </Section>

      {!!models?.matching.length && (
        <Section title="LoRAs your images use">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-faint">
                <th className="pb-2 pr-3 font-normal">In your images</th>
                <th className="pb-2 pr-3 text-right font-normal">Images</th>
                <th className="pb-2 pr-3 font-normal">ComfyUI file</th>
                <th className="pb-2 text-right font-normal">Status</th>
              </tr>
            </thead>
            <tbody>
              {models.matching.map((m) => (
                <MatchRow key={m.stem} m={m} onPick={(name) => choose.mutate({ stem: m.stem, name })} />
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <NewCharacterOutfit />
    </fieldset>
  );
}

const OUTFIT_STARTS = [
  { value: "none", label: "Not set" },
  { value: "default", label: "Their usual clothes" },
];

/** What a character picked in Generate starts wearing. Saved at once. */
function NewCharacterOutfit() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: comfy } = useComfySettings();
  const pick = async (v: string) => {
    try {
      qc.setQueryData(SETTINGS_KEY, await putSettings({ new_character_outfit: v as ComfySettings["new_character_outfit"] }));
    } catch (e) {
      toast.push(e instanceof Error ? e.message : "Couldn't save", "error");
    }
  };
  return (
    <Section title="Outfits in Generate">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-neutral-200">Outfit for new characters</span>
        <div className="w-56">
          <Picker
            value={comfy?.new_character_outfit ?? "none"}
            options={OUTFIT_STARTS}
            onChange={(v) => void pick(v)}
            aria-label="Outfit for new characters"
            disabled={!comfy}
          />
        </div>
      </div>
    </Section>
  );
}
