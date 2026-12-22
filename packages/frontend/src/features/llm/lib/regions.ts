import type { Region } from "./llmApi";

// Keep coordinates local to the image's transformed parent. The browser
// applies the same zoom, pan and rotation to both layers.
export function imageFrame(w: number, h: number, iw: number, ih: number, cover: boolean) {
  const scale = (cover ? Math.max : Math.min)(w / iw, h / ih);
  const width = iw * scale, height = ih * scale;
  return { left: (w - width) / 2, top: (h - height) / 2, width, height };
}

/** The soft window around a place without a real outline, as fractions: the
 * box with some air, never too small to notice. `aspect` is the picture's
 * width over height, so the air is even on every side. */
export function softWindow([l, t, r, b]: Region, aspect: number): Region {
  const w = Math.max(0.06, r - l + 0.028);
  const h = Math.max(0.06 * aspect, b - t + 0.028 * aspect);
  const x = (l + r - w) / 2, y = (t + b - h) / 2;
  return [x, y, x + w, y + h];
}
