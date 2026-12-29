import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link2, Loader2, Plus, ScanSearch, X } from "lucide-react";
import { Dialog, DialogFooter } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { FieldHelp } from "@/components/ui/FieldHelp";
import { Tooltip } from "@/components/ui/Tooltip";
import { Picker } from "@/components/ui/Picker";
import { useToast } from "@/components/ui/Toasts";
import { useCharacters } from "@/features/characters/lib/queries";
import { TagSuggestList } from "@/features/tags/components/TagSuggestList";
import { TagAddInput } from "@/features/tags/components/TagAddInput";
import { useSuggestNav, useTagMatches } from "@/features/tags/hooks/useSuggestNav";
import { cn } from "@/lib/cn";
import { characterHref, characterName, displayName, variantsOf } from "@/features/characters/lib/character";
import { canonicalName, formatTag, unescapeParens } from "@/features/tags/lib/tags";
import { createCharacter, setCharacterPicture } from "@/features/tags/lib/tagMutations";
import { TAGS_KEY } from "@/features/tags/lib/queries";
import type { TagSuggestion } from "@/features/tags/lib/tagSuggest";
import { afterMerge } from "@/features/characters/lib/afterMerge";
import { putDefaultOutfit, putRecipe, useCharacterNames, useComfyModels, useLoraWords } from "@/features/generate/lib/generate";
import { useModelName } from "@/features/civitai/hooks/useModelName";
import { errorText } from "@/lib/api";
import { postAiTagImage, postAiTagImageUrl } from "@/features/ai/lib/ai";
import { lightOf } from "@/features/tags/lib/tagColour";
import { useChipBorderStyle } from "@/features/tags/hooks/useTagMarks";
import { CharacterLight } from "./CharacterLight";
import { pastedLink, refill } from "@/features/characters/lib/pictureTags";

/** What each field is for, beside its label. */
const HELP = {
  tag: <FieldHelp label="Tag" text="The name prompts and the AI tagger use for them, with their series." examples={["hu_tao_(genshin_impact)"]} />,
  name: <FieldHelp label="Name" text="What Moiré calls them. Left empty, it comes from the tag." examples={["Hu Tao"]} />,
  lora: <FieldHelp label="Character LoRA" text="A model trained on them, added when you generate them. Leave it at None if your checkpoint already draws them well." />,
  also: <FieldHelp label="Also tagged as" text="Other tags for the same character, often one per outfit. Images with these tags show on their page too." examples={["kamisato_ayaka_(springbloom_missive)"]} />,
  identity: <FieldHelp label="Identity" text="What stays the same whatever they wear: hair, eyes, other features. Added to the prompt when you generate them." examples={["brown hair", "twintails", "red eyes"]} />,
  outfit: <FieldHelp label="Default outfit" text="What they wear unless you pick another outfit." examples={["black coat", "shorts", "top hat"]} />,
};

/**
 * Make a character the library has no image of yet: the tagger's name for
 * them (or any), a shown name, a character LoRA, identity tags (offered
 * from the LoRA's training tags), a Default outfit and the other tags they
 * go by (an outfit's), merged into theirs. A picture of them
 * (pasted, dropped, chosen or linked) fills the tag, identity and outfit
 * from what the tagger sees, and is their avatar until they have images. Opens their page, or hands the new tag to
 * `onCreated` instead.
 */
