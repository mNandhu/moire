import { createContext, useContext, type ReactNode } from "react";
import { Card } from "@/components/ui";
import { cn } from "@/lib/cn";

export const TagLocks = createContext<{
  selecting: boolean;
  locked: Set<string>;
  toggle: (key: string) => void;
} | null>(null);

export const FlatLayers = createContext(false);

export function LayerFrame({ children, className }: { children: ReactNode; className?: string }) {
  return useContext(FlatLayers)
    ? <div className={cn("py-2", className)}>{children}</div>
    : <Card className={cn("px-3.5 py-2", className)}>{children}</Card>;
}
