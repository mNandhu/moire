import { expect, it } from "vitest";
import { imageFrame, softWindow } from "./regions";

it("centres the letterbox and cover crop", () => {
  expect(imageFrame(200,200,800,400,false)).toEqual({left:0,top:50,width:200,height:100});
  expect(imageFrame(200,200,800,400,true)).toEqual({left:-100,top:0,width:400,height:200});
});
it("keeps the same point through a 2x zoom and thumbnail swap", () => {
  const a = imageFrame(200,200,80,40,false);
  const b = imageFrame(400,400,800,400,false);
  expect(b.top + b.height * .25).toBe(2 * (a.top + a.height * .25));
});
it("gives a soft window even air, whatever the picture's shape", () => {
  // Twice as wide as tall: the same air in pixels is twice the fraction down.
  const [l, t, r, b] = softWindow([0.2, 0.2, 0.6, 0.6], 2);
  expect([l, r].map((v) => +v.toFixed(3))).toEqual([0.186, 0.614]);
  expect([t, b].map((v) => +v.toFixed(3))).toEqual([0.172, 0.628]);
});
it("keeps a soft window big enough to notice, around the same middle", () => {
  const [l, t, r, b] = softWindow([0.5, 0.5, 0.502, 0.502], 1);
  expect(r - l).toBeCloseTo(0.06);
  expect(b - t).toBeCloseTo(0.06);
  expect((l + r) / 2).toBeCloseTo(0.501);
  expect((t + b) / 2).toBeCloseTo(0.501);
});
