import { expect, it } from "vitest";
import { newThread } from "../components/conversationState";
import { DEFAULT_FORM } from "./generateForm";
import { attachmentBlock, copyPictures, givenImage, keepPicture, leftOf, libraryImage, MAX_ATTACHED, pastedImage, readAttachment, readAttachments, readPicture, threadPictures } from "./pictures";

const origin = window.location.origin;
const A = "a".repeat(32), B = "b".repeat(32), C = "c".repeat(32);
const data = (types: Record<string, string>, files: File[] = []) =>
  ({ getData: (t: string) => types[t] ?? "", files, types: Object.keys(types) }) as unknown as DataTransfer;
const file = (name: string, type: string) => new File(["x"], name, { type });

it("knows a library image by the address the app shows it at, and no other", () => {
  const id = "lib:sub dir/a#1.png";
  const enc = encodeURIComponent(id);
  expect(libraryImage(`${origin}/api/v1/images/${enc}/thumb?v=3&size=small`)).toBe(id);
  expect(libraryImage(`/api/v1/images/${enc}/file`)).toBe(id);
  expect(libraryImage(`${origin}/image/${enc}?q=lake`)).toBe(id);
  for (const url of [`https://example.com/image/${enc}`, `${origin}/tags/lib:x`, `${origin}/image/%E0%A4%A`, "blob:x", ""]) {
    expect(libraryImage(url)).toBeUndefined();
  }
});

it("takes a library image dragged with a file of itself as the library's, else the first image file", () => {
  const png = file("a.png", "image/png");
  const link = `${origin}/image/${encodeURIComponent("lib:a.png")}`;
  expect(givenImage(data({ "text/uri-list": `# a tile\r\n${link}` }, [png]))).toEqual({ library: "lib:a.png" });
  const html = `<img src="/api/v1/images/${encodeURIComponent("lib:a.png")}/thumb">`;
  expect(givenImage(data({ "text/html": html }, [png]))).toEqual({ library: "lib:a.png" });
  expect(givenImage(data({}, [file("n.txt", "text/plain"), png]))).toEqual({ files: [png] });
  expect(givenImage(data({}, [png, png]))).toEqual({ files: [png, png] });
  // The server says what is wrong with one that is no image.
  const text = file("n.txt", "text/plain");
  expect(givenImage(data({}, [text]))).toEqual({ files: [text] });
  expect(givenImage(data({ "text/html": '<img src="https://example.com/x.png">' }))).toBe("unreadable");
  expect(givenImage(data({ "text/html": "<b>words</b>", "text/uri-list": "https://example.com" }))).toBeNull();
});

it("pastes a file manager's file as the image, and words that came with a picture as words", () => {
  const png = file("picture.png", "image/png"), odd = file("my 100% lake.png", "image/png");
  const pasted = (text: string, files: File[]) => pastedImage(data({ "text/plain": text }, files));
  for (const text of ["", "picture.png", "/home/x/picture.png\n", "file:///home/x/picture.png", "C:\\x\\picture.png"]) {
    expect(pasted(text, [png])).toEqual({ files: [png] });
  }
  expect(pasted("file:///x/my%20100%25%20lake.png", [odd])).toEqual({ files: [odd] });
  expect(pasted("/x/my 100% lake.png", [odd])).toEqual({ files: [odd] });
  expect(pasted("/x/picture.png\r\n/x/my%20100%25%20lake.png", [png, odd])).toEqual({ files: [png, odd] });
  expect(pasted("a cell", [png])).toBeNull();
  expect(pasted("/x/picture.png\nand a word", [png])).toBeNull();
  expect(pasted("words", [])).toBeNull();
});

it("waits for a copy being made before saying an image isn't here", async () => {
  await keepPicture("was", A, "data");
  void copyPictures("was", "now", [A]);
  expect(await readPicture("now", A, true)).toBe("data");
  expect(await readPicture("now", B, true)).toBeNull();
});

it("reads back only an image's name", () => {
  expect(readAttachment({ picture: A, more: 1 })).toEqual({ picture: A });
  expect(readAttachment({ library: "lib:a.png" })).toEqual({ library: "lib:a.png" });
  for (const x of [{ picture: "../x" }, { picture: "data:image/png" }, {}, null, "x"]) expect(readAttachment(x)).toBeUndefined();
});

it("reads a message's images back as a list, the one it took once too", () => {
  expect(readAttachments([{ picture: A }, { picture: "../x" }, { library: "lib:a.png" }])).toEqual([{ picture: A }, { library: "lib:a.png" }]);
  expect(readAttachments({ picture: A })).toEqual([{ picture: A }]);
  for (const x of [[], [{}], undefined, "x"]) expect(readAttachments(x)).toBeUndefined();
  expect(readAttachments(Array.from({ length: 9 }, (_, i) => ({ library: `lib:${i}.png` })))).toHaveLength(MAX_ATTACHED);
});

it("counts what is typed, on its way and kept for taking back as in use", () => {
  const before = { id: 1, message: "a", reply: "", attachments: [{ picture: A }] };
  const t = {
    ...newThread(1, DEFAULT_FORM), staged: [{ picture: B }], sending: { message: "c", attachments: [{ picture: C }] },
    turns: [{ id: 2, message: "b", reply: "", reopens: { turn: before, pending: { options: [], base: DEFAULT_FORM, option: 0, skipped: [] } } }],
  };
  expect([...threadPictures(t)].sort()).toEqual([A, B, C]);
});

it("says why the model can't be shown an image", () => {
  const own = { picture: A }, library = { library: "lib:a.png" };
  const share = { paused: false, hosted: true, pixels_local: true, pixels_hosted: false };
  expect(attachmentBlock(undefined, false, { vision: false }, share)).toBeNull();
  // Not known yet: nothing to say.
  expect(attachmentBlock([own], false, null, share)).toBeNull();
  expect(attachmentBlock([own], false, { vision: false }, share)).toBe("vision");
  expect(attachmentBlock([own], true, { vision: true }, share)).toBe("sharing");
  const local = { ...share, hosted: false, paused: true };
  expect(attachmentBlock([own], false, { vision: true }, local)).toBeNull();
  // A library image goes by memory's rules, but on a private turn as one's own.
  expect(attachmentBlock([library], false, { vision: true }, local)).toBe("sharing");
  expect(attachmentBlock([library], true, { vision: true }, local)).toBeNull();
});

it("keeps the staged images a run didn't take", () => {
  const [a, b] = [{ library: "lib:a.png" }, { library: "lib:b.png" }];
  expect(leftOf([a, b], [{ ...a }])).toEqual([b]);
  expect(leftOf([a], [a])).toBeUndefined();
  expect(leftOf(undefined, [a])).toBeUndefined();
});