export function NewCharacterDialog({
  open,
  onClose,
  onCreated,
  initialTag = "",
}: {
  open: boolean;
  /** Starts the tag field (what was typed in a search), its matches shown. */
  initialTag?: string;
  onClose: () => void;
  onCreated?: (tag: string) => void;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { push } = useToast();
  const [tag, setTag] = useState(initialTag);
  const [name, setName] = useState("");
  const [lora, setLora] = useState("");
  const [identity, setIdentity] = useState<string[]>([]);
  const [outfit, setOutfit] = useState<string[]>([]);
  const [also, setAlso] = useState<string[]>([]);
  const [picture, setPicture] = useState<string | null>(null);
  // The server's name for it, to save it with the character.
  const [held, setHeld] = useState<string | null>(null);
  const [link, setLink] = useState("");
  // What the last picture put in each list: a new picture replaces it.
  const fromPicture = useRef<{ identity: string[]; outfit: string[] }>({ identity: [], outfit: [] });
  const fileInput = useRef<HTMLInputElement>(null);
  const tagInput = useRef<HTMLInputElement>(null);
  // A picture dragged over the panel.
  const [over, setOver] = useState(false);
  const light = useMemo(() => lightOf(identity), [identity]);
  const [suggest, setSuggest] = useState(!!initialTag);
  const { data: names } = useCharacterNames();
  const { data: everyone } = useCharacters();
  const { data: models } = useComfyModels();
  const nameOf = useModelName();
  // All its frequent training tags: for a character, hair and eyes are the point.
  const { data: words } = useLoraWords(lora || null, { describe: true });

  // The tagger's characters the library doesn't have yet.
  const pool = useMemo(() => {
    const have = new Set((everyone ?? []).map((c) => c.tag));
    return (names ?? []).filter((n) => !have.has(n)).map((_id) => ({ _id, count: 0 }));
  }, [names, everyone]);
  // Any character may be one of theirs: the library's, and the tagger's.
  const anyone = useMemo(() => {
    const here = (everyone ?? []).map((c) => ({ _id: c.tag, count: c.count }));
    return [...here, ...pool];
  }, [everyone, pool]);
  const matches = useTagMatches(suggest ? tag : "", pool);
  const wanted = canonicalName(tag).toLowerCase();
  const existing = (everyone ?? []).find((c) => c.tag.toLowerCase() === wanted || c.aliases.some((a) => a.toLowerCase() === wanted));
  // Characters the library already has whose name contains what was typed
  // ("hu tao" finds hu_tao_(genshin_impact)). Said above the field, since the
  // tagger's suggestions below may be unrelated rows.
  const variants = useMemo(() => variantsOf(wanted, anyone.map((c) => c._id)).slice(0, 8), [wanted, anyone]);
  const alike = useMemo(() => {
    const q = canonicalName(tag).replace(/_/g, " ").toLowerCase();
    if (q.length < 2 || existing) return [];
    return (everyone ?? [])
      .filter((c) => !variants.includes(c.tag) && [c.tag, ...c.aliases].some((n) => n.replace(/_/g, " ").toLowerCase().includes(q)))
      .slice(0, 3);
  }, [tag, existing, everyone, variants]);
  const taken = useMemo(() => new Set([canonicalName(tag), ...identity, ...outfit]), [tag, identity, outfit]);
  const alsoTaken = useMemo(() => new Set([wanted, ...also]), [wanted, also]);
  const addAlso = (w: string) => {
    const t = canonicalName(unescapeParens(w)).toLowerCase();
    if (t && !alsoTaken.has(t)) setAlso((xs) => [...xs, t]);
  };
  const offeredAlso = existing ? [] : variants.filter((v) => !alsoTaken.has(v));
  const offered = (words ?? []).map((w) => canonicalName(w.word)).filter((w) => !taken.has(w));
  useEffect(() => () => {
    if (picture?.startsWith("blob:")) URL.revokeObjectURL(picture);
  }, [picture]);
  const fromTag = characterName(canonicalName(tag) || "fern_(sousou_no_frieren)");

  const pickTag = (t: string) => {
    setTag(t);
    setSuggest(false);
  };
  const nav = useSuggestNav({
    matches,
    open: suggest && matches.length > 0,
    onPick: (s) => pickTag(s._id),
    onClose: () => setSuggest(false),
    tab: true,
    resetKey: tag,
  });
  const adder = (set: React.Dispatch<React.SetStateAction<string[]>>) => (w: string) => {
    const t = canonicalName(w);
    if (t && !taken.has(t)) set((xs) => [...xs, t]);
  };
  const addIdentity = adder(setIdentity);

  // A file, or a link the server fetches. Cancelled with the dialog.
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const tagPicture = useMutation({
    mutationFn: async (from: File | string) => {
      abort.current?.abort();
      const ctl = (abort.current = new AbortController());
      const tags = typeof from === "string" ? await postAiTagImageUrl(from, ctl.signal) : await postAiTagImage(from, ctl.signal);
      return { from, tags, ctl };
    },
    onSuccess: ({ from, tags, ctl }) => {
      if (ctl.signal.aborted) return;
      setPicture(typeof from === "string" ? from : URL.createObjectURL(from));
      setHeld(tags.picture);
      setLink("");
      const who = tags.character_tags[0]?.[0];
      // The tagger's best guess at who it is, unless a tag is already typed.
      const charTag = canonicalName(tag) || (who ? canonicalName(who) : "");
      if (who && !canonicalName(tag)) pickTag(who);
      const prev = fromPicture.current;
      const id = refill(identity, prev.identity, tags.identity.map(canonicalName), new Set([charTag, ...outfit]));
      const out = refill(outfit, prev.outfit, tags.outfit.map(canonicalName), new Set([charTag, ...id.tags]));
      fromPicture.current = { identity: id.added, outfit: out.added };
      setIdentity(id.tags);
      setOutfit(out.tags);
    },
    onError: (e) => {
      // Cancelled (the dialog closed, or a newer picture): nothing to say.
      if (e instanceof DOMException && e.name === "AbortError") return;
      push(`Couldn't tag the picture: ${errorText(e)}`, "error");
    },
  });
  const fromClipboard = (e: React.ClipboardEvent) => {
    const file = Array.from(e.clipboardData.files).find((f) => f.type.startsWith("image/"));
    const url = file ? null : pastedLink(e.clipboardData.getData("text"));
    if (!file && !url) return;
    // A picture or a link is never a tag or a name: tag it, wherever pasted.
    e.preventDefault();
    // Shown in its box while it is read, and kept there to fix if it can't be.
    if (url) setLink(url);
    tagPicture.mutate(file ?? url!);
  };

  const create = useMutation({
    mutationFn: async () => {
      const made = await createCharacter({ tag: canonicalName(tag), ...(name.trim() ? { name: name.trim() } : {}), ...(also.length ? { also } : {}) });
      try {
        if (identity.length || lora) {
          await putRecipe(made.tag, { ...(identity.length ? { added: identity } : {}), ...(lora ? { loras: { "": { lora } } } : {}) });
        }
        if (outfit.length) await putDefaultOutfit(made.tag, { added: outfit });
      } catch (e) {
        push(`Made the character, but couldn't save its tags, outfit and LoRA: ${errorText(e)}`, "error");
      }
      if (held) {
        try {
          await setCharacterPicture(made.tag, held);
        } catch (e) {
          push(`Made the character, but couldn't save their picture: ${errorText(e)}`, "error");
        }
      }
      if (also.length) afterMerge(qc);
      await qc.invalidateQueries({ queryKey: TAGS_KEY });
      return made.tag;
    },
    onSuccess: (made) => {
      onClose();
      if (onCreated) onCreated(made);
      else navigate(characterHref(made));
    },
    onError: (e) => push(`Couldn't make the character: ${errorText(e)}`, "error"),
  });

  // Not closed mid-save: its onSuccess still closes and navigates.
  const close = () => {
    if (!create.isPending) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="New character"
      className="max-w-xl"
      initialFocusRef={tagInput}
      backdrop={<CharacterLight picture={picture} colours={light} />}
      footer={
        <DialogFooter
          onCancel={close}
          onConfirm={() => create.mutate()}
          confirmLabel="Make character"
          disabled={!canonicalName(tag) || !!existing}
          pending={create.isPending}
        />
      }
    >
      <div
        className="space-y-5"
        onPasteCapture={fromClipboard}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
        }}
        onDrop={(e) => {
          setOver(false);
          const file = Array.from(e.dataTransfer.files).find((f) => f.type.startsWith("image/"));
          const url = file ? null : pastedLink(e.dataTransfer.getData("text/uri-list") || e.dataTransfer.getData("text"));
          // Never the browser's own: it would open a dropped file.
          e.preventDefault();
          if (file || url) tagPicture.mutate(file ?? url!);
        }}
      >
        <div className="flex gap-4">
          <PictureTile
            picture={picture}
            busy={tagPicture.isPending}
            over={over}
            link={link}
            onLink={setLink}
            onSendLink={(url) => tagPicture.mutate(url)}
            onChoose={() => fileInput.current?.click()}
          />
          <div className="min-w-0 flex-1 space-y-4">
            <Field label="Tag" help={HELP.tag} htmlFor="new-character-tag" hint={existing ? <span className="text-red-300">Already a character</span> : undefined}>
              {alike.length > 0 && (
                <p className="mb-1.5 text-sm text-amber-300">
                  Already a character:{" "}
                  {alike.map((c, i) => (
                    <span key={c.tag}>
                      {i > 0 && ", "}
                      <Link to={characterHref(c.tag)} onClick={onClose} className="underline hover:text-amber-200">
                        {displayName(c).name}
                      </Link>
                    </span>
                  ))}
                </p>
              )}
              <div className="relative">
                <Input
                  id="new-character-tag"
                  ref={tagInput}
                  value={tag}
                  placeholder="fern_(sousou_no_frieren)"
                  autoComplete="off"
                  onChange={(e) => {
                    // A name copied out of a prompt keeps ComfyUI's paren escapes.
                    setTag(unescapeParens(e.target.value));
                    setSuggest(true);
                  }}
                  onBlur={() => setTimeout(() => setSuggest(false), 150)}
                  onKeyDown={nav.onKeyDown}
                  {...nav.ariaProps}
                />
                {suggest && matches.length > 0 && (
                  <TagSuggestList matches={matches} active={nav.active} onActive={nav.setActive} onPick={(s) => pickTag(s._id)} />
                )}
              </div>
            </Field>

            <Field label="Name" help={HELP.name} htmlFor="new-character-name">
              <Input id="new-character-name" value={name} placeholder={fromTag.name} onChange={(e) => setName(e.target.value)} />
            </Field>

            <Field label="Character LoRA" help={HELP.lora}>
              <Picker
                aria-label="Character LoRA"
                value={lora}
                options={[
                  { value: "", label: "None" },
                  ...(models?.loras ?? []).map((n) => ({ value: n, label: nameOf("lora", n), keywords: n, detail: n.includes("/") ? n : undefined })),
                ]}
                onChange={setLora}
                placeholder="None"
                searchable
                className="w-full"
              />
            </Field>
          </div>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            className="sr-only"
            tabIndex={-1}
            aria-label="Picture to tag"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) tagPicture.mutate(file);
              e.target.value = "";
            }}
          />
        </div>

        <TagBox label="Also tagged as" help={HELP.also} addLabel="Add another tag of theirs" tags={also} onChange={setAlso} taken={alsoTaken} onAdd={addAlso} from={anyone}>
          <OfferChips tags={offeredAlso} onAdd={addAlso} />
        </TagBox>

        <TagBox label="Identity" help={HELP.identity} tags={identity} onChange={setIdentity} taken={taken} onAdd={addIdentity}>
          <OfferChips tags={offered} onAdd={addIdentity} />
        </TagBox>

        <TagBox label="Default outfit" help={HELP.outfit} tags={outfit} onChange={setOutfit} taken={taken} onAdd={adder(setOutfit)} />
      </div>
    </Dialog>
  );
}

