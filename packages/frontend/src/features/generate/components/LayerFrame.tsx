import { createContext, useContext, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export const TagLocks = createContext<{
  selecting: boolean;
  locked: Set<string>;
  toggle: (key: string) => void;
} | null>(null);

/** In Conversation's recipe: a part on its own, with no label or fold. */
export const FlatLayers = createContext(false);

/** In a column beside the prompt: too narrow for a label at a row's start, so
 * it goes over the row. */
export const NarrowLayers = createContext(false);

/** A layer: a row of Manual's sheet, or a part of Conversation's recipe. */
export function LayerFrame({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("py-2", !useContext(FlatLayers) && "px-4", className)}>{children}</div>;
}
