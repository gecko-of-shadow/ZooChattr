import { describe, expect, it } from "vitest";
import { isNarrow, layoutViewGrid, nameFits, packView, VIEW_SIZES, viewForSlots, wholeSwitchFits } from "./gridLayout";

describe("view switch sizes", () => {
  it("offers 1, 2, 3, 4, 6 and 9", () => {
    expect([...VIEW_SIZES]).toEqual([1, 2, 3, 4, 6, 9]);
  });

  it("shows an old saved 5, 7 or 8 as the next bigger view", () => {
    expect(viewForSlots(5)).toBe(6);
    expect(viewForSlots(7)).toBe(9);
    expect(viewForSlots(8)).toBe(9);
    for (const v of VIEW_SIZES) expect(viewForSlots(v)).toBe(v);
    expect(viewForSlots(0)).toBe(1);
    expect(viewForSlots(40)).toBe(9);
    expect(viewForSlots(Number.NaN)).toBe(4);
  });
});

describe("layoutViewGrid", () => {
  it("uses the approved packing where there's room: 2x1, 3x1, 2x2, 3x2, 3x3", () => {
    const at = (v: (typeof VIEW_SIZES)[number]) => layoutViewGrid(v, 1600, 900);
    expect(at(1)).toEqual({ columns: 1, rows: 1, lastSpan: 1 });
    expect(at(2)).toEqual({ columns: 2, rows: 1, lastSpan: 1 });
    expect(at(3)).toEqual({ columns: 3, rows: 1, lastSpan: 1 });
    expect(at(4)).toEqual({ columns: 2, rows: 2, lastSpan: 1 });
    expect(at(6)).toEqual({ columns: 3, rows: 2, lastSpan: 1 });
    expect(at(9)).toEqual({ columns: 3, rows: 3, lastSpan: 1 });
  });

  it("uses fewer columns in a narrow window, and the last chat takes the rest of its row", () => {
    // 820 x 620 and half a screen, at a Windows text size of 149 %.
    expect(layoutViewGrid(3, 550, 416)).toEqual({ columns: 2, rows: 2, lastSpan: 2 });
    expect(layoutViewGrid(3, 640, 687)).toEqual({ columns: 2, rows: 2, lastSpan: 2 });
    expect(layoutViewGrid(6, 550, 416)).toEqual({ columns: 2, rows: 3, lastSpan: 1 });
    expect(layoutViewGrid(9, 640, 687)).toEqual({ columns: 2, rows: 5, lastSpan: 2 });
    expect(layoutViewGrid(2, 360, 640)).toEqual({ columns: 1, rows: 2, lastSpan: 1 });
    expect(layoutViewGrid(4, 360, 900)).toEqual({ columns: 1, rows: 4, lastSpan: 1 });
  });

  it("keeps the columns when fewer would only make the chats too low", () => {
    expect(layoutViewGrid(9, 550, 416).columns).toBe(3);
    expect(layoutViewGrid(9, 1600, 200).columns).toBe(3);
    expect(layoutViewGrid(3, 700, 200).columns).toBe(3);
  });

  it("has a place for every chat at any size", () => {
    for (const view of VIEW_SIZES)
      for (let width = 200; width <= 2600; width += 40)
        for (let height = 200; height <= 1600; height += 40) {
          const { columns, rows, lastSpan } = layoutViewGrid(view, width, height);
          expect(view - 1 + lastSpan, `${view} in ${width}x${height}`).toBe(columns * rows);
          expect(lastSpan >= 1 && lastSpan <= columns && lastSpan <= 3).toBe(true);
        }
  });
});

describe("the bottom line", () => {
  it("shows the whole view switch only where the first chat has room for it", () => {
    expect(wholeSwitchFits(packView(1, 1), 740)).toBe(true);
    expect(wholeSwitchFits(packView(1, 1), 739)).toBe(false);
    expect(wholeSwitchFits(packView(2, 2), 1200)).toBe(true);
    expect(wholeSwitchFits(packView(2, 2), 1199)).toBe(false);
    expect(wholeSwitchFits(packView(4, 2), 1200)).toBe(true);
    expect(wholeSwitchFits(packView(9, 3), 1799)).toBe(false);
    // The third of three chats has the whole bottom row.
    expect(wholeSwitchFits(packView(3, 2), 740)).toBe(true);
    expect(wholeSwitchFits(packView(3, 2), 739)).toBe(false);
  });

  it("keeps the chat's name beside the message box in wide panes, and wider ones beside the views", () => {
    const two = packView(2, 2);
    expect(nameFits(two, 1282, 1)).toBe(true);
    expect(nameFits(two, 1280, 1)).toBe(false);
    expect(nameFits(two, 1728, 0)).toBe(false);
    expect(nameFits(two, 1730, 0)).toBe(true);
    expect(nameFits(packView(1, 1), 864, 0)).toBe(false);
    expect(nameFits(packView(1, 1), 865, 0)).toBe(true);
    // The views are in the bottom row.
    const four = packView(4, 2);
    expect(nameFits(four, 1400, 0)).toBe(true);
    expect(nameFits(four, 1400, 2)).toBe(false);
    expect(nameFits(four, 1400, 3)).toBe(true);
  });

  it("is all for the message box in a narrow window", () => {
    expect(isNarrow(719)).toBe(true);
    expect(isNarrow(720)).toBe(false);
  });
});
