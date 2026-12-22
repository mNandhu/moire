// Keep coordinates local to the image's transformed parent. The browser
// applies the same zoom, pan and rotation to both layers.
export function imageFrame(w: number, h: number, iw: number, ih: number, cover: boolean) {
  const scale = (cover ? Math.max : Math.min)(w / iw, h / ih);
  const width = iw * scale, height = ih * scale;
  return { left: (w - width) / 2, top: (h - height) / 2, width, height };
}
