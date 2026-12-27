import { describe, expect, it } from "vitest";
import { sanitizeHistory } from "@/lib/chat/history";
import { parseIrcLine } from "@/lib/irc/parser";
import { ownText, sharedBy } from "./compact";
import { privmsgToChat } from "./messages";

const line = (id: string, text: string) =>
  parseIrcLine(
    `@badge-info=subscriber/14;badges=subscriber/12,vip/1;color=#7CB8FF;display-name=TokayTom;emotes=;id=${id};` +
      `tmi-sent-ts=1700000000000;user-id=12 :tokaytom!tokaytom@tokaytom.tmi.twitch.tv PRIVMSG #geckotown :${text}`,
  )!;

describe("ownText", () => {
  it("gives back the same text", () => {
    for (const text of ["", "short", "a line longer than thirteen", 'quotes " and \\ and \n breaks', "emoji 🦎🦎🦎 in a line", "half an emoji \ud83e here"]) {
      expect(ownText(text)).toBe(text);
    }
  });
});

describe("sharedBy", () => {
  it("makes each value once", () => {
    let made = 0;
    const get = sharedBy((key) => ({ key, made: ++made }));
    expect(get("a")).toBe(get("a"));
    expect(get("b")).not.toBe(get("a"));
    expect(made).toBe(2);
  });

  it("starts over when full, so it can't grow without end", () => {
    let made = 0;
    const get = sharedBy((key) => ({ key, made: ++made }), 2);
    for (const key of ["a", "b", "c", "a"]) expect(get(key).key).toBe(key);
    expect(made).toBe(4);
  });
});

describe("chat lines kept in memory", () => {
  it("share the badges of a chatter instead of holding a copy each", () => {
    const one = privmsgToChat(line("1", "hello"));
    const two = privmsgToChat(line("2", "hello again"));
    expect(one.badges).toEqual([
      { setId: "subscriber", version: "12", info: "14" },
      { setId: "vip", version: "1", info: undefined },
    ]);
    expect(two.badges).toBe(one.badges);
  });

  it("do the same when they come back from the saved log", () => {
    const now = 1_700_000_100_000;
    const saved = [privmsgToChat(line("1", "hello")), privmsgToChat(line("2", "hello again"))];
    const [one, two] = sanitizeHistory(JSON.parse(JSON.stringify(saved)), now);
    expect(one).toMatchObject({ id: "1", login: "tokaytom", displayName: "TokayTom", color: "#7CB8FF", userId: "12", text: "hello" });
    expect(one.badges).toEqual(saved[0].badges);
    expect(two.badges).toBe(one.badges);
  });
});
