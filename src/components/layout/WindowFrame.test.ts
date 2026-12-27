import { describe, expect, it } from "vitest";
import { wentToTop } from "./WindowFrame";

describe("a pointer that left the page", () => {
  it("is on the top edge when it was thrown up there and the screen ends", () => {
    expect(wentToTop({ y: 40, step: -30, stops: true })).toBe(true);
    expect(wentToTop({ y: 6, step: -90, stops: true })).toBe(true);
  });

  it("is on the top edge when it went there slowly", () => {
    expect(wentToTop({ y: 5, step: -1, stops: false })).toBe(true);
    expect(wentToTop({ y: 5, step: -1, stops: true })).toBe(true);
  });

  it("went out over the top of a window that isn't at the top of the screen", () => {
    expect(wentToTop({ y: 6, step: -30, stops: false })).toBe(false);
  });

  it("went somewhere else", () => {
    expect(wentToTop({ y: 300, step: -200, stops: true })).toBe(false); // out at a side, on its way up
    expect(wentToTop({ y: 40, step: 0, stops: true })).toBe(false);
    expect(wentToTop({ y: 20, step: 10, stops: true })).toBe(false);
  });
});
