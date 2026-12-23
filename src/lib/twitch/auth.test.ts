import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthError, pollDeviceFlow } from "@/lib/twitch/auth";

type Fault = number | "offline";

/** Twitch's device login: the code waits for your approval, hands out its tokens once, and is no use after that. */
class FakeTwitch {
  approved = false;
  private used = false;
  /** What goes wrong with the next requests, one entry each. */
  readonly pollFaults: Fault[] = [];
  readonly checkFaults: Fault[] = [];
  checks = 0;

  readonly fetch = async (input: string): Promise<Response> => {
    const check = input.endsWith("/oauth2/validate");
    if (check) this.checks++;
    const fault = (check ? this.checkFaults : this.pollFaults).shift();
    if (fault === "offline") throw new TypeError("Failed to fetch");
    if (fault) return answer(fault, { status: fault, message: "service unavailable" });
    if (check) return answer(200, { client_id: "cid", login: "me", user_id: "42", scopes: ["chat:read"], expires_in: 14_000 });
    if (!this.approved) return answer(400, { status: 400, message: "authorization_pending" });
    if (this.used) return answer(400, { status: 400, message: "invalid device code" });
    this.used = true;
    return answer(200, { access_token: "access-1", refresh_token: "refresh-1", expires_in: 14_400, scope: ["chat:read"] });
  };
}

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

describe("waiting for the approval on Twitch", () => {
  let twitch: FakeTwitch;

  beforeEach(() => {
    vi.useFakeTimers();
    twitch = new FakeTwitch();
    vi.stubGlobal("fetch", vi.fn(twitch.fetch));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /** One poll, however long it takes: its answer, or the error it ends with. */
  async function poll() {
    const result = pollDeviceFlow("cid", "code").catch((err: unknown) => err);
    await vi.advanceTimersByTimeAsync(60_000);
    return result;
  }

  it.each([
    ["Twitch answers with an error", [503, 503]],
    ["Twitch wants fewer requests", [429]],
    ["the connection is gone", ["offline", "offline"]],
  ] satisfies [string, Fault[]][])("keeps an approved login when %s right after it", async (_, faults) => {
    twitch.approved = true;
    twitch.checkFaults.push(...faults);
    expect(await poll()).toMatchObject({
      status: "success",
      session: { login: "me", userId: "42", accessToken: "access-1", refreshToken: "refresh-1" },
    });
  });

  it("gives up with a clear message when Twitch doesn't answer any more after the approval", async () => {
    twitch.approved = true;
    twitch.checkFaults.push(...Array<Fault>(50).fill(503));
    const err = await poll();
    // An AuthError ends the login. After any other error the used code would be tried again, and "expired" is wrong.
    expect(err).toBeInstanceOf(AuthError);
    expect((err as AuthError).message).toBe(
      "You approved the login, but Twitch then stopped answering. Get a fresh code to try again.",
    );
    expect(twitch.checks).toBe(5);
  });

  it.each([429, 500, 502, 503])("goes on waiting when Twitch answers with %i", async (status) => {
    twitch.pollFaults.push(status);
    expect(await poll()).toEqual({ status: "pending" });
    twitch.approved = true;
    expect(await poll()).toMatchObject({ status: "success" });
  });

  it.each([
    ["authorization_pending", "pending"],
    ["slow_down", "slow_down"],
    ["access_denied", "denied"],
    ["invalid device code", "expired"],
    ["expired_token", "expired"],
  ])("still takes Twitch at its word when it says %s", async (message, status) => {
    vi.stubGlobal("fetch", vi.fn(async () => answer(400, { status: 400, message })));
    expect(await poll()).toEqual({ status });
  });
});
