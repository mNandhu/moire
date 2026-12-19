import { createContext } from "react";

export type AppliedEdit = {
  key: number;
  added: string[];
  removed: string[];
};

export const AppliedEditContext = createContext<AppliedEdit | null>(null);
