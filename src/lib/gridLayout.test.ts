import { describe, expect, it } from "vitest";
import { layoutViewGrid, linesFit, nameFits, VIEW_MIN_HEIGHT, VIEW_SIZES, viewForSlots, wholeSwitchFits } from "./gridLayout";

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
  it("uses the approved packing: 2x1, 3x1, 2x2, 3x2, 3x3", () => {
    const at = (v: (typeof VIEW_SIZES)[number]) => layoutViewGrid(v, 1600, 900);
    expect(at(1)).toMatchObject({ columns: 1, rows: 1 });
    expect(at(2)).toMatchObject({ columns: 2, rows: 1 });
    expect(at(3)).toMatchObject({ columns: 3, rows: 1 });
    expect(at(4)).toMatchObject({ columns: 2, rows: 2 });
    expect(at(6)).toMatchObject({ columns: 3, rows: 2 });
    expect(at(9)).toMatchObject({ columns: 3, rows: 3 });
  });

  it("fills the area height: the panes touch, with no gap between them", () => {
    expect(layoutViewGrid(4, 1600, 900).cellHeight).toBe(450);
    expect(layoutViewGrid(9, 1600, 900).cellHeight).toBe(300);
    expect(layoutViewGrid(9, 1600, 902).cellHeight).toBe(300);
  });

  it("keeps every pane in a narrow window: fewer columns, then scroll", () => {
    const narrow = layoutViewGrid(9, 360, 700);
    expect(narrow.columns).toBe(1);
    expect(narrow.rows).toBe(9);
    const mid = layoutViewGrid(6, 500, 700);
    expect(mid.columns).toBe(2);
    expect(mid.rows).toBe(3);
  });

  it("leaves room for the line that says there are fewer columns, so the first chat ends in view", () => {
    expect(layoutViewGrid(3, 500, 600)).toMatchObject({ columns: 2, cellHeight: 568 });
    expect(layoutViewGrid(3, 1600, 600)).toMatchObject({ columns: 3, cellHeight: 600 });
  });

  it("never squeezes a pane below the minimum height", () => {
    expect(layoutViewGrid(9, 1600, 200).cellHeight).toBe(VIEW_MIN_HEIGHT);
  });
});

describe("names under the chats", () => {
  it("need chats at least 270 px wide", () => {
    expect(linesFit(3, 810, 700)).toBe(true);
    expect(linesFit(3, 809, 700)).toBe(false);
    expect(linesFit(6, 810, 700)).toBe(true);
    expect(linesFit(2, 540, 700)).toBe(true);
  });

  it("need a wider window with one chat: there's no chat beside it whose line the message box could take too", () => {
    expect(linesFit(1, 560, 700)).toBe(true);
    expect(linesFit(1, 559, 700)).toBe(false);
  });

  it("go back to headers when the chats get so low that they scroll", () => {
    expect(linesFit(4, 1280, 2 * VIEW_MIN_HEIGHT)).toBe(true);
    expect(linesFit(4, 1280, 2 * VIEW_MIN_HEIGHT - 1)).toBe(false);
    expect(linesFit(9, 1280, 2 * VIEW_MIN_HEIGHT)).toBe(false);
  });

  it("show the whole view switch only where the first chat has room for it", () => {
    expect(wholeSwitchFits(1, 740)).toBe(true);
    expect(wholeSwitchFits(1, 739)).toBe(false);
    expect(wholeSwitchFits(2, 1200)).toBe(true);
    expect(wholeSwitchFits(2, 1199)).toBe(false);
    expect(wholeSwitchFits(4, 1200)).toBe(true);
    expect(wholeSwitchFits(9, 1799)).toBe(false);
  });

  it("keep the chat's name beside the message box in wide panes, and wider ones beside the views", () => {
    expect(nameFits(2, 1282, 1)).toBe(true);
    expect(nameFits(2, 1280, 1)).toBe(false);
    expect(nameFits(2, 1728, 0)).toBe(false);
    expect(nameFits(2, 1730, 0)).toBe(true);
    expect(nameFits(1, 864, 0)).toBe(false);
    expect(nameFits(1, 865, 0)).toBe(true);
    // The views are in the bottom row.
    expect(nameFits(4, 1400, 0)).toBe(true);
    expect(nameFits(4, 1400, 2)).toBe(false);
    expect(nameFits(4, 1400, 3)).toBe(true);
  });
});
