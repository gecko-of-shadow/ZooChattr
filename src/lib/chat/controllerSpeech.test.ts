import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/chat/controller";
import { parseIrcLine, type IrcMessage } from "@/lib/irc/parser";
import type { TtsOutcome } from "@/lib/platform";
import type { TtsEngine, TtsEngineDeps } from "@/lib/tts/engine";
import { startTts } from "@/lib/tts/live";
import { DEFAULT_TTS_SETTINGS, type TtsSettings } from "@/lib/tts/settings";
import { newChannelView, useChat } from "@/store/chat";
import { DEFAULT_SETTINGS } from "@/store/settings";

/** One line as Twitch sends it to the read connection. */
function fromTwitch(raw: string): void {
  const message = parseIrcLine(raw);
  if (!message) throw new Error(`Not an IRC line: ${raw}`);
  (chat as unknown as { onReadMessage(message: IrcMessage): void }).onReadMessage(message);
}

let lines = 0;
/** A chat message; gives back its id, which no other message has. */
function say(channel: string, login: string, text: string): string {
  const id = `line-${++lines}`;
  fromTwitch(
    `@display-name=${login};id=${id};tmi-sent-ts=${Date.now()};user-id=id-${login} :${login}!${login}@${login}.tmi.twitch.tv PRIVMSG #${channel} :${text}`,
  );
  return id;
}

function removeMessage(channel: string, id: string): void {
  fromTwitch(`@login=someone;target-msg-id=${id};tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARMSG #${channel} :gone`);
}

function timeOut(channel: string, login: string): void {
  fromTwitch(`@ban-duration=600;target-user-id=id-${login};tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARCHAT #${channel} :${login}`);
}

function clearChat(channel: string): void {
  fromTwitch(`@tmi-sent-ts=${Date.now()} :tmi.twitch.tv CLEARCHAT #${channel}`);
}

