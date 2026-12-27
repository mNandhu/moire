import { CivitaiPart } from "@/features/civitai/components/CivitaiPart";
import { useEffect, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, X } from "lucide-react";
import { Section } from "@/components/ui/Card";
import { Badge, Button, Checkbox, Input, Picker, Tooltip } from "@/components/ui";
import { WorkflowFile } from "@/features/generate/components/WorkflowFile";
import { ComfyStatusLine } from "@/features/generate/components/ComfyStatusLine";
import {
  GEN_KEY,
  HEADER_MASK,
  SETTINGS_KEY,
  putSettings,
  useComfySettings,
  useConnectComfy,
  type ComfySettings,
} from "@/features/generate/lib/generate";
import { useToast } from "@/components/ui/Toasts";
import { NumberStepper } from "@/components/ui/NumberStepper";
import { COUNT_MAX, DEFAULT_COUNT_KEY, DEFAULT_FORM } from "@/features/generate/lib/generateForm";
import { useLocalPref } from "@/hooks/useLocalPref";
import { PER_REQUEST_MAX } from "@/features/generate/lib/generationLimits";

type HeaderRow = { name: string; value: string };

/** ComfyUI: connection, output folder and what Generate starts with. What it
 * has installed is on the Models page. */
export function ComfySection() {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: settings } = useComfySettings();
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
  return (
    <>
    {/* Until the stored settings arrive, nothing takes input: the first load
        sets every field and would overwrite what was typed before it. */}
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

      <NewCharacterOutfit />
      <WorkflowFile title="Rename workflow" path="/api/v1/generate/comfyui/rename-workflow" without="Not set" clear="Remove"
        hint="ComfyUI's Export (API) file. With it, renaming a model renames its file too. {old_name} and {new_name} in it become the file's names, {folder} where it is." />
    </fieldset>
    <CivitaiPart />
    </>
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