/** The picture the tags are read from, and their avatar until they have
 * images: click to choose one,
 * drop or paste it anywhere on the panel, or give its link below it. */
function PictureTile({
  picture,
  busy,
  over,
  link,
  onLink,
  onSendLink,
  onChoose,
}: {
  picture: string | null;
  busy: boolean;
  over: boolean;
  link: string;
  onLink: (link: string) => void;
  onSendLink: (link: string) => void;
  onChoose: () => void;
}) {
  return (
    <div
      className={cn(
        "flex w-32 shrink-0 flex-col overflow-hidden rounded-xl border border-line-strong bg-canvas/70 transition-colors focus-within:border-brand-500/70 sm:w-40",
        picture ? "shadow-tile" : "border-dashed",
        over && "border-solid border-brand-400",
      )}
    >
      <Tooltip
        content={busy ? null : "Moiré reads who they are, their looks and their clothes from it. It's their avatar until they have images of their own."}
        className="min-h-0 flex-1"
      >
        <button
          type="button"
          onClick={onChoose}
          disabled={busy}
          aria-label={picture && !busy ? "Tags from this picture, choose another" : undefined}
          className="group relative w-full overflow-hidden"
        >
          {picture && <img key={picture} src={picture} alt="" className="absolute inset-0 h-full w-full animate-fade-in object-cover object-top" />}
          {busy ? (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-2.5 bg-black/60 px-3 text-sm text-neutral-100">
              <Loader2 size={20} className="animate-spin" />
              Reading tags
            </span>
          ) : picture ? (
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-2 pb-2 pt-8 text-xs font-medium text-white">
              <span className="group-hover:hidden group-focus-visible:hidden">Tags from this picture</span>
              <span className="hidden group-hover:inline group-focus-visible:inline">Choose another</span>
            </span>
          ) : (
            <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 px-3 text-center">
              <ScanSearch size={22} strokeWidth={1.6} className="text-muted transition-colors group-hover:text-brand-300" />
              <span className="text-sm font-medium text-neutral-200">Fill tags from a picture</span>
              <span className="text-balance text-xs text-muted">Choose, drop or paste one</span>
            </span>
          )}
        </button>
      </Tooltip>
      <div className="relative shrink-0 border-t border-line-strong bg-canvas">
        <Link2 size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-faint" />
        <input
          aria-label="Picture link"
          value={link}
          placeholder="Paste a link"
          autoComplete="off"
          inputMode="url"
          disabled={busy}
          onChange={(e) => onLink(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && link.trim()) {
              e.preventDefault();
              onSendLink(link.trim());
            } else if (e.key === "Escape" && link) {
              // Clears the box; Escape on an empty one closes the dialog.
              e.stopPropagation();
              onLink("");
            }
          }}
          className="h-9 w-full bg-transparent pl-8 pr-2 text-sm text-neutral-100 outline-none placeholder:text-muted disabled:text-muted"
        />
      </div>
    </div>
  );
}

