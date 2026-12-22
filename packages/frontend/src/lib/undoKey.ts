/** Whether a keydown is undo (Ctrl/Cmd+Z), redo (Ctrl/Cmd+Shift+Z, Ctrl+Y)
 * or neither. By the key's place too, so a non-Latin layout still works. */
export function undoKey(e: {
  key: string;
  code?: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): "undo" | "redo" | null {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = e.key.toLowerCase();
  const latin = /^[a-z]$/.test(key);
  const is = (letter: string) => key === letter || (!latin && e.code === `Key${letter.toUpperCase()}`);
  if (is("z")) return e.shiftKey ? "redo" : "undo";
  if (is("y") && !e.shiftKey) return "redo";
  return null;
}
