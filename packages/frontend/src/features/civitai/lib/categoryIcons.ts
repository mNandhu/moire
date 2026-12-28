import { Accessibility, Box, Building2, Car, Clapperboard, Lightbulb, Mountain, Paintbrush, PawPrint, Shirt, UserRound, Wrench, type LucideIcon } from "lucide-react";

/** The mark of each of CivitAI's categories, by its tag. */
export const CATEGORY_ICONS: Record<string, LucideIcon | undefined> = {
  style: Paintbrush,
  character: UserRound,
  clothing: Shirt,
  poses: Accessibility,
  background: Mountain,
  concept: Lightbulb,
  action: Clapperboard,
  objects: Box,
  vehicle: Car,
  buildings: Building2,
  animal: PawPrint,
  tool: Wrench,
};
