import React, { createContext, useContext } from "react";
import { cn } from "@/lib/cn";

export function Card({
  className,
  hover,
  ...rest
}: React.HTMLAttributes<HTMLDivElement> & { hover?: boolean }) {
  return (
    <div
      className={cn(
        "rounded-xl border border-white/5 bg-surface bg-sheen shadow-panel",
        hover && "card-hover",
        className,
      )}
      {...rest}
    />
  );
}

/** How a `Section` draws itself: a card (the default), or a row of a
 * settings page, which joins the rows beside it into one panel. */
export type SectionLook = "card" | "settings";
export const SectionLookContext = createContext<SectionLook>("card");
/** The label of the settings part a section sits in, shown as its heading:
 * a section titled the same leaves its own title out. */
export const SectionPartLabel = createContext<string | null>(null);

/** A titled content section: used for settings groups and framed panels. */
export function Section({
  title,
  description,
  actions,
  className,
  children,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  const look = useContext(SectionLookContext);
  const partLabel = useContext(SectionPartLabel);
  if (look === "card") return <CardSection {...{ title, description, actions, className, children }} />;

  const titleText = typeof title === "string" ? title : undefined;
  const shownTitle = titleText && partLabel && titleText.toLowerCase() === partLabel.toLowerCase() ? undefined : title;
  const side = !!(shownTitle || description || actions);
  return (
    <section
      className={cn(
        "grid gap-x-10 gap-y-4 border border-line bg-canvas/90 px-6 py-5 rounded-xl",
        // A row with nothing to say on the left (its part's heading says it)
        // gives its controls the whole width.
        // By the width of the settings column (SettingsPage), not the window's.
        side && "[@container_(min-width:36rem)]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]",
        // Rows side by side join into one panel, a hairline between.
        "[[data-sec]+&]:!mt-0 [[data-sec]+&]:rounded-t-none [[data-sec]+&]:border-t-line/60",
        "[&:has(+[data-sec])]:rounded-b-none [&:has(+[data-sec])]:border-b-0",
        className,
      )}
      data-sec
    >
      {side && (
        <div className="space-y-3">
          {(shownTitle || description) && (
            <div className="min-w-0">
              {shownTitle && <h3 className="text-[15px] font-medium text-neutral-50">{shownTitle}</h3>}
              {description && (
                <p className={cn("text-sm leading-relaxed text-neutral-400", shownTitle && "mt-1")}>{description}</p>
              )}
            </div>
          )}
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className="min-w-0 md:pt-0.5">{children}</div>
    </section>
  );
}

function CardSection({
  title,
  description,
  actions,
  className,
  children,
}: {
  title?: React.ReactNode;
  description?: React.ReactNode;
  actions?: React.ReactNode;
  className?: string;
  children?: React.ReactNode;
}) {
  return (
    <Card className={cn("p-5", className)}>
      {(title || actions) && (
        <div
          className={cn(
            "flex items-center justify-between gap-4",
            children != null && "mb-4",
          )}
        >
          <div className="min-w-0">
            {title && (
              <h3 className="font-semibold text-neutral-100">{title}</h3>
            )}
            {description && (
              <p className="text-sm text-muted mt-0.5">{description}</p>
            )}
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
      )}
      {children}
    </Card>
  );
}
