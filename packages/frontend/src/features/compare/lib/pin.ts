/** The pinned image: one image kept on screen on every page while others are
 * made or looked through. Kept on this device, so it outlives a reload. */

import { readLocalPref, writeLocalPref } from "@/lib/localPref";
import { useLocalPref } from "@/hooks/useLocalPref";

export const PIN_KEY = "moire.compare.pin";

export type Pinned = {
  id: string;
  width?: number | null;
  height?: number | null;
  /** Pinned by a remix of it, not by hand: it goes when the remix does, and
   * makes way for the next one's. */
  remix?: boolean;
};

const parse = (raw: string): Pinned | null => {
  const v = JSON.parse(raw) as Partial<Pinned> | null;
  return v && typeof v.id === "string" && v.id ? (v as Pinned) : null;
};

/** The pinned image, and setting it (null: unpin). */
export const usePinned = () => useLocalPref<Pinned | null>(PIN_KEY, null, { parse });

export function readPinned(): Pinned | null {
  try {
    return parse(readLocalPref(PIN_KEY) ?? "null");
  } catch {
    return null;
  }
}

const write = (pin: Pinned | null) => writeLocalPref(PIN_KEY, pin && JSON.stringify(pin));

/** A remix of `image` started: it is pinned, unless the user pinned another
 * one by hand. */
export function pinRemixed(image: Omit<Pinned, "remix">): void {
  const now = readPinned();
  if (!now || (now.remix && now.id !== image.id)) write({ ...image, remix: true });
}

/** The draft remixes `image`, or nothing: a pin another remix made goes, one
 * made by hand stays. */
export function keepRemixPin(image: string | undefined): void {
  const now = readPinned();
  if (now?.remix && now.id !== image) write(null);
}
