import { beforeEach, expect, it } from "vitest";
import { newThread } from "../components/conversationState";
import { DEFAULT_FORM } from "./generateForm";
import { readStored, tabPictures, writeStored } from "./threadStore";
import { NOT_SYNCED } from "./threadSync";

const store = window.localStorage;
const [A, B] = ["a".repeat(32), "b".repeat(32)];
beforeEach(() => store.clear());

it("keeps each tab's own image waiting with its message, and knows of both", () => {
  const t = newThread(1, DEFAULT_FORM);
  writeStored(store, { ...t, staged: [{ picture: A }] }, NOT_SYNCED, new Map(), "tab-one-1");
  writeStored(store, { ...t, sending: { message: "look", attachments: [{ picture: B }] } }, NOT_SYNCED, new Map(), "tab-two-2");
  expect(readStored(store, t.key!, "tab-one-1")?.thread).toMatchObject({ staged: [{ picture: A }] });
  expect(readStored(store, t.key!, "tab-two-2")?.thread).toMatchObject({ staged: undefined, sending: { attachments: [{ picture: B }] } });
  expect(tabPictures(store, t.key!).sort()).toEqual([A, B]);
});
