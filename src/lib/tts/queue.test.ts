import { describe, expect, it } from "vitest";
import { TtsQueue, type TtsUtterance } from "./queue";

const u = (text: string, channel = "a"): TtsUtterance => ({ id: text, login: "k", channel, speakerKey: "k", text, voice: "Aoede" });

describe("TtsQueue", () => {
  it("queue mode keeps order and drops the oldest past 8", () => {
    const q = new TtsQueue();
    for (let i = 0; i < 10; i++) q.enqueue(u(String(i)));
    expect(q.size).toBe(8);
    expect(q.poll()?.text).toBe("2");
  });

  it("latest mode keeps only the newest", () => {
    const q = new TtsQueue();
    q.enqueue(u("1"));
    q.enqueue(u("2"), "latest");
    expect(q.size).toBe(1);
    expect(q.poll()?.text).toBe("2");
  });

  it("clears all or only the lines that match", () => {
    const q = new TtsQueue();
    q.enqueue(u("1", "a"));
    q.enqueue(u("2", "b"));
    q.enqueue(u("3", "b"));
    expect(q.remove((line) => line.channel === "a")).toBe(true);
    expect(q.remove((line) => line.channel === "a")).toBe(false);
    expect(q.channels()).toEqual(["b"]);
    expect(q.remove((line) => line.id === "2")).toBe(true);
    expect(q.poll()?.text).toBe("3");
    q.enqueue(u("4"));
    q.clear();
    expect(q.size).toBe(0);
  });
});
