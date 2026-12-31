import { beforeEach, expect, it } from "vitest";
import { writeLocalPref } from "@/lib/localPref";
import { PIN_KEY, pinRemixed, readPinned, unpinRemixed } from "./pin";

const byHand = (id: string) => writeLocalPref(PIN_KEY, JSON.stringify({ id }));

beforeEach(() => writeLocalPref(PIN_KEY, null));

it("a remix pins its original until the remix is over", () => {
  pinRemixed({ id: "L:a.png", width: 10, height: 20 });
  expect(readPinned()).toEqual({ id: "L:a.png", width: 10, height: 20, remix: true });
  pinRemixed({ id: "L:b.png" });
  expect(readPinned()?.id).toBe("L:b.png");
  unpinRemixed("L:a.png");
  expect(readPinned()?.id).toBe("L:b.png");
  unpinRemixed("L:b.png");
  expect(readPinned()).toBeNull();
});

it("leaves an image pinned by hand alone", () => {
  byHand("L:mine.png");
  pinRemixed({ id: "L:a.png" });
  unpinRemixed("L:mine.png");
  expect(readPinned()).toEqual({ id: "L:mine.png" });
});

it("reads a broken pin as none", () => {
  writeLocalPref(PIN_KEY, "{");
  expect(readPinned()).toBeNull();
  writeLocalPref(PIN_KEY, '{"id":4}');
  expect(readPinned()).toBeNull();
});
