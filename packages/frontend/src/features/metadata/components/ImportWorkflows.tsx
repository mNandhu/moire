import { useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { FileJson, FolderOpen, Upload } from "lucide-react";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { useToast } from "@/components/ui/Toasts";
import { errorText } from "@/lib/api";
import { cn } from "@/lib/cn";
import { filesFromDrop } from "@/lib/dropFiles";
import { RULES_SIGNATURES_KEY } from "../lib/rules";
import { importSummary, readWorkflowFiles } from "../lib/workflows";

const isJson = (name: string) => /\.json$/i.test(name);

/** Names workflows after their saved ComfyUI files. They are read in the
 * browser: only each one's id, name and node types are sent. */
function useImportWorkflows() {
  const { push } = useToast();
  const qc = useQueryClient();
  return async (list: Iterable<File> | null) => {
    const all = Array.from(list ?? []);
    const picked = all.filter((f) => isJson(f.name));
    if (!picked.length) {
      if (all.length) push("No .json files in that selection", "info");
      return;
    }
    try {
      const { parsed, imported, known } = await readWorkflowFiles(picked);
      if (!parsed.length) {
        push("No ComfyUI workflow files found (use the saved .json, not an API export)", "error");
        return;
      }
      void qc.invalidateQueries({ queryKey: RULES_SIGNATURES_KEY });
      push(importSummary({ imported, known, skipped: picked.length - parsed.length }), known ? "success" : "info");
    } catch (e) {
      push(`Import failed: ${errorText(e)}`, "error");
    }
  };
}

/** Import, from files or a whole folder. */
export function ImportWorkflows() {
  const run = useImportWorkflows();
  const files = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement>(null);
  const input = { type: "file", multiple: true, className: "sr-only", tabIndex: -1, "aria-hidden": true, onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
    void run(e.target.files && [...e.target.files]);
    e.target.value = "";
  } } as const;
  return (
    <>
      <DropdownMenu
        size="sm"
        label={<><Upload size={13} /> Import</>}
        items={[
          { label: "Workflow files…", icon: <FileJson size={15} />, onClick: () => files.current?.click() },
          { label: "A folder…", icon: <FolderOpen size={15} />, onClick: () => folder.current?.click() },
        ]}
      />
      <input ref={files} {...input} accept=".json,application/json" />
      {/* webkitdirectory picks a whole folder, subfolders included (ComfyUI
          keeps workflows in user/default/workflows). */}
      <input ref={folder} {...input} {...{ webkitdirectory: "" }} />
    </>
  );
}

/** Takes workflow files, or a folder of them, dropped anywhere on it. */
export function DropWorkflows({ children }: { children: ReactNode }) {
  const run = useImportWorkflows();
  const [over, setOver] = useState(false);
  return (
    <div
      className={cn("rounded-xl", over && "outline-dashed outline-2 outline-offset-4 outline-brand-500/60")}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        void filesFromDrop(e.dataTransfer, isJson).then(run);
      }}
    >
      {children}
    </div>
  );
}
