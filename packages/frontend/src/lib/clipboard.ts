/** Puts `text` on the clipboard, or throws. The browser's clipboard API is
 * missing on a plain http address (a phone opening Moiré by the machine's
 * name), where copying a selection still works. */
export async function copyText(text: string): Promise<void> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);
  const had = document.activeElement;
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true; // no keyboard on a phone
  box.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(box);
  box.focus({ preventScroll: true });
  box.select();
  try {
    if (!document.execCommand("copy")) throw new Error("the browser refused");
  } finally {
    box.remove();
    if (had instanceof HTMLElement) had.focus({ preventScroll: true });
  }
}
