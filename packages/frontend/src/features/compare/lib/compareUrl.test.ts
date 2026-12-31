import { expect, it } from "vitest";
import { MAX_COMPARED, comparedIds, compareHref } from "./compareUrl";

it("keeps the images and their order through the address", () => {
  const ids = ["L1:a b/c&d.png", "L1:sub\\e.png"];
  const href = compareHref(ids);
  expect(comparedIds(href.slice(href.indexOf("?")))).toEqual(ids);
});

it("takes each image once, up to the limit", () => {
  expect(comparedIds("?image=a&image=a&image=&image=b")).toEqual(["a", "b"]);
  expect(comparedIds(`?${Array.from({ length: 12 }, (_, i) => `image=${i}`).join("&")}`)).toHaveLength(MAX_COMPARED);
});
