import { describe, expect, it } from "vitest";
import { undoKey } from "./undoKey";

describe("undoKey", () => {
  const k = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}, code?: string) =>
    undoKey({ key, code, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });
  it("reads Ctrl or Cmd Z, Shift for redo, Ctrl Y", () => {
    expect(k("z", { ctrlKey: true })).toBe("undo");
    expect(k("z", { metaKey: true })).toBe("undo");
    expect(k("Z", { ctrlKey: true, shiftKey: true })).toBe("redo");
    expect(k("y", { ctrlKey: true })).toBe("redo");
    expect(k("z")).toBeNull();
    expect(k("z", { ctrlKey: true, altKey: true })).toBeNull();
  });
  it("finds the key by its place on another layout", () => {
    expect(k("я", { ctrlKey: true }, "KeyZ")).toBe("undo");
  });
});
