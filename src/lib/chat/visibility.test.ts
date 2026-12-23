import { describe, expect, it } from "vitest";
import { channelOnScreen, mentionsElsewhere, readMarkerAfterFocus } from "./visibility";

describe("channelOnScreen", () => {
  const grid = ["geckotown", "lizardlounge"];

  it("counts only grid boxes while the grid is showing", () => {
    expect(channelOnScreen("grid", "offgrid", grid, "geckotown")).toBe(true);
    expect(channelOnScreen("grid", "offgrid", grid, "offgrid")).toBe(false);
    expect(channelOnScreen("grid", "geckotown", grid, "geckotown")).toBe(true);
  });

  it("counts only the open channel in focused view", () => {
    expect(channelOnScreen("focused", "geckotown", grid, "geckotown")).toBe(true);
    expect(channelOnScreen("focused", "geckotown", grid, "lizardlounge")).toBe(false);
    expect(channelOnScreen("focused", null, grid, "geckotown")).toBe(false);
  });
});

describe("mentionsElsewhere", () => {
  const channels = { geckotown: { mentions: 2 }, lizardlounge: { mentions: 1 }, iguanaisland: { mentions: 4 }, quiet: { mentions: 0 } };

  it("adds up the chats that aren't on the grid and names the one with the most", () => {
    expect(mentionsElsewhere("grid", "geckotown", ["lizardlounge"], channels)).toEqual({ total: 6, chats: 2, top: "iguanaisland" });
    expect(mentionsElsewhere("grid", null, ["iguanaisland", "lizardlounge"], channels)).toEqual({ total: 2, chats: 1, top: "geckotown" });
  });

  it("in view 1 every chat but the open one is elsewhere, also the ones on the grid", () => {
    expect(mentionsElsewhere("focused", "iguanaisland", ["geckotown", "lizardlounge"], channels)).toEqual({ total: 3, chats: 2, top: "geckotown" });
  });

  it("is null when only chats on screen have mentions, or none has", () => {
    expect(mentionsElsewhere("grid", null, ["geckotown", "lizardlounge", "iguanaisland"], channels)).toBeNull();
    expect(mentionsElsewhere("focused", null, [], { quiet: { mentions: 0 } })).toBeNull();
    expect(mentionsElsewhere("grid", null, [], {})).toBeNull();
  });
});

describe("readMarkerAfterFocus", () => {
  it("clears the divider when the channel was already on the grid", () => {
    expect(readMarkerAfterFocus(true, true, "msg-1")).toBeUndefined();
  });

  it("keeps the divider for an off-grid channel and for focused-to-focused switches", () => {
    expect(readMarkerAfterFocus(true, false, "msg-1")).toBe("msg-1");
    expect(readMarkerAfterFocus(false, false, "msg-1")).toBe("msg-1");
    expect(readMarkerAfterFocus(false, true, "msg-1")).toBe("msg-1");
  });
});
