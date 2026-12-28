import { Copy } from "lucide-react";
import { Button, Tooltip } from "@/components/ui";
import { useCopy } from "@/hooks/useCopy";
import { formatBytes } from "@/lib/format";
import { PanelSection, Row, Rows } from "@/features/generate/components/models/PanelSection";
import type { ModelPageData } from "@/features/generate/lib/generate";
import { samplerLabel } from "@/features/generate/lib/sampling";
import { useCivitaiImages, type CivitaiVersion } from "../../lib/civitai";
import { commonSettings } from "../../lib/commonSettings";

export const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });

/** What CivitAI says of a version. */
export const VersionRows = ({ version }: { version: CivitaiVersion }) => (
  <>
    {!!version.size && <Row label="Size">{formatBytes(version.size)}</Row>}
    {version.base && <Row label="Base model">{version.base}</Row>}
    {version.early_until && <Row label="Early access"><span className="text-amber-300">Until {day(version.early_until)}</span></Row>}
    {version.published && <Row label="Published">{day(version.published)}</Row>}
    <Row label="Downloads">{version.stats.downloads.toLocaleString()}</Row>
    <Row label="Likes">{version.stats.likes.toLocaleString()}</Row>
  </>
);

export function TriggerWords({ version }: { version: CivitaiVersion }) {
  const copy = useCopy();
  if (!version.words.length) return null;
  const words = version.words.join(", ");
  return (
    <PanelSection title="Trigger words" action={<Tooltip content="Copy" bubble><Button size="iconSm" variant="ghost" aria-label="Copy trigger words" onClick={() => void copy(words, "Copied")}><Copy size={14} /></Button></Tooltip>}>
      <p className="p-4 text-sm text-neutral-200 [overflow-wrap:anywhere]">{words}</p>
    </PanelSection>
  );
}

/** What your images are mostly made with beside what CivitAI's are. */
export function Compared({ page, version }: { page: ModelPageData; version: number }) {
  const { data } = useCivitaiImages(version, "reactions");
  // An embedding has no say in the sampling.
  const yours = page.sides ? undefined : page.settings?.rows[0];
  if (!data || !yours) return null;
  // The first page: the same however far its images are scrolled.
  const theirs = commonSettings(data.pages[0].items);
  const rows = [
    { label: "Sampler", yours: yours.sampler && samplerLabel(yours.sampler), theirs: theirs.sampler },
    { label: "Steps", yours: yours.steps, theirs: theirs.steps },
    { label: "CFG", yours: yours.cfg, theirs: theirs.cfg },
  ];
  if (rows.every((r) => r.theirs == null)) return null;
  return (
    <PanelSection title="Usual settings">
      <table className="w-full table-fixed text-left text-sm tabular-nums">
        <thead className="text-xs text-muted">
          <tr><td className="w-24 pl-4" /><th scope="col" className="px-2 py-2 font-normal">Yours</th><th scope="col" className="px-2 py-2 pr-4 font-normal">CivitAI</th></tr>
        </thead>
        <tbody className="divide-y divide-line border-t border-line text-neutral-100">
          {rows.map((r) => (
            <tr key={r.label}>
              <th scope="row" className="py-2.5 pl-4 font-normal text-muted">{r.label}</th>
              <td className="truncate px-2">{r.yours ?? <None />}</td>
              <td className="truncate px-2 pr-4">{r.theirs ?? <None />}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </PanelSection>
  );
}

const None = () => <span className="text-faint">Unknown</span>;

export const VersionDetails = ({ version }: { version: CivitaiVersion }) => <PanelSection title="Details"><Rows><VersionRows version={version} /></Rows></PanelSection>;
