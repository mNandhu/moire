import { useRef } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui";
import { Section } from "@/components/ui/Card";
import { Tooltip } from "@/components/ui/Tooltip";
import { useToast } from "@/components/ui/Toasts";
import { api, apiJson, errorText } from "@/lib/api";

/** A workflow of the user's that does something with model files, as stored:
 * no name when it isn't theirs. */
type Stored = { name: string | null; graph: Record<string, unknown> | null };

/** A settings row for one: its file, and what takes its place without one.
 * `path`: the route that keeps it. */
export function WorkflowFile({ title, path, without, clear, hint }: { title: string; path: string; without: string; clear: string; hint: string }) {
  const qc = useQueryClient();
  const { push } = useToast();
  const input = useRef<HTMLInputElement>(null);
  const key = ["workflow-file", path];
  const { data } = useQuery({ queryKey: key, queryFn: ({ signal }) => api<Stored>(path, { signal }) });
  const save = useMutation({
    mutationFn: async (file: File | null) => {
      if (!file) return apiJson<Stored>(path, "PUT", { name: null, graph: null });
      const graph = await file.text().then(JSON.parse).catch(() => { throw new Error("That file isn't JSON"); });
      return apiJson<Stored>(path, "PUT", { name: file.name, graph });
    },
    onSuccess: (got) => qc.setQueryData(key, got),
    onError: (e) => push(errorText(e), "error"),
  });
  const download = () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data?.graph, null, 2)], { type: "application/json" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = data?.name ?? `${title.toLowerCase().replace(/ /g, "-")}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };
  return (
    <Section title={title}>
      <div className="flex h-full flex-wrap items-center justify-end gap-2">
        <span className="mr-auto min-w-0 truncate text-sm text-neutral-100">{data ? data.name ?? without : null}</span>
        {data?.graph && <Button size="sm" variant="ghost" onClick={download}>Save a copy</Button>}
        {data?.name && <Button size="sm" variant="ghost" disabled={save.isPending} onClick={() => save.mutate(null)}>{clear}</Button>}
        <Tooltip content={hint}>
          <Button size="sm" disabled={save.isPending} onClick={() => input.current?.click()}>{data && !data.graph ? "Choose" : "Replace"}</Button>
        </Tooltip>
        <input ref={input} type="file" accept=".json,application/json" hidden aria-label={`${title} file`} onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (file) save.mutate(file);
        }} />
      </div>
    </Section>
  );
}