describe("reading chat aloud while moderators remove messages", () => {
  let engine: TtsEngine;
  /** Texts sent to Google, in order. */
  let sent: string[];
  /** Texts the player started. */
  let played: string[];
  /** Google's answer to the running request, and the end of the running clip. */
  let answer: () => void;
  let endClip: () => void;

  function reading(over: Partial<TtsSettings> = {}): void {
    useChat.setState({
      settings: {
        ...DEFAULT_SETTINGS,
        channels: ["zoo", "den"],
        gridChannels: ["zoo", "den"],
        rememberChatHistory: false,
        tts: { ...DEFAULT_TTS_SETTINGS, enabled: true, channels: ["zoo", "den"], sayUsername: false, ...over },
      },
      channels: { zoo: newChannelView("zoo"), den: newChannelView("den") },
    });
  }

  /** Lets the 80 ms paint queue empty itself. */
  const paint = () => vi.advanceTimersByTimeAsync(80);
  const settle = () => vi.advanceTimersByTimeAsync(0);

  async function readOneLine(): Promise<void> {
    answer();
    await settle();
    endClip();
    await settle();
  }

  /** Reads what is still waiting, to the last line. */
  async function readToTheEnd(): Promise<void> {
    for (let i = 0; i < 12; i++) await readOneLine();
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("document", { hasFocus: () => true, hidden: false });
    engine = startTts({ saveChatterVoices: () => undefined, pause: () => undefined });
    sent = [];
    played = [];
    answer = () => undefined;
    endClip = () => undefined;
    const { deps } = engine as unknown as { deps: TtsEngineDeps };
    // The clip carries the text, so the player knows which line it got.
    vi.spyOn(deps, "speak").mockImplementation((text) => {
      sent.push(text);
      return new Promise<TtsOutcome>((resolve) => {
        answer = () => resolve({ kind: "ok", audio: text });
      });
    });
    vi.spyOn(deps.player, "play").mockImplementation((audio) => {
      played.push(audio);
      return new Promise<void>((resolve) => {
        endClip = resolve;
      });
    });
    vi.spyOn(deps.player, "stop").mockImplementation(() => endClip());
    reading();
  });

  afterEach(async () => {
    // Leave nothing for the next test: no running paint timer, no line being read.
    await paint();
    engine.stop();
    await readToTheEnd();
    useChat.setState({ settings: DEFAULT_SETTINGS, channels: {} });
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("skips a waiting message that was removed, and reads the others", async () => {
    say("zoo", "ada", "first");
    const rude = say("zoo", "bob", "rude");
    say("zoo", "cat", "third");
    await paint();
    removeMessage("zoo", rude);
    await readToTheEnd();
    expect(sent).toEqual(["first", "third"]);
    expect(played).toEqual(["first", "third"]);
  });

  it.each([
    ["the message is removed", (id: string) => removeMessage("zoo", id)],
    ["its writer is timed out", () => timeOut("zoo", "bob")],
    ["the chat is cleared", () => clearChat("zoo")],
  ])("stops in the middle of a message when %s, and goes on with the next", async (_what, moderate) => {
    const rude = say("zoo", "bob", "rude");
    say("den", "ada", "next");
    await paint();
    answer();
    await settle();
    expect(played).toEqual(["rude"]);
    moderate(rude);
    await settle();
    expect(sent).toEqual(["rude", "next"]);
  });

  it("does not speak a message that was removed while Google was working on it", async () => {
    const rude = say("zoo", "bob", "rude");
    say("zoo", "ada", "next");
    await paint();
    expect(sent).toEqual(["rude"]);
    removeMessage("zoo", rude);
    await readToTheEnd();
    expect(played).toEqual(["next"]);
  });

  it("a timeout takes that person's lines in that chat with it, nobody else's", async () => {
    say("zoo", "cat", "now playing");
    say("zoo", "bob", "rude one");
    say("zoo", "ada", "fine");
    say("den", "bob", "nice over here");
    say("zoo", "bob", "rude two");
    await paint();
    timeOut("zoo", "bob");
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "fine", "nice over here"]);
  });

  it("a cleared chat is not read, the other chats are", async () => {
    say("zoo", "cat", "now playing");
    say("zoo", "bob", "one");
    say("den", "ada", "two");
    say("zoo", "dan", "three");
    await paint();
    answer();
    await settle();
    clearChat("zoo");
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "two"]);
  });

  it("never sends a line that is removed before it was even painted", async () => {
    say("zoo", "ada", "fine");
    removeMessage("zoo", say("zoo", "bob", "rude"));
    await readToTheEnd();
    expect(sent).toEqual(["fine"]);

    say("zoo", "bob", "rude again");
    timeOut("zoo", "bob");
    await readToTheEnd();
    say("zoo", "cat", "wiped");
    say("den", "ada", "still here");
    clearChat("zoo");
    await readToTheEnd();
    expect(sent).toEqual(["fine", "still here"]);
  });

  it("a removed line doesn't push out the one that waits, with only the newest line kept", async () => {
    reading({ queueMode: "latest" });
    say("zoo", "cat", "now playing");
    await paint();
    say("zoo", "ada", "fine");
    removeMessage("zoo", say("zoo", "bob", "rude"));
    await readToTheEnd();
    expect(sent).toEqual(["now playing", "fine"]);
  });

  it("says the name again when the line that had it was removed", async () => {
    reading({ sayUsername: true });
    say("zoo", "cat", "now playing");
    const link = say("zoo", "bob", "look at my link");
    await paint();
    removeMessage("zoo", link);
    say("zoo", "bob", "why was that removed");
    await paint();
    await readToTheEnd();
    expect(sent).toEqual(["cat says now playing", "bob says why was that removed"]);
  });

  it("the removed line still shows as deleted, and a cleared chat keeps its lines", async () => {
    removeMessage("zoo", say("zoo", "bob", "rude"));
    say("den", "ada", "hello");
    clearChat("den");
    await paint();
    const { zoo, den } = useChat.getState().channels;
    expect(zoo.messages.map((m) => [m.text, !!m.deleted])).toEqual([["rude", true]]);
    expect(den.messages.map((m) => [m.text, !!m.deleted])).toEqual([
      ["hello", false],
      ["A moderator cleared the chat.", false],
    ]);
  });
});
