import { useLocalPref } from "@/hooks/useLocalPref";

/** When the image view shows a score on the image: for as long as it has
 * one, or for a moment as it is set. */
export type ScoreOnImage = "always" | "brief";

const parse = (text: string): ScoreOnImage => (text === "brief" ? "brief" : "always");

/** Kept on this device (Settings, Appearance). */
export function useScoreOnImage() {
  return useLocalPref<ScoreOnImage>("moire.imageView.score", "always", { parse, serialize: (v) => v });
}
