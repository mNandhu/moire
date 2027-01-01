import { useCopy } from "@/hooks/useCopy";
import { plural } from "@/lib/format";
import { LoraFold } from "@/features/generate/components/LoraFold";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { Copy, ExternalLink, Pencil, Tag as TagIcon, UserRound, Wand2 } from "lucide-react";
import { PageHeader } from "@/app/components/PageHeader";
import { DanbooruIcon } from "@/components/ui/DanbooruIcon";
import { Button, ButtonAnchor, ButtonLink } from "@/components/ui/Button";
import { ScoreMark } from "@/components/ui/ScoreMark";
import { Skeleton } from "@/components/ui/Skeleton";
import { EmptyState } from "@/components/ui/EmptyState";
import { MadeWithChips } from "@/features/tags/components/stats/MadeWithChips";
import { MonthChart } from "@/features/tags/components/stats/MonthChart";
import { AvatarDialog } from "@/features/characters/components/AvatarDialog";
import { PendingVeil, PinButton } from "@/features/tags/components/stats/PinButton";
import { PinnableGallery } from "@/features/tags/components/stats/PinnableGallery";
import { usePinCover } from "@/features/characters/hooks/usePinCover";
import { useOpenImage } from "@/features/images/hooks/useOpenImage";
import { useCharacters } from "@/features/characters/lib/queries";
import { CharacterEditDialog } from "@/features/characters/components/CharacterEditDialog";
import { TagEditDialog } from "@/features/characters/components/TagEditDialog";
import { CharacterAvatar } from "@/features/characters/components/CharacterAvatar";
import { CharacterOutfits } from "@/features/characters/components/outfits/CharacterOutfits";
import { useComfyModels, useRecipe } from "@/features/generate/lib/generate";
import { loadDraft, saveDraft } from "@/features/generate/lib/generateDraft";
import { withCharacter } from "@/features/generate/lib/remixForm";
import { useHeight } from "@/hooks/useHeight";
import { cn } from "@/lib/cn";
import { useAmbientTint } from "@/lib/ambient";
import { galleryHref } from "@/features/images/lib/imageFilter";
import { useBoilerplate } from "@/features/tags/lib/settingsQueries";
import { useCharacterPage, useTagDescription, useTagDetail } from "@/features/tags/lib/queries";
import { useTagPlaces } from "@/features/generate/lib/queries";
import { danbooruWikiUrl, formatTag, onDanbooru, toPromptText } from "@/features/tags/lib/tags";
import { useChipBorderStyle } from "@/features/tags/hooks/useTagMarks";
import { useTagWorkflows } from "@/features/tags/hooks/useTagWorkflows";
import { formatUsedRange } from "@/features/metadata/lib/workflows";
import { RATINGS } from "@/lib/rating";
import {
  characterColours,
  characterFilters,
  characterHref,
  displayName,
  fewImagesNote,
  tagHref,
  type CharacterPage as Character,
} from "@/features/characters/lib/character";
import { Tooltip } from "@/components/ui/Tooltip";
import { allOf, term } from "@/features/images/lib/query";

const SIGNATURE = 16;


/** A character's page; any other tag's page leaves out what only a person has. */
const isCharacter = (c: Character) => !!c.made || c.category === "character";
const pageHref = (c: Character) => (isCharacter(c) ? characterHref : tagHref)(c.tag);

/**
 * One character: their images, their look, what they were made with and who
 * they appear with, lit in their own colours. Opened from a character's
 * avatar in the image view or from the Tags page panel; any of the
 * character's names leads here, and the page moves to the one it uses.
 *
 * Any other tag gets the same page at /tags/:tag (`route="tag"`): its cover,
 * images, what it was made with, framed in the same Edit dialog, without the
 * character's name, look, colour or recipe.
 */
