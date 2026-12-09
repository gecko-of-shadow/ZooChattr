import { describe, expect, it } from "vitest";
import {
  cleanChatterVoices,
  copyText,
  matchVoice,
  normalizeLogin,
  parsePaste,
  removeChatterVoice,
  resolveChatterVoice,
  upsertChatterVoice,
  type ChatterVoice,
} from "./chatterVoices";
import { CHIRP_VOICES } from "./voices";

const fixed = () => 0.5;

describe("chatter voice rules", () => {
  it("normalizes logins and matches voices case-blind", () => {
    expect(normalizeLogin(" @KiriDane ")).toBe("kiridane");
    expect(normalizeLogin("abc")).toBeNull();
    expect(normalizeLogin("kiri.dane")).toBeNull();
    expect(matchVoice("aoede")).toBe("Aoede");
    expect(matchVoice("en-US-Chirp3-HD-Kore")).toBe("Kore");
    expect(matchVoice("Bob")).toBeNull();
  });

  it("cleans a stored list (bad lines dropped, last wins)", () => {
    expect(
      cleanChatterVoices([
        { login: "Kiridane", voice: "kore", userId: "1" },
        { login: "x", voice: "Kore" },
        { login: "someone", voice: "nope" },
        { login: "kiridane", voice: "Puck" },
      ]),
    ).toEqual([{ login: "kiridane", voice: "Puck" }]);
  });

  it("resolve learns the id, follows a rename, and refuses another account", () => {
    const list: ChatterVoice[] = [{ login: "kiridane", voice: "Kore" }];
    const learned = resolveChatterVoice(list, "kiridane", "42");
    expect(learned.choice).toEqual({ login: "kiridane", voice: "Kore", userId: "42" });
    const stored = learned.updated!;
    const renamed = resolveChatterVoice(stored, "kiri_new", "42");
    expect(renamed.choice?.login).toBe("kiri_new");
    expect(renamed.updated).toEqual([{ login: "kiri_new", voice: "Kore", userId: "42" }]);
    expect(resolveChatterVoice(stored, "kiridane", "99").choice).toBeNull();
    expect(resolveChatterVoice(stored, "kiridane", "42").updated).toBeNull();
  });

  it("upsert and remove act on the matched chatter only", () => {
    let list: ChatterVoice[] = [{ login: "kiridane", voice: "Kore", userId: "42" }];
    list = upsertChatterVoice(list, "kiri_new", "Puck", "42");
    expect(list).toEqual([{ login: "kiri_new", voice: "Puck", userId: "42" }]);
    expect(upsertChatterVoice(list, "bad.name", "Puck")).toEqual(list);
    expect(upsertChatterVoice(list, "someone", "Nope")).toEqual(list);
    list = upsertChatterVoice(list, "other_one", "Leda");
    expect(removeChatterVoice(list, "kiri_new", "99")).toEqual(list);
    expect(removeChatterVoice(list, "kiri_new", "42")).toEqual([{ login: "other_one", voice: "Leda" }]);
  });

  it("copy text pastes back", () => {
    const list: ChatterVoice[] = [
      { login: "zed_user", voice: "Puck" },
      { login: "abby_user", voice: "Kore" },
    ];
    expect(copyText(list)).toBe("abby_user Kore\nzed_user Puck");
    const back = parsePaste(copyText(list), [], fixed);
    expect(back.result).toEqual([
      { login: "abby_user", voice: "Kore" },
      { login: "zed_user", voice: "Puck" },
    ]);
  });
});

describe("parsePaste", () => {
  it("reads every format", () => {
    const p = parsePaste("kiridane Aoede\nsomeone: kore\nanother = PUCK\n@fourth_one, Leda", [], fixed);
    expect(p.result).toEqual([
      { login: "kiridane", voice: "Aoede" },
      { login: "someone", voice: "Kore" },
      { login: "another", voice: "Puck" },
      { login: "fourth_one", voice: "Leda" },
    ]);
    expect(p.entries.every((e) => e.status === "new")).toBe(true);
  });

  it("gives comma-listed names distinct free voices", () => {
    const existing: ChatterVoice[] = [{ login: "kiridane", voice: "Aoede" }];
    const p = parsePaste("aaaa, bbbb, cccc", existing, fixed);
    const voices = p.result.map((c) => c.voice);
    expect(new Set(voices).size).toBe(4);
    expect(p.entries.map((e) => e.status)).toEqual(["auto", "auto", "auto"]);
  });

  it("marks bad entries with their lines and does not save them", () => {
    const p = parsePaste("ok_name Kore\nbad.name\nfine_name Bob\na b c", [], fixed);
    expect(p.entries.map((e) => [e.line, e.status])).toEqual([
      [1, "new"],
      [2, "badName"],
      [3, "badVoice"],
      [4, "badFormat"],
    ]);
    expect(p.result).toEqual([{ login: "ok_name", voice: "Kore" }]);
    expect(p.badCount).toBe(3);
  });

  it("last repeat wins; kept and changed voices", () => {
    const existing: ChatterVoice[] = [
      { login: "keep_me", voice: "Kore", userId: "5" },
      { login: "change_me", voice: "Kore" },
    ];
    const p = parsePaste("dup_name Puck\ndup_name Leda\nkeep_me\nchange_me Puck", existing, fixed);
    expect(p.entries.map((e) => e.status)).toEqual(["duplicate", "new", "kept", "changed"]);
    expect(p.result).toContainEqual({ login: "keep_me", voice: "Kore", userId: "5" });
    expect(p.result).toContainEqual({ login: "change_me", voice: "Puck" });
    expect(p.result).toContainEqual({ login: "dup_name", voice: "Leda" });
  });

  it("34 names use all 30 voices before reusing any", () => {
    const names = Array.from({ length: 34 }, (_, i) => `name_${i}`).join("\n");
    const p = parsePaste(names, [], fixed);
    const counts = new Map<string, number>();
    for (const c of p.result) counts.set(c.voice, (counts.get(c.voice) ?? 0) + 1);
    expect(counts.size).toBe(30);
    expect(Math.max(...counts.values())).toBe(2);
    expect(p.sharedVoiceChatters).toBe(4);
    expect(p.unchosenVoices).toBe(0);
  });

  it("a voice after a bad name belongs to the bad entry; alone on its line it is a name", () => {
    const p = parsePaste("Kiri.Dane, Aoede\naoede", [], fixed);
    expect(p.entries.map((e) => e.status)).toEqual(["badName", "auto"]);
    expect(p.entries[0].text).toBe("Kiri.Dane, Aoede");
    expect(p.result.map((c) => c.login)).toEqual(["aoede"]);
    expect(CHIRP_VOICES).toContain(p.result[0].voice);
  });
});
