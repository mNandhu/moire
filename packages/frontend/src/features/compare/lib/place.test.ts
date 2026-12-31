import { expect, it } from "vitest";
import { onScreen, parsePlace, placeOf } from "./place";

const screen = { width: 1000, height: 800 };

it("keeps a place as its distance from the nearest edges", () => {
  expect(placeOf({ left: 40, top: 600, width: 200, height: 150 }, screen)).toEqual({ left: true, up: false, x: 40, y: 50 });
  expect(placeOf({ left: 700, top: 90, width: 200, height: 150 }, screen)).toEqual({ left: false, up: true, x: 100, y: 90 });
});

it("stops at the screen's edges", () => {
  expect(onScreen({ left: -30, top: 790, width: 200, height: 150 }, screen)).toMatchObject({ left: 0, top: 650 });
});

it("reads only what it wrote", () => {
  expect(parsePlace('{"left":true,"up":false,"x":4,"y":5}')).toEqual({ left: true, up: false, x: 4, y: 5 });
  expect(parsePlace('{"left":true}')).toBeUndefined();
});
