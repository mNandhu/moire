import { beforeEach, expect, it } from "vitest";
import { storedJson } from "./localPref";

const list = storedJson("test.list", (got) => (Array.isArray(got) ? got.filter((x): x is string => typeof x === "string") : []));
beforeEach(() => localStorage.clear());

it("keeps a list, and nothing once it is empty", () => {
  expect(list.read()).toEqual([]);
  list.write(["a", "b"]);
  expect(list.read()).toEqual(["a", "b"]);
  list.write([]);
  expect(localStorage.getItem("test.list")).toBeNull();
});

it("leaves out what is malformed", () => {
  localStorage.setItem("test.list", '["a", 1, null]');
  expect(list.read()).toEqual(["a"]);
  localStorage.setItem("test.list", "{not json");
  expect(list.read()).toEqual([]);
});
