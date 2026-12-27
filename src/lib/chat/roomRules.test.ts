import { describe, expect, it } from "vitest";
import { roomRules, shortTime } from "./roomRules";

describe("shortTime", () => {
  it("uses the largest unit that needs no rounding", () => {
    expect(shortTime(30)).toBe("30s");
    expect(shortTime(90)).toBe("90s");
    expect(shortTime(600)).toBe("10m");
    expect(shortTime(5_400)).toBe("90m");
    expect(shortTime(7_200)).toBe("2h");
    expect(shortTime(604_800)).toBe("7d");
  });
});

describe("roomRules", () => {
  it("says nothing for a chat without rules, or one that isn't joined yet", () => {
    expect(roomRules(undefined)).toEqual([]);
    expect(roomRules({ emoteOnly: false, subsOnly: false, followersOnly: -1, slow: 0 })).toEqual([]);
  });

  it("names every rule in full, and short for a narrow message box", () => {
    expect(roomRules({ emoteOnly: true, subsOnly: true, followersOnly: 10, slow: 30 })).toEqual([
      { kind: "emotes", label: "Emote-only", short: "emotes" },
      { kind: "subs", label: "Subscribers only", short: "subs" },
      { kind: "followers", label: "Followers (10m+)", short: "10m" },
      { kind: "slow", label: "Slow mode 30s", short: "30s" },
    ]);
  });

  it("tells any follower (0 minutes) from followers-only being off (-1)", () => {
    expect(roomRules({ followersOnly: 0 })).toEqual([{ kind: "followers", label: "Followers only", short: "follow" }]);
    expect(roomRules({ followersOnly: 10_080 })).toEqual([{ kind: "followers", label: "Followers (10080m+)", short: "7d" }]);
  });
});
