import { describe, expect, it } from "vitest";
import { snapOpening, snapSheet, stagePull } from "./sheetSnap";

const STOPS = [0, 400, 800]; // full, peek, closed

describe("snapSheet", () => {
  it("settles a slow drag on the nearest stop", () => {
    expect(snapSheet(150, 0, STOPS)).toBe(0);
    expect(snapSheet(350, 0, STOPS)).toBe(1);
    expect(snapSheet(700, 0, STOPS)).toBe(2);
  });

  it("carries a flick on to the next stop", () => {
    // Barely moved from peek, flung up: full.
    expect(snapSheet(380, -1.5, STOPS)).toBe(0);
    // Barely moved from peek, flung down: closed.
    expect(snapSheet(420, 1.5, STOPS)).toBe(2);
  });

  it("never picks past the last stop", () => {
    expect(snapSheet(790, 5, STOPS)).toBe(2);
    expect(snapSheet(5, -5, STOPS)).toBe(0);
  });
});

describe("snapOpening", () => {
  it("opens to the peek on a flick up, however short or hard", () => {
    expect(snapOpening(760, -0.4, STOPS)).toBe(1);
    expect(snapOpening(600, -4, STOPS)).toBe(1);
  });
  it("goes on to full when flicked above the peek", () => {
    expect(snapOpening(390, -0.5, STOPS)).toBe(0);
  });
  it("stays closed on a flick back down or a short slow pull", () => {
    expect(snapOpening(500, 0.5, STOPS)).toBe(2);
    expect(snapOpening(700, 0, STOPS)).toBe(2);
    expect(snapOpening(500, 0, STOPS)).toBe(1);
  });
});

describe("stagePull", () => {
  const closed = { sheet: "closed", below: false, above: false } as const;
  it("waits for enough travel, then goes by its direction", () => {
    expect(stagePull(2, -5, closed)).toBeNull();
    expect(stagePull(4, -12, closed)).toBe("sheet");
    expect(stagePull(-14, -9, closed)).toBe("none");
  });
  it("pulls the sheet down only when it is up", () => {
    expect(stagePull(0, 12, closed)).toBe("none");
    expect(stagePull(0, 12, { ...closed, sheet: "open" })).toBe("sheet");
  });
  it("goes to the batch's row before the sheet, and back to the feed's on the way down", () => {
    expect(stagePull(0, -12, { ...closed, below: true })).toBe("rows");
    expect(stagePull(0, -12, { ...closed, above: true })).toBe("sheet");
    expect(stagePull(0, 12, { ...closed, above: true })).toBe("rows");
    // The open sheet covers the rows.
    expect(stagePull(0, 12, { sheet: "open", below: false, above: true })).toBe("sheet");
  });
  it("only changes rows where the details are at the side", () => {
    expect(stagePull(0, -12, { sheet: null, below: true, above: false })).toBe("rows");
    expect(stagePull(0, -12, { sheet: null, below: false, above: true })).toBe("none");
    expect(stagePull(40, 0, { sheet: null, below: true, above: false })).toBe("none");
  });
});
