import { SaveExample } from "./ConversationMemory";
import { useLocation } from "react-router-dom";
import { ImageLink } from "@/features/images/components/ImageLink";
import { withBackgroundLocation } from "@/lib/backgroundLocation";
import { DropdownMenu } from "@/components/ui/DropdownMenu";
import { Skeleton } from "@/components/ui/Skeleton";
import { useThumbUrl } from "@/features/images/lib/queries";
import { imageHref } from "@/features/images/lib/imageFilter";

type Take = (id: string, withPrompt: boolean) => void;

function Shot({ id, n, take }: { id: string; n: number; take?: Take }) {
  const url = useThumbUrl(id);
  // Opened over the conversation, so Back comes back to it.
  const location = useLocation();
  const name = id.split(/[/\\:]/).pop() ?? id;
  return (
    <div className="w-32 shrink-0 space-y-1">
      <ImageLink to={imageHref(id)} state={withBackgroundLocation(location)} aria-label={`Open library image ${n}`}
        className="block h-40 overflow-hidden rounded-lg bg-raised hover:ring-2 hover:ring-brand-400">
        {url ? <img src={url} loading="lazy" alt={name} className="h-full w-full object-cover" /> : <Skeleton className="h-full w-full" />}
      </ImageLink>
      {take && <SaveExample image={id} />}
      {take && (
        <DropdownMenu variant="link" size="sm" label="Use image" aria-label={`Use library image ${n}`} items={[
          { label: "Settings and seed", onClick: () => take(id, false) },
          { label: "Settings, seed and prompt", onClick: () => take(id, true) },
        ]} />
      )}
    </div>
  );
}

/** Images from the user's library the model found and means: each opens in
 * the viewer, and Use image takes it into the recipe as Remix would. */
export function ConversationLibrary({ ids, take }: { ids: string[]; take?: Take }) {
  return (
    <div className="flex flex-wrap gap-3 pl-6" role="group" aria-label="From your library">
      {ids.map((id, i) => <Shot key={id} id={id} n={i + 1} take={take} />)}
    </div>
  );
}