/** A labelled box of removable tag chips with a completing field to add more. */
function TagBox({
  label,
  help,
  tags,
  onChange,
  taken,
  onAdd,
  children,
  addLabel = `Add ${label.toLowerCase()} tag`,
  from,
}: {
  label: string;
  help: React.ReactNode;
  addLabel?: string;
  /** What its field suggests, when not the library's tags. */
  from?: readonly TagSuggestion[];
  tags: string[];
  onChange: (tags: string[]) => void;
  taken: ReadonlySet<string>;
  onAdd: (tag: string) => void;
  children?: React.ReactNode;
}) {
  const borderOf = useChipBorderStyle();
  return (
    <div>
      <div className="mb-1.5 flex items-center gap-1.5">
        <span className="text-xs font-medium text-muted">{label}</span>
        {help}
      </div>
      <div
        onMouseDown={(e) => {
          // A click on the box's empty space goes to its input.
          if (e.target === e.currentTarget) {
            e.preventDefault();
            e.currentTarget.querySelector("input")?.focus();
          }
        }}
        className="flex min-h-9 w-full cursor-text flex-wrap items-center gap-1.5 rounded-lg border border-line bg-canvas px-1.5 py-1 transition-colors hover:border-line-strong focus-within:border-brand-500/70"
      >
        {tags.map((t) => (
          <span key={t} style={borderOf(t)} className="inline-flex animate-fade-in items-center gap-1 rounded-md border border-line bg-raised py-0.5 pl-2 pr-1 text-sm text-neutral-100">
            {formatTag(t)}
            <button
              type="button"
              aria-label={`Remove ${t}`}
              onClick={() => onChange(tags.filter((x) => x !== t))}
              className="rounded p-0.5 text-muted hover:bg-line hover:text-neutral-100"
            >
              <X size={13} />
            </button>
          </span>
        ))}
        <TagAddInput ariaLabel={addLabel} from={from} taken={taken} onAdd={onAdd} bare commitOnBlur className="min-w-24 flex-1" />
      </div>
      {children}
    </div>
  );
}

/** Tags offered under a box. */
function OfferChips({ tags, onAdd }: { tags: readonly string[]; onAdd: (tag: string) => void }) {
  if (!tags.length) return null;
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {tags.map((t) => <OfferChip key={t} tag={t} onAdd={onAdd} />)}
    </div>
  );
}

/** A tag offered for a box: click to add it. */
function OfferChip({ tag, onAdd }: { tag: string; onAdd: (tag: string) => void }) {
  return (
    <button
      type="button"
      onClick={() => onAdd(tag)}
      className={cn(
        "inline-flex items-center gap-1 rounded-full border border-line-strong bg-raised px-2.5 py-0.5 text-sm text-neutral-200",
        "hover:border-brand-500 hover:text-white",
      )}
    >
      <Plus size={12} />
      {formatTag(tag)}
    </button>
  );
}
