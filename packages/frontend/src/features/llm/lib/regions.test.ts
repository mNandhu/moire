import { expect, it } from "vitest";
import { imageFrame } from "./regions";

it("centres the letterbox and cover crop", () => {
  expect(imageFrame(200,200,800,400,false)).toEqual({left:0,top:50,width:200,height:100});
  expect(imageFrame(200,200,800,400,true)).toEqual({left:-100,top:0,width:400,height:200});
});
it("keeps the same point through a 2x zoom and thumbnail swap", () => {
  const a = imageFrame(200,200,80,40,false);
  const b = imageFrame(400,400,800,400,false);
  expect(b.top + b.height * .25).toBe(2 * (a.top + a.height * .25));
});
