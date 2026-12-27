import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/cn";

/** The mark of something that folds: down while open, right while folded.
 * (A list that drops down has its own, which turns over.) */
export function FoldChevron({ open, size = 14, className }: { open: boolean; size?: number; className?: string }) {
  return <ChevronDown size={size} aria-hidden className={cn("shrink-0 text-faint transition-transform", !open && "-rotate-90", className)} />;
}

/** A heading that folds what is under it (`controls`, by its id). `after`
 * comes behind the chevron. */
export function FoldButton({ open, onToggle, controls, size, after, disabled, className, chevron, children }: {
  open: boolean;
  onToggle: () => void;
  controls?: string;
  /** The chevron's; `chevron` its own classes. */
  size?: number;
  chevron?: string;
  after?: ReactNode;
  /** Kept open for now: no chevron, no folding. */
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button type="button" aria-expanded={open} aria-controls={controls} disabled={disabled} onClick={onToggle}
      className={cn("flex items-center text-left", className)}>
      {children}
      {!disabled && <FoldChevron open={open} size={size} className={chevron} />}
      {after}
    </button>
  );
}

/** A heading and what it folds, folded until pressed (`defaultOpen`: open). */
export function Disclosure({ heading, defaultOpen = false, size, chevron, className, headingClassName, children }: {
  heading: ReactNode;
  defaultOpen?: boolean;
  size?: number;
  chevron?: string;
  className?: string;
  headingClassName?: string;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div className={className}>
      <FoldButton open={open} onToggle={() => setOpen(!open)} controls={id} size={size} chevron={chevron} className={headingClassName}>{heading}</FoldButton>
      <div id={id} hidden={!open}>{children}</div>
    </div>
  );
}