export default function CharacterPage({ route = "character" }: { route?: "character" | "tag" }) {
  const { tag = "" } = useParams();
  const navigate = useNavigate();
  const { data: c, isError, isLoading } = useCharacterPage(tag);
  const [editing, setEditing] = useState(false);
  const sidebarRef = useRef<HTMLDivElement>(null);
  const sidebarHeight = useHeight(sidebarRef, !!c);
  const person = c ? isCharacter(c) : route === "character";

  // A bare name (`furina`) answers with the full one, and a tag that is (or
  // isn't) a character belongs on the other route: show that in the URL.
  useEffect(() => {
    if (c && (c.tag !== tag || person !== (route === "character"))) navigate(pageHref(c), { replace: true });
  }, [c, tag, person, route, navigate]);

  const colours = useMemo(() => (c && person ? characterColours(c) : []), [c, person]);
  useAmbientTint(colours);

  const { name, series } = person ? displayName(c ?? { tag }) : { name: formatTag(c?.tag ?? tag), series: null };
  // A plain tag's page says which tag group it sits in (`headwear_tags` -> Headwear).
  const { data: places } = useTagPlaces(!person && c ? [c.tag] : []);
  const place = !person && c ? places?.names[c.tag] : undefined;
  const group = place?.group?.replace(/_tags$/, "").replace(/_/g, " ");
  const groupLine = group ? group.charAt(0).toUpperCase() + group.slice(1) : undefined;
  const description = useTagDescription(c?.tag);
  // How many images the tagger gave it: whether Danbooru has a page for it.
  const { data: detail } = useTagDetail(c && !c.made ? c.tag : null, "all");

  if (isError) {
    return (
      <>
        <PageHeader title={formatTag(tag)} width="wide" />
        <EmptyState
          icon={person ? UserRound : TagIcon}
          title={person ? "No images have this character" : "No images have this tag"}
          description="It may have been renamed, or its images quarantined."
          actions={<ButtonLink to="/tags">Back to Tags</ButtonLink>}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={name}
        width="wide"
        actions={
          c && (
            <>
              <Button size="sm" onClick={() => setEditing(true)}>
                <Pencil size={14} /> Edit
              </Button>
              {detail && onDanbooru(detail.sources.ai, description) && (
                <ButtonAnchor size="sm" href={danbooruWikiUrl(c.tag)}>
                  <DanbooruIcon size={14} /> Danbooru
                </ButtonAnchor>
              )}
              {!c.made && (
                <ButtonLink size="sm" variant="primary" to={galleryHref(characterFilters(c.tag))}>
                  <ExternalLink size={14} /> Open in gallery
                </ButtonLink>
              )}
            </>
          )
        }
      />
      <div className="mx-auto max-w-screen-2xl px-4 md:px-6 py-6 space-y-8">
        {isLoading || !c ? (
          <div className="flex items-center gap-5">
            <Skeleton className="h-28 w-28 rounded-full" />
            <div className="space-y-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-4 w-72" />
            </div>
          </div>
        ) : (
          <>
            <Profile c={c} accent={colours[0]} person={person} name={name} subtitle={series ?? groupLine} description={description} />
            {/* On a wide screen the sidebar is laid over the right edge, beside
                what's above the images, and the images run the full width
                below that, flowing round the sidebar: the columns under it
                start below its foot. A column held for a tall sidebar beside
                a grid that scrolls on would sit empty, or push the images
                out of view. On a narrow screen it's in the flow, above them. */}
            {/* At least the sidebar's height: laid over the edge it adds none,
                and with no grid under it (no images yet, or still loading)
                it would hang past the page's end. */}
            <div className="relative flex flex-col gap-8" style={{ minHeight: sidebarHeight || undefined }}>
              {(c.best.length > 0 || person) && (
                <div className="space-y-8 min-w-0 lg:pr-[22rem]">
                  {c.best.length > 0 && <BestOf c={c} person={person} name={name} />}
                  {person && <CharacterOutfits character={c.tag} name={displayName(c).name} />}
                  {c.made && <NoImagesYet c={c} />}
                </div>
              )}
              <div ref={sidebarRef} className="lg:absolute lg:right-0 lg:top-0 lg:w-80">
                <Sidebar c={c} accent={colours[0]} onEdit={() => setEditing(true)} person={person} />
              </div>
              {!c.made && <Images c={c} person={person} name={name} beside={sidebarRef} />}
            </div>
            {editing &&
              (person ? (
                <CharacterEditDialog open onClose={() => setEditing(false)} c={c} />
              ) : (
                <TagEditDialog open onClose={() => setEditing(false)} c={c} />
              ))}
          </>
        )}
      </div>
    </>
  );
}

function Avatar({ c, size, accent }: { c: Character; size: string; accent?: string }) {
  return (
    <CharacterAvatar
      src={c.thumb_url}
      face={c.face}
      focus={c.focus}
      aspect={c.aspect}
      className={cn("ring-1 ring-line text-4xl", size)}
      style={accent ? { boxShadow: `0 0 0 2px ${accent}` } : undefined}
      letter={displayName(c).name}
    />
  );
}

/** The avatar beside the name (and series or tag group) and description, how
 * much of the library they're in, other names, their look (a character's only). */
function Profile({
  c,
  accent,
  person,
  name,
  subtitle,
  description,
}: {
  c: Character;
  accent?: string;
  person: boolean;
  name: string;
  subtitle?: string | null;
  description?: string;
}) {
  const chipBorderStyle = useChipBorderStyle();
  const isBoilerplate = useBoilerplate();
  const copy = useCopy();
  const look = useMemo(
    () => (person ? c.signature.filter((s) => !isBoilerplate(s.tag)).slice(0, SIGNATURE) : []),
    [c.signature, isBoilerplate, person],
  );
  const range = formatUsedRange(c.first_used, c.last_used);
  // The look is read from the images they're alone in when there are enough.
  const lookShare = (n: number) =>
    c.signature_images < c.count
      ? `On ${n.toLocaleString()} of the ${c.signature_images.toLocaleString()} images they're alone in`
      : `On ${n.toLocaleString()} of ${c.count.toLocaleString()} images`;
  const copyLook = () => copy(toPromptText([c.tag, ...look.map((s) => s.tag)]), "Copied the character and their look as prompt text");

  return (
    <section className="flex flex-col sm:flex-row gap-5 sm:items-center">
      <Avatar c={c} size="h-28 w-28" accent={accent} />
      <div className="min-w-0 space-y-3">
        <div>
          <h2 className="text-2xl font-semibold leading-tight break-words">{name}</h2>
          {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
          {description && <p className="mt-2 max-w-prose text-sm leading-snug text-neutral-200">{description}</p>}
        </div>
        <p className="text-sm text-muted tabular-nums">
          {plural(c.count, "image")}
          {range && ` · ${range}`}
          {c.aliases.length > 0 && (
            <span className="text-faint"> · also tagged {c.aliases.map(formatTag).join(", ")}</span>
          )}
        </p>
        {look.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5">
            {look.map((s) => (
              <Tooltip
                key={s.tag}
                content={lookShare(s.count)}
                bubble
              >
                <Link
                  to={galleryHref({ ...characterFilters(c.tag), q: allOf(term("character", c.tag), term("tag", s.tag)) })}
                  style={chipBorderStyle(s.tag)}
                  className="inline-flex items-center h-6 px-2 rounded-full bg-raised/80 border border-line text-xs text-neutral-200 hover:border-line-strong"
                >
                  {formatTag(s.tag)}
                </Link>
              </Tooltip>
            ))}
            <Button size="sm" variant="ghost" onClick={() => void copyLook()}>
              <Copy size={14} /> Copy look
            </Button>
          </div>
        )}
        {look.length > 0 && fewImagesNote(c.signature_images) && (
          <p className="text-xs text-faint">{fewImagesNote(c.signature_images)}</p>
        )}
      </div>
    </section>
  );
}

/** Their best-scored images; only shown once some are scored. The pin makes
 * one their avatar (a tag's cover), as in the grid below. */
function BestOf({ c, person, name }: { c: Character; person: boolean; name: string }) {
  const open = useOpenImage(characterFilters(c.tag), name);
  const noun = person ? "avatar" : "cover";
  const { pin, pending } = usePinCover(noun);
  // A person's new avatar is framed first.
  const [cropping, setCropping] = useState<string | null>(null);
  return (
    <section>
      {cropping && <AvatarDialog tag={c.tag} name={name} imageId={cropping} onClose={() => setCropping(null)} />}
      <h2 className="text-2xs uppercase tracking-wider text-faint mb-2">
        Best of
        {c.scored.average !== null && ` · average ${c.scored.average.toFixed(1)}`}
      </h2>
      <div className="flex gap-2 overflow-x-auto pb-1">
        {c.best.map((b) => {
          const on = b.image_id === c.thumb_image_id;
          return (
            <div key={b.image_id} className="group/img relative h-48 aspect-[3/4] shrink-0 rounded-lg overflow-hidden bg-raised">
              <button
                type="button"
                onClick={() => open(b.image_id)}
                aria-label={`Score ${b.score}`}
                className="absolute inset-0 hover:opacity-90"
              >
                <img src={b.thumb_url} alt="" loading="lazy" className="w-full h-full object-cover" />
                <ScoreMark score={b.score} className="absolute left-2 bottom-1.5" />
              </button>
              {/* A sibling of the open button, not inside it. */}
              {pending === b.image_id && <PendingVeil />}
              <PinButton
                on={on}
                pending={pending === b.image_id}
                disabled={pending !== null}
                noun={noun}
                className="right-2 top-2"
                onClick={() => (person && !on ? setCropping(b.image_id) : void pin(c.tag, b.image_id, { unpin: on }))}
              />
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Every image of theirs, newest first, in the gallery's grid; the pin makes
 * one their avatar (a tag's cover). */
function Images({
  c,
  person,
  name,
  beside,
}: {
  c: Character;
  person: boolean;
  name: string;
  /** The sidebar the grid flows round. */
  beside: RefObject<HTMLElement | null>;
}) {
  const filters = useMemo(() => characterFilters(c.tag), [c.tag]);
  // A person's new avatar is framed first.
  const [cropping, setCropping] = useState<string | null>(null);
  return (
    <>
      {cropping && <AvatarDialog tag={c.tag} name={name} imageId={cropping}
          current={cropping === c.thumb_image_id ? c.focus : null}
          onClose={() => setCropping(null)}
        />}
      <PinnableGallery
        filters={filters}
        context={name}
        pinTag={c.tag}
        pinned={c.thumb_image_id}
        noun={person ? "avatar" : "cover"}
        count={c.count}
        onPick={person ? setCropping : undefined}
        beside={beside}
      />
    </>
  );
}

/** Open the composer with this character picked. */
function useGenerateWith() {
  const navigate = useNavigate();
  return (tag: string) => {
    saveDraft(withCharacter(loadDraft(), tag));
    navigate("/generate");
  };
}

/** Where a character made by hand will have images: a way to make some. */
function NoImagesYet({ c }: { c: Character }) {
  const generate = useGenerateWith();
  return (
    <section>
      <h2 className="text-2xs uppercase tracking-wider text-faint mb-2">Images · 0</h2>
      <div className="grid grid-cols-3 sm:grid-cols-4 xl:grid-cols-6 gap-1.5">
        <button
          type="button"
          onClick={() => generate(c.tag)}
          className="col-span-2 flex aspect-[2/1] flex-col items-center justify-center gap-2 rounded border border-dashed border-line-strong text-sm text-neutral-200 hover:border-brand-500 hover:text-white"
        >
          <Wand2 size={20} />
          Generate
        </button>
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="aspect-square rounded border border-dashed border-line/60" aria-hidden />
        ))}
      </div>
    </section>
  );
}

/** What the Generate composer writes for them, edited in the Edit dialog. */
function Recipe({ c, onEdit }: { c: Character; onEdit: () => void }) {
  const chipBorderStyle = useChipBorderStyle();
  const generate = useGenerateWith();
  const { data: recipe } = useRecipe(c.tag);
  const { data: models } = useComfyModels();
  if (!recipe) return null;
  const kept = recipe.identity.filter((x) => !x.dropped);
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between">
        <h2 className="text-2xs uppercase tracking-wider text-faint">
          Recipe
        </h2>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={onEdit} aria-label="Edit recipe">
            <Pencil size={13} />
          </Button>
          <Button size="sm" onClick={() => generate(c.tag)}>
            <Wand2 size={13} /> Generate
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {kept.length ? (
          kept.map((x) => (
            <span
              key={x.tag}
              style={chipBorderStyle(x.tag)}
              className="inline-flex h-6 items-center rounded-full border border-line bg-raised/80 px-2 text-xs text-neutral-200"
            >
              {formatTag(x.tag)}
            </span>
          ))
        ) : (
          <span className="text-xs text-faint">No identity tags</span>
        )}
      </div>
      {kept.length > 0 && fewImagesNote(recipe.identity_images) && (
        <p className="text-xs text-faint">{fewImagesNote(recipe.identity_images)}</p>
      )}
      {recipe.loras.length > 0 && (
        <LoraFold recipe={recipe} at="page" title="LoRAs" className="text-2xs uppercase tracking-wider text-faint">
          <ul aria-label="LoRAs" className="space-y-1.5 text-xs">
            {recipe.loras.map((l) => {
              const missing = l.stem !== null && !l.file && !!models;
              return (
                <li key={l.bases.join("\n")} className="min-w-0">
                  {l.bases.length > 0 && <span className="block truncate text-faint">{l.bases.join(", ")}</span>}
                  {l.stem === null ? <span className="text-muted">No LoRA</span> : (
                    <Tooltip content={missing ? "Not installed in ComfyUI" : undefined} bubble className="max-w-full">
                      <span className={cn("block truncate font-mono", missing ? "text-amber-200 line-through" : "text-muted")}>{l.stem} {l.strength.toFixed(2)}</span>
                    </Tooltip>
                  )}
                </li>
              );
            })}
          </ul>
        </LoraFold>
      )}
    </section>
  );
}

/** Who they appear with (for a tag: which characters carry it), what they were made with, when, and how rated. */
function Sidebar({
  c,
  accent,
  onEdit,
  person,
}: {
  c: Character;
  accent?: string;
  onEdit: () => void;
  person: boolean;
}) {
  const { data: everyone } = useCharacters();
  const workflows = useTagWorkflows(c.workflows);
  const byTag = useMemo(() => new Map((everyone ?? []).map((e) => [e.tag, e])), [everyone]);
  const ratings = RATINGS.filter((r) => c.ratings[r]);

  return (
    <aside className="space-y-6" aria-label="Details">
      {person && <Recipe c={c} onEdit={onEdit} />}
      {c.with.length > 0 && (
        <section>
          <h2 className="text-2xs uppercase tracking-wider text-faint mb-2">
            {person ? "Appears with" : "Characters with this tag"}
          </h2>
          <div className="flex flex-wrap gap-x-3 gap-y-3">
            {c.with.map((w) => {
              const other = byTag.get(w.tag);
              return (
                <Link
                  key={w.tag}
                  to={characterHref(w.tag)}
                  className="group flex w-16 flex-col items-center gap-1 text-center"
                >
                  <CharacterAvatar
                    src={other?.thumb_url}
                    face={other?.face ?? null}
                    focus={other?.focus ?? null}
                    aspect={other?.aspect ?? null}
                    className="h-12 w-12 ring-1 ring-line group-hover:ring-brand-300"
                  />
                  <span className="w-full text-2xs leading-tight text-neutral-200 line-clamp-2 break-words">
                    {displayName({ tag: w.tag, name: other?.name }).name}
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      )}

      {person && (
        <MadeWithChips
          loras={c.loras}
          embeddings={c.embeddings}
          workflows={workflows}
          total={c.count}
          base={characterFilters(c.tag)}
          heading="h2"
          detailed
        />
      )}

      <MonthChart first={c.first_used} months={c.months} accent={accent} />

      {ratings.length > 0 && (
        <section>
          <h2 className="text-2xs uppercase tracking-wider text-faint mb-2">Ratings</h2>
          <p className="text-xs text-muted tabular-nums">
            {ratings.map((r) => `${r[0].toUpperCase()}${r.slice(1)} ${c.ratings[r].toLocaleString()}`).join(" · ")}
          </p>
        </section>
      )}
    </aside>
  );
}
