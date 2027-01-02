// End-to-end run against the mock Twitch (scripts/mock-twitch.mjs) in headless Chrome.
//
//   npm run mock:twitch &   npm run dev:mock &   npm run e2e:mock
//
// E2E_MOTION=reduce runs it as on a PC whose Windows animation effects are off.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

const url = process.env.E2E_URL ?? "http://127.0.0.1:17440";
const mock = process.env.MOCK_HTTP ?? "http://127.0.0.1:17423";
const out = process.env.E2E_OUT ?? "test-results/e2e";
function defaultChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}
const chromePath = defaultChromePath();
fs.mkdirSync(out, { recursive: true });

const browser = await chromium.launch({ executablePath: chromePath, headless: true });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: process.env.E2E_MOTION === "reduce" ? "reduce" : "no-preference" });
// Twitch's own pictures (emotes, badges) come from its image server. The run answers for it, so it needs no internet.
const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
await context.route("https://static-cdn.jtvnw.net/**", (route) => route.fulfill({ contentType: "image/png", body: pixel }));
const page = await context.newPage();
// Fail a broken step in seconds, not Playwright's default 30 s per click.
page.setDefaultTimeout(10_000);
context.on("page", (popup) => popup.close());
const pageErrors = [];
page.on("pageerror", (err) => pageErrors.push(String(err)));

let failures = 0;
async function step(name, fn) {
  try {
    await fn();
    console.log(`  ok  ${name}`);
  } catch (err) {
    failures++;
    // Which line of this script failed (a timeout alone doesn't say which wait it was).
    const where = String(err?.stack ?? "").split("\n").find((line) => line.includes("e2e-mock.mjs"))?.trim() ?? "";
    console.log(`FAIL  ${name}\n      ${String(err).split("\n")[0]}${where ? `\n      ${where}` : ""}`);
    await page.screenshot({ path: path.join(out, `fail-${name.replace(/\W+/g, "-")}.png`) }).catch(() => {});
  }
}
const shot = (name) => page.screenshot({ path: path.join(out, `${name}.png`) });
/** View switch (bottom left): 1 = single, 2/3/4/6/9 = grid. In narrow chats it only shows the current number until you point at it. */
const view = async (n) => {
  const button = page.getByTestId(`view-${n}`);
  if (!(await button.isVisible())) await page.getByTestId("bottom-bar-left").getByRole("radiogroup").hover();
  await button.click();
};
/** Collects what the window is told to do: a browser tab has no window to move or close. Again after a reload. */
const watchWindow = () =>
  page.evaluate(() => {
    if (!window.__window) addEventListener("zoochattr:window", (event) => window.__window.push(event.detail));
    window.__window = [];
  });
/** What the window was told to do since the last time. */
const windowTold = () => page.evaluate(() => window.__window.splice(0).join());
const inSingle = async () => (await page.getByTestId("view-1").getAttribute("aria-checked")) === "true";
/** The grid pane (0-based) showing a channel, or null. */
const paneOf = async (name) => {
  const pane = page.locator(`[data-grid-channel="${name}"]`);
  return (await pane.count()) ? Number(await pane.getAttribute("data-pane-index")) : null;
};
/** The first empty grid pane, or null. */
const firstEmptyPane = async () => {
  const ids = await page
    .locator("[data-testid^='pane-empty-']")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")).filter((id) => /^pane-empty-\d+$/.test(id)));
  return ids.length ? Number(ids[0].slice("pane-empty-".length)) : null;
};
/** Opens a pane's channel picker ("⋯", or "Pick a channel" on an empty pane): a grid index or "single". */
const openPickerIn = async (pane) => {
  const ids = pane === "single" ? ["single-pick", "pane-empty-single"] : [`pane-pick-${pane}`, `pane-empty-${pane}`];
  for (const id of ids) {
    const button = page.getByTestId(id);
    if (await button.count()) {
      await button.click();
      break;
    }
  }
  const search = page.getByTestId("channel-picker-search");
  await search.waitFor({ timeout: 3_000 });
  return search;
};
/** Loads a channel into a pane with its picker (the picker's "Add #name" when it isn't in the app yet). */
const pick = async (pane, name) => {
  const search = await openPickerIn(pane);
  await search.fill(name);
  const row = page.getByTestId(`picker-row-${name}`);
  if (await row.count()) await row.click();
  else await page.getByTestId("picker-add").click();
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
};
/** Adding a channel happens only in a pane's picker: view 1's pane, or the first empty grid pane. */
const addChannel = async (name) => {
  const pane = (await inSingle()) ? "single" : await firstEmptyPane();
  if (pane === null) throw new Error(`no empty pane to add #${name} into`);
  await pick(pane, name);
};
/** Read one channel alone (view 1). */
const openAlone = async (name) => {
  await view(1);
  await pick("single", name);
};
/** Puts a channel in the first empty grid pane unless it's already on screen. */
const showInGrid = async (name) => {
  if ((await paneOf(name)) !== null) return;
  const empty = await firstEmptyPane();
  if (empty !== null) await pick(empty, name);
};
/** "−" on the pane showing a channel. */
const clearPaneOf = async (name) => {
  const index = await paneOf(name);
  if (index === null) throw new Error(`#${name} isn't in a pane`);
  await page.getByTestId(`pane-clear-${index}`).click();
  await page.getByTestId(`pane-empty-${index}`).waitFor({ timeout: 3_000 });
  return index;
};
/** Waits (picker open) for a channel's picker row whose spoken name matches, e.g. "unread". */
const pickerRowSays = async (pane, name, text) => {
  await openPickerIn(pane);
  await page.locator(`[data-testid="picker-row-${name}"][aria-label*="${text}"]`).waitFor({ timeout: 5_000 });
  await page.keyboard.press("Escape");
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
};
/** Opens Settings (gear) at a section unless it is already open there. */
const openSettings = async (section) => {
  const panel = page.getByTestId("settings-panel");
  if (!(await panel.count())) await page.getByTestId("settings-gear").click();
  await panel.waitFor({ timeout: 3_000 });
  if (section) {
    const escaped = section.replace(/[&]/g, "\\$&");
    await panel.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: new RegExp(`^${escaped}`) }).click();
  }
  return panel;
};
const closeSettings = async () => {
  await page.keyboard.press("Escape");
  await page.getByTestId("settings-panel").waitFor({ state: "detached", timeout: 3_000 });
};
/** Logged in and the message box (or its "chat in #x" unlock) is showing instead of the login prompt. */
const canChat = () =>
  page.locator("[data-composer], [data-testid='channel-switch-unlock']").first().waitFor({ timeout: 15_000 });
const mockPost = (p) => fetch(`${mock}${p}`, { method: "POST" });
const rowsWith = (text) => page.locator(".chat-row", { hasText: text });
/** The text on one line, however the page breaks it up. */
const words = (text) => text.trim().replace(/\s+/g, " ");
/** Makes a chat in the grid the one you write in, by keyboard. */
const goTo = async (name) => page.keyboard.press(`Control+${(await paneOf(name)) + 1}`);
/** Confirm-before-typing hides the box until this click. No-op when that setting is off. */
const messageBox = async (scope, channel) => {
  const root = scope ?? page;
  const unlock = root.getByRole("button", { name: new RegExp(`chat in #${channel}`, "i") });
  if ((await unlock.count()) && (await unlock.first().isVisible())) await unlock.first().click();
  return root.getByLabel(new RegExp(`^Message #${channel}$`, "i"));
};

await mockPost("/__unfail-emotes");
// Live status is read at login and then every 90 s, so set it up front.
await mockPost("/__live?channel=geckotown&viewers=1234");
await mockPost("/__offline?channel=lizardlounge");
await mockPost("/__new-scopes");
await page.goto(url);
await page.evaluate(() => {
  localStorage.clear();
  sessionStorage.clear();
});
await page.reload();

await step("empty panes on first launch, nothing above them", async () => {
  await page.getByTestId("pane-empty-0").waitFor({ timeout: 10_000 });
  for (let i = 0; i < 4; i++) await page.getByTestId(`pane-empty-${i}`).waitFor({ timeout: 2_000 });
  if (await page.getByTestId("top-bar").count()) throw new Error("the top bar is still there");
  if (await page.getByTestId("add-channel-tile").count()) throw new Error("the old + tile is still there");
  await shot("01-empty");
});

await step("join a channel and read mock chat", async () => {
  await addChannel("geckotown");
  await rowsWith(/Leopard_Lou|TokayTom|CrestedCarl/).first().waitFor({ timeout: 15_000 });
  if ((await paneOf("geckotown")) !== 0) throw new Error(`#geckotown went into pane ${await paneOf("geckotown")}`);
});

await step("reject an invalid channel name", async () => {
  const search = await openPickerIn(await firstEmptyPane());
  await search.fill("bad name!");
  await page.getByTestId("picker-invalid").getByText("doesn't look like a Twitch channel").waitFor({ timeout: 3_000 });
  if (await page.getByTestId("picker-add").count()) throw new Error("offered to add a bad name");
  // A pasted VOD address must not become the channel "videos".
  await search.fill("https://www.twitch.tv/videos/1234567890");
  await page.getByTestId("picker-invalid").waitFor({ timeout: 3_000 });
  await page.keyboard.press("Escape");
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
});

await step("join a second channel", async () => {
  await addChannel("lizardlounge");
  await page.getByTestId("grid-header-lizardlounge").waitFor();
});

await step("grid shows each channel in its own box", async () => {
  await view(2);
  await showInGrid("geckotown");
  await showInGrid("lizardlounge");
  await page.getByRole("region", { name: "#geckotown chat" }).locator(".chat-row").first().waitFor({ timeout: 20_000 });
  await page.getByRole("region", { name: "#lizardlounge chat" }).locator(".chat-row").first().waitFor({ timeout: 20_000 });
  // Log panes must have real height — zero-height absolute ChatLog looks like "composer only".
  const logH = await page.getByTestId("grid-log-geckotown").evaluate((el) => el.clientHeight);
  if (logH < 80) throw new Error(`grid log collapsed to ${logH}px`);
  await shot("02-grid");
});

await step("grid still shows messages after visiting focused view", async () => {
  await openAlone("geckotown");
  await page.getByLabel("Chat messages").locator(".chat-row").first().waitFor({ timeout: 10_000 });
  await view(2);
  await page.getByRole("region", { name: "#geckotown chat" }).locator(".chat-row").first().waitFor({ timeout: 10_000 });
  await page.getByRole("region", { name: "#lizardlounge chat" }).locator(".chat-row").first().waitFor({ timeout: 10_000 });
});

await step("off-grid channel counts unread while the grid is showing", async () => {
  await view(2);
  // "−" empties the pane in place; the channel stays joined and counts unread (shown in the picker).
  const index = await clearPaneOf("geckotown");
  if ((await paneOf("lizardlounge")) !== 1) throw new Error("the other pane moved");
  await mockPost("/__burst?channel=geckotown&n=2");
  await openPickerIn(index);
  await page.locator('[data-testid="picker-row-geckotown"][aria-label*="unread"]').waitFor({ timeout: 5_000 });
  await page.getByTestId("picker-row-geckotown").click();
  await page.getByRole("region", { name: "#geckotown chat" }).locator(".chat-row").first().waitFor({ timeout: 10_000 });
  if ((await paneOf("geckotown")) !== index) throw new Error(`#geckotown came back in pane ${await paneOf("geckotown")}, not ${index}`);
});

await step("focused view counts unread on other channels", async () => {
  await openAlone("geckotown");
  await mockPost("/__burst?channel=lizardlounge&n=3");
  await pickerRowSays("single", "lizardlounge", "unread");
  await shot("03-focused-unread");
});

await step("returning to a channel marks where you left off", async () => {
  await openAlone("lizardlounge");
  await mockPost("/__burst?channel=geckotown&n=3");
  await page.waitForTimeout(1_000);
  await openAlone("geckotown");
  await page.getByText("New since you left").waitFor({ timeout: 3_000 });
});

await step("device-code login", async () => {
  await page.getByTestId("login-prompt").click();
  await page.getByRole("button", { name: "Get a login code" }).click();
  await page.getByText("GECKO123").waitFor({ timeout: 5_000 });
  await shot("04-login-code");
  await canChat();
});

await step("Twitch follows show in the picker with live dots and viewer counts", async () => {
  await openPickerIn("single");
  const following = page.getByTestId("picker-section-following");
  const added = page.getByTestId("picker-section-added");
  // Followed on mock Twitch but never added in the app: listed, not joined.
  const follow = following.getByTestId("picker-row-chameleoncafe");
  await follow.waitFor({ timeout: 10_000 });
  if (!/chat not open/.test((await follow.getAttribute("aria-label")) ?? "")) throw new Error("follow-only row label");
  await following.locator('[data-testid="picker-row-geckotown"] [data-live-dot]').waitFor({ timeout: 10_000 });
  const label = (await following.getByTestId("picker-row-geckotown").getAttribute("aria-label")) ?? "";
  if (!label.includes("live, 1,234 watching")) throw new Error(`live label: "${label}"`);
  if (await following.locator('[data-testid="picker-row-lizardlounge"] [data-live-dot]').count()) throw new Error("offline channel has a live dot");
  // Followed channels added by hand earlier sit under Following only.
  if (await added.locator("[data-testid^='picker-row-']").count()) throw new Error("a followed channel is also under Added");
  await shot("04c-follows");
  await page.keyboard.press("Escape");
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
  await page.getByTestId("single-status").filter({ hasText: "1,234 watching" }).waitFor({ timeout: 5_000 });
  const channels = await page.evaluate(() => JSON.parse(localStorage.getItem("zoochattr.settings") || "{}").channels);
  if (channels.includes("chameleoncafe")) throw new Error("a follow was joined without asking");
});

await step("channel switch blocks send until unlock (in the chat's own line)", async () => {
  await page.getByTestId("single-header").getByTestId("channel-switch-ack").waitFor({ timeout: 5_000 });
  // The sentence is the button's tooltip now, not a line above it.
  const why = await page.getByTestId("channel-switch-unlock").getAttribute("title");
  if (why !== "You switched channels. Confirm before sending.") throw new Error(`unlock tooltip: "${why}"`);
  if (await page.getByTestId("channel-switch-ack").locator("p").count()) throw new Error("the line above the button is back");
  const unlock = page.getByTestId("channel-switch-unlock");
  if (words(await unlock.innerText()) !== "chat in #geckotown") {
    throw new Error(`unlock button text: "${await unlock.innerText()}"`);
  }
  await shot("04b-channel-ack");
  await unlock.click();
  await page.getByLabel("Message #geckotown").waitFor({ timeout: 3_000 });
});

await step("one line under the chat: 1 2 3 4 6 9 left, then its name and the message box, gear right; nothing above the chat", async () => {
  const viewport = page.viewportSize();
  const bar = await page.getByTestId("single-header").boundingBox();
  if (!bar || Math.abs(bar.y + bar.height - viewport.height) > 1) throw new Error(`the line isn't at the bottom: ${JSON.stringify(bar)}`);
  const first = await page.getByTestId("bottom-bar-left").getByTestId("view-1").boundingBox();
  const last = await page.getByTestId("bottom-bar-left").getByTestId("view-9").boundingBox();
  const middle = await page.locator(".zc-line-box").boundingBox();
  const gear = await page.getByTestId("bottom-bar-right").getByTestId("settings-gear").boundingBox();
  if (!gear || !middle || !first || !last) throw new Error("a part of the line is missing");
  if (first.x > 24) throw new Error(`view switch isn't at the left (x=${first.x})`);
  if (viewport.width - (gear.x + gear.width) > 24) throw new Error("gear isn't at the right");
  if (!(last.x + last.width <= middle.x && middle.x + middle.width <= gear.x)) throw new Error("the order isn't views / box / gear");
  await page.locator(".zc-line-box").getByLabel("Message #geckotown").waitFor({ timeout: 2_000 });
  await page.getByTestId("bottom-bar-right").getByTestId("connection-status").waitFor({ timeout: 2_000 });
  // Same active style as before: the current view is the filled (primary) button.
  if ((await page.getByTestId("view-1").getAttribute("aria-checked")) !== "true") throw new Error("view 1 isn't marked current");
  if (!/\bbg-primary\b/.test((await page.getByTestId("view-1").getAttribute("class")) ?? "")) throw new Error("current view lost its filled style");
  // Nothing above the chat: its text starts at the very top of the window.
  const log = await page.getByLabel("Chat messages").boundingBox();
  if (!log || log.y > 1) throw new Error(`something sits above the chat (it starts at y=${log?.y})`);
  // The gear still opens the same Settings panel.
  await page.getByTestId("settings-gear").click();
  await page.getByTestId("settings-panel").waitFor({ timeout: 3_000 });
  await closeSettings();
  await shot("04d-one-line");
});

await step("the window's title bar comes only at the top edge: it moves, maximizes, minimizes and closes", async () => {
  const viewport = page.viewportSize();
  const middle = viewport.width / 2;
  await watchWindow();
  const expectTold = async (want, after) => {
    const got = await windowTold();
    if (got !== want) throw new Error(`${after}: the window was told "${got}", not "${want}"`);
  };
  // The strip with the name, and the buttons on it.
  const barIs = (opacity) =>
    page.waitForFunction(
      (o) => ["window-strip", "window-buttons"].every((id) => getComputedStyle(document.querySelector(`[data-testid='${id}']`)).opacity === o),
      opacity,
      { timeout: 2_000 },
    );
  const drag = async (y) => {
    await page.mouse.move(middle, y);
    await page.mouse.down();
    await page.mouse.move(middle + 20, y + 3, { steps: 4 });
    await page.mouse.up();
  };
  await page.mouse.move(middle, 300);
  await barIs("0");
  // A little lower is the chat's own text: nothing there moves the window, and no button is in the way.
  await drag(24);
  await expectTold("", "a drag over the chat's first line");
  await page.mouse.click(viewport.width - 14, 24);
  await expectTold("", "a click in the chat's top corner");

  await page.mouse.move(middle, 4);
  await barIs("1");
  await page.getByTestId("window-strip").getByText("ZooChattr").waitFor({ timeout: 2_000 });
  await page.waitForTimeout(250);
  await shot("04d2-window-strip");
  await drag(6);
  await expectTold("startDragging", "a drag at the top edge");
  await page.mouse.dblclick(middle, 6);
  await expectTold("toggleMaximize", "a double-click at the top edge");
  const buttons = page.getByTestId("window-buttons");
  // It stays whole while the pointer is on its buttons, and on the way from one to the next.
  for (const name of ["Minimize", "Maximize", "Close", "Minimize"]) {
    await buttons.getByRole("button", { name }).hover();
    await page.waitForTimeout(300);
    const look = await page.getByTestId("window-strip").evaluate((strip) => `${getComputedStyle(strip).opacity} ${strip.offsetHeight}`);
    if (look !== "1 32") throw new Error(`with the pointer on ${name} the title bar's opacity and height are ${look}, not 1 32`);
  }
  for (const [name, action] of [["Minimize", "minimize"], ["Maximize", "toggleMaximize"], ["Close", "close"]]) {
    await buttons.getByRole("button", { name }).click();
    await expectTold(action, name);
  }
  await page.mouse.move(middle, 300);
  await barIs("0");

  // The name and the buttons come and go as one piece, also when the pointer goes straight to a button. One that only
  // passes through brings up neither.
  const watchBar = () =>
    page.evaluate(() => {
      const seen = (window.__bar = []);
      const look = () => {
        if (window.__bar !== seen) return;
        const now = ["window-strip", "window-buttons"].map((id) => Number(getComputedStyle(document.querySelector(`[data-testid='${id}']`)).opacity).toFixed(1)).join("/");
        if (seen.at(-1) !== now) seen.push(now);
        requestAnimationFrame(look);
      };
      look();
    });
  const barSeen = () => page.evaluate(() => { const seen = window.__bar; window.__bar = null; return seen; });
  for (const name of ["Maximize", "Close"]) {
    const box = await buttons.getByRole("button", { name }).boundingBox();
    const x = box.x + box.width / 2;
    await watchBar();
    await page.mouse.move(x, 200);
    await page.mouse.move(x, 6);
    await page.mouse.move(x, 16);
    await page.waitForTimeout(500);
    await page.mouse.move(x, 300);
    await page.waitForTimeout(400);
    const seen = await barSeen();
    const apart = seen.filter((now) => now.split("/")[0] !== now.split("/")[1]);
    if (apart.length || !seen.includes("1.0/1.0") || seen.at(-1) !== "0.0/0.0") throw new Error(`straight to ${name}, the bar and its buttons were ${seen.join(" ")}`);
  }
  await watchBar();
  await page.evaluate((x) => {
    // Both moves in one go, so a slow computer can't make a stop of it.
    const at = (type, el, y) => el.dispatchEvent(new PointerEvent(type, { bubbles: true, clientX: x, clientY: y, pointerType: "mouse" }));
    const strip = document.querySelector("[data-testid='window-strip']");
    at("pointerover", strip, 6);
    at("pointerout", strip, 6);
  }, middle);
  await page.waitForTimeout(500);
  const passed = await barSeen();
  if (passed.join() !== "0.0/0.0") throw new Error(`for a pointer that only passes through, the bar and its buttons were ${passed.join(" ")}`);

  // Thrown to the top of the screen the pointer ends on the window's resize edge, outside the page: it comes for that too.
  await page.evaluate(() => Object.defineProperty(window, "screenY", { value: 0, configurable: true }));
  await page.mouse.move(middle, 60);
  await page.mouse.move(middle, -1);
  await barIs("1");
  await page.waitForTimeout(300);
  await barIs("1");
  await page.mouse.move(middle, 200);
  await barIs("0");
});

await step("what a chat asks of you sits beside your text, not on a line of its own", async () => {
  const input = await messageBox(page, "geckotown");
  await mockPost("/__room?channel=geckotown&followers=10&slow=30");
  const rules = page.locator(".zc-line-box").getByTestId("room-rules");
  await rules.waitFor({ timeout: 5_000 });
  const said = await rules.locator("[title]").evaluateAll((els) => els.map((el) => el.getAttribute("title")));
  if (said.join() !== "Followers (10m+),Slow mode 30s") throw new Error(`the rules say "${said.join()}"`);
  await rules.getByText("10m", { exact: true }).waitFor({ timeout: 2_000 });
  const middleOf = async (what) => {
    const box = await what.boundingBox();
    return box.y + box.height / 2;
  };
  const off = (await middleOf(rules)) - (await middleOf(input));
  if (Math.abs(off) > 2) throw new Error(`the rules are ${off} px off the line you type in`);
  await shot("04d3-room-rules");
  await mockPost("/__room?channel=geckotown");
  await rules.waitFor({ state: "detached", timeout: 5_000 });
});

await step("send a message; Twitch's echo replaces the local copy (with emote)", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("hello from ZooChattr Kappa");
  await input.press("Enter");
  await rowsWith("hello from ZooChattr").locator('img[alt="Kappa"]').first().waitFor({ timeout: 8_000 });
  await page.waitForTimeout(1_500);
  const copies = await rowsWith("hello from ZooChattr").count();
  if (copies !== 1) throw new Error(`expected 1 copy of the sent message, saw ${copies}`);
  await shot("05-sent");
});

await step("failed sends show Twitch's reason", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("please fail-me");
  await input.press("Enter");
  await page.getByText("Not sent: Your message was not sent because you are sending messages too quickly.").waitFor({ timeout: 8_000 });
});

await step("unsupported slash commands are explained", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("/ban someone");
  await input.press("Enter");
  await page.getByText("isn't available here").waitFor({ timeout: 3_000 });
  await input.fill("");
});

await step("/me sends an action", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("/me licks its eyeball");
  await input.press("Enter");
  await rowsWith("licks its eyeball").first().waitFor({ timeout: 8_000 });
});

await step("7TV, BTTV and FFZ emotes render in chat", async () => {
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("geckoWave peepoHappy LilZ KEKW"));
  const row = page.locator(".chat-row", { has: page.locator('img[alt="LilZ"]') }).last();
  // BTTV's pictures come from its real CDN (not mocked), so offline they fall back to the name.
  for (const name of ["geckoWave", "peepoHappy", "LilZ"]) {
    await row.locator(`img[alt="${name}"]`).first().waitFor({ timeout: 8_000 });
  }
  await shot("05b-third-party-emotes");
});

await step("the emote card under the pointer is solid: no blur, no shadow", async () => {
  await page.locator('.chat-row img[alt="LilZ"]').last().hover();
  const card = page.getByTestId("emote-card");
  await card.getByText("LilZ").waitFor({ timeout: 3_000 });
  // At once: a picture that loads late moves the emote, and the card goes.
  const look = await card.evaluate((el) => {
    const { backdropFilter, backgroundColor, borderTopWidth } = getComputedStyle(el);
    return { backdropFilter, backgroundColor, borderTopWidth, shadow: /\bshadow-/.test(el.className) };
  });
  const seeThrough = /\/ 0?\.\d|rgba\(/.test(look.backgroundColor);
  if (look.backdropFilter !== "none" || seeThrough || look.shadow || look.borderTopWidth !== "1px") throw new Error(JSON.stringify(look));
  await shot("05b2-emote-card");
  await page.mouse.move(0, 0);
  await card.waitFor({ state: "detached", timeout: 3_000 });
});

await step("Tab finishes emote names and cycles the matches", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("hi geck");
  await input.press("Tab");
  if ((await input.inputValue()) !== "hi geckoPog ") throw new Error(`after Tab: "${await input.inputValue()}"`);
  const list = page.getByTestId("tab-complete");
  await list.waitFor({ timeout: 2_000 });
  // Pictures must show in the suggestion list (url1x, not a broken 2x-only src).
  const thumbs = list.locator("img");
  if ((await thumbs.count()) < 2) throw new Error("tab-complete list missing emote pictures");
  await thumbs.first().waitFor({ state: "visible", timeout: 3_000 });
  await input.press("Tab");
  if ((await input.inputValue()) !== "hi geckoHype ") throw new Error(`after 2nd Tab: "${await input.inputValue()}"`);
  await input.press("ArrowDown");
  const afterDown = await input.inputValue();
  if (afterDown === "hi geckoHype ") throw new Error("ArrowDown did not move to the next emote");
  await list.waitFor({ timeout: 2_000 });
  await input.press("ArrowUp");
  if ((await input.inputValue()) !== "hi geckoHype ") throw new Error(`after ArrowUp: "${await input.inputValue()}"`);
  await input.press("Shift+Tab");
  if ((await input.inputValue()) !== "hi geckoPog ") throw new Error(`after Shift+Tab: "${await input.inputValue()}"`);
  // Click a suggestion (portaled list must stay interactive).
  await list.getByRole("option", { name: "geckoWave" }).click();
  if ((await input.inputValue()) !== "hi geckoWave ") throw new Error(`after click: "${await input.inputValue()}"`);
  await shot("05c-tab-complete");
  await input.fill("");
});

await step("Enter accepts a tab completion and does not send until the next Enter", async () => {
  await mockPost("/__sent/reset");
  const input = await messageBox(page, "geckotown");
  await input.fill("Kap");
  await input.press("Tab");
  if ((await input.inputValue()) !== "Kappa ") throw new Error(`after Tab: "${await input.inputValue()}"`);
  await input.press("Enter");
  if ((await input.inputValue()) !== "Kappa ") throw new Error(`first Enter changed the box: "${await input.inputValue()}"`);
  await page.getByTestId("tab-complete").waitFor({ state: "hidden", timeout: 2_000 });
  const held = await (await fetch(`${mock}/__sent`)).json();
  if (held.messages?.length) throw new Error(`first Enter sent ${JSON.stringify(held.messages)}`);
  await input.press("Enter");
  await page.waitForTimeout(600);
  const sent = await (await fetch(`${mock}/__sent`)).json();
  const texts = (sent.messages ?? []).map((message) => message.text);
  if (!texts.includes("Kappa")) throw new Error(`second Enter did not send Kappa, saw ${JSON.stringify(texts)}`);
  await input.fill("");

  await mockPost("/__say?channel=geckotown&who=3&text=" + encodeURIComponent("username says hi"));
  await rowsWith("username says hi").first().waitFor({ timeout: 8_000 });
  await mockPost("/__sent/reset");
  await input.fill("@us");
  await input.press("Tab");
  if ((await input.inputValue()) !== "@username ") throw new Error(`mention Tab: "${await input.inputValue()}"`);
  await input.press("Enter");
  if ((await input.inputValue()) !== "@username ") throw new Error(`mention Enter changed the box: "${await input.inputValue()}"`);
  const heldMention = await (await fetch(`${mock}/__sent`)).json();
  if (heldMention.messages?.length) throw new Error(`mention Enter sent ${JSON.stringify(heldMention.messages)}`);
  await input.press("Enter");
  await page.waitForTimeout(600);
  const sentMention = await (await fetch(`${mock}/__sent`)).json();
  const mentionTexts = (sentMention.messages ?? []).map((message) => message.text);
  if (!mentionTexts.includes("@username")) throw new Error(`mention was not sent, saw ${JSON.stringify(mentionTexts)}`);
  await input.fill("");
});

await step("spell check underlines misspellings and skips emotes", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("I recieve teh message");
  await page.getByTestId("spell-miss").nth(1).waitFor({ timeout: 10_000 });
  const flagged = await page.getByTestId("spell-miss").allTextContents();
  if (flagged.join(" ") !== "recieve teh" && flagged.join(",") !== "recieve,teh") {
    if (!flagged.includes("recieve") || !flagged.includes("teh")) {
      throw new Error(`underlines: ${JSON.stringify(flagged)}`);
    }
  }
  await input.fill("Kappa geckoPog @username !uptime https://twitch.tv KEKW");
  await page.waitForTimeout(400);
  if (await page.getByTestId("spell-miss").count()) {
    const left = await page.getByTestId("spell-miss").allTextContents();
    throw new Error(`expected no underlines, saw ${JSON.stringify(left)}`);
  }
  await input.fill("");
});

await step("chat words, stretched words and names aren't underlined", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("noooo chinese geckotown lizardlounge");
  await page.waitForTimeout(500);
  const left = await page.getByTestId("spell-miss").allTextContents();
  if (left.length) throw new Error(`chat words were underlined: ${JSON.stringify(left)}`);
  // A word that chat uses while it's in the box: the underline goes without touching the text.
  await input.fill("skrimblo time");
  await page.getByTestId("spell-miss").first().waitFor({ timeout: 5_000 });
  for (const who of [0, 1, 2]) await mockPost(`/__say?channel=geckotown&who=${who}&text=skrimblo`);
  await page.getByTestId("spell-miss").first().waitFor({ state: "detached", timeout: 5_000 });
  await input.fill("");
});

await step("spelling fixes are only offered, and Backspace undoes a picked one", async () => {
  const input = await messageBox(page, "geckotown");
  const bar = page.getByTestId("spell-bar");
  const expectText = async (want, after) => {
    const got = await input.inputValue();
    if (got !== want) throw new Error(`${after}: "${got}" instead of "${want}"`);
  };
  await input.fill("I recieve teh ");
  await bar.waitFor({ timeout: 10_000 });
  await shot("05g-spell-bar");
  await expectText("I recieve teh ", "nothing picked yet");
  await bar.locator('[data-fix="the"]').click();
  await expectText("I recieve the ", "a click on a fix");
  await input.press("Backspace");
  await expectText("I recieve teh ", "Backspace right after the fix");
  await bar.waitFor({ timeout: 10_000 });
  await input.press("Alt+1");
  await expectText("I recieve the ", "Alt+1");
  await input.press("Backspace");
  await input.press("Backspace");
  await expectText("I recieve teh", "a second Backspace only deletes");
  // Moving the caret ends the undo.
  await bar.waitFor({ timeout: 10_000 });
  await input.press("Alt+1");
  await expectText("I recieve the", "Alt+1 again");
  await input.press("ArrowLeft");
  await input.press("ArrowRight");
  await input.press("Backspace");
  await expectText("I recieve th", "Backspace after moving the caret");
  await input.fill("Kappa geckotown @username !uptime https://twitch.tv ");
  await page.waitForTimeout(600);
  if (await bar.count()) throw new Error("fixes were offered for chat words");
  await input.fill("");
});

await step("Ctrl+G, Ctrl+K, Ctrl+1, drag swap and picker replace", async () => {
  const backToGecko = async () => {
    await page.keyboard.press("Escape").catch(() => {});
    await view(2);
    for (const name of ["lizardlounge", "geckotown"]) await showInGrid(name);
    await openAlone("geckotown");
    await page.getByLabel("Chat messages").waitFor({ timeout: 5_000 });
  };
  try {
  await view(2);
  const orderOf = () =>
    page.locator("[data-grid-channel]").evaluateAll((els) => els.map((el) => el.getAttribute("data-grid-channel")));
  const before = await orderOf();
  if (before.length < 2) throw new Error(`need two grid boxes, saw ${before.join(",")}`);
  await page.keyboard.press("Control+g");
  await page.getByLabel("Chat messages").waitFor({ timeout: 3_000 });
  await page.getByTestId("chat-grid").waitFor({ state: "hidden", timeout: 3_000 });
  await page.keyboard.press("Control+g");
  await page.getByTestId("chat-grid").waitFor({ timeout: 3_000 });
  if ((await orderOf()).join() !== before.join()) throw new Error(`grid order changed: ${await orderOf()}`);

  // The message box lies over a chat's whole line for a moment after you wrote there.
  await page.locator(".zc-line-box-wide").waitFor({ state: "detached", timeout: 3_000 });
  const source = page.getByTestId(`grid-header-${before[0]}`).locator(".zc-picture");
  const target = page.locator(`[data-grid-channel="${before[1]}"]`);
  const a = await source.boundingBox();
  const b = await target.boundingBox();
  if (!a || !b) throw new Error("missing drag boxes");
  await page.mouse.move(a.x + 8, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + Math.min(80, b.height / 2), { steps: 20 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  const swapped = await orderOf();
  if (swapped[0] !== before[1] || swapped[1] !== before[0]) {
    const live = await page.locator("[aria-live='polite']").innerText().catch(() => "");
    throw new Error(`drag did not swap: before ${before.join(",")} after ${swapped.join(",")} live "${live}"`);
  }

  // One shared message box: Ctrl+1 makes the first pane the focused one and puts the caret in the box
  // (or on its "chat in #x" button while Confirm channel before typing is on).
  await page.keyboard.press("Control+1");
  await page.waitForTimeout(200);
  const active = await page.evaluate(() => {
    const el = document.activeElement;
    return el?.getAttribute("data-composer") ?? el?.textContent?.trim() ?? null;
  });
  if (active !== swapped[0] && active !== `chat in #${swapped[0]}`) throw new Error(`Ctrl+1 focused ${active}`);

  await page.keyboard.press("Control+k");
  const quick = page.getByTestId("quick-switch");
  await quick.waitFor({ timeout: 2_000 });
  await quick.fill("liz");
  await quick.press("Enter");
  await page.getByLabel("Chat messages").waitFor({ timeout: 3_000 });
  await page.getByText("#Lizardlounge", { exact: false }).first().waitFor({ timeout: 3_000 });
  await page.keyboard.press("Control+g");
  await page.getByTestId("chat-grid").waitFor({ timeout: 5_000 });

  // Picking a channel in another pane's picker puts it in that pane (what dragging an avatar onto a pane did).
  await clearPaneOf("lizardlounge");
  const host = page.locator("[data-grid-channel]").first();
  const hostName = await host.getAttribute("data-grid-channel");
  const hostIndex = await paneOf(hostName);
  await pick(hostIndex, "lizardlounge");
  const afterPick = await orderOf();
  if ((await paneOf("lizardlounge")) !== hostIndex || afterPick.includes(hostName)) {
    throw new Error(`picker replace missed: ${afterPick.join(",")} (pane ${hostIndex} had #${hostName})`);
  }
  } finally {
    await backToGecko();
  }
});

await step("pane picker: search focused, case-insensitive filter, Following / Added, keys, Esc and Back, −", async () => {
  try {
    await view(4);
    // A channel added by hand that nobody follows goes under Added.
    await pick(await firstEmptyPane(), "newtnook");
    const index = await paneOf("geckotown");
    const pickButton = page.getByTestId(`pane-pick-${index}`);
    // Each pane header has exactly two buttons: "−" and "⋯".
    const buttons = await page.getByTestId("grid-header-geckotown").getByRole("button").evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    if (buttons.join() !== `pane-clear-${index},pane-pick-${index}`) throw new Error(`header buttons: ${buttons.join()}`);

    await pickButton.click();
    const search = page.getByTestId("channel-picker-search");
    await search.waitFor({ timeout: 3_000 });
    if (!(await search.evaluate((el) => el === document.activeElement))) throw new Error("search box not focused");
    const following = page.getByTestId("picker-section-following");
    const added = page.getByTestId("picker-section-added");
    await following.getByTestId("picker-row-chameleoncafe").waitFor({ timeout: 5_000 });
    await added.getByTestId("picker-row-newtnook").waitFor({ timeout: 3_000 });
    if (await added.getByTestId("picker-row-geckotown").count()) throw new Error("followed channel also under Added");
    const rows = () => page.locator("[data-testid^='picker-row-']").evaluateAll((els) => els.map((el) => el.getAttribute("data-testid")));
    await search.fill("CHAMELEON");
    if ((await rows()).join() !== "picker-row-chameleoncafe") throw new Error(`filter CHAMELEON: ${await rows()}`);
    await search.fill("NeWt");
    if ((await rows()).join() !== "picker-row-newtnook") throw new Error(`filter NeWt: ${await rows()}`);
    await search.fill("");
    // Arrows move the highlight (first row starts highlighted).
    const selected = () => page.locator("[data-testid^='picker-row-'][aria-selected='true']").getAttribute("data-testid");
    const top = await selected();
    await search.press("ArrowDown");
    if ((await selected()) === top) throw new Error("ArrowDown didn't move the highlight");
    await search.press("ArrowUp");
    if ((await selected()) !== top) throw new Error("ArrowUp didn't move back");
    await shot("04e-picker");

    // Esc closes and focus goes back to the pane's "⋯".
    await search.press("Escape");
    await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
    await page.waitForFunction((id) => document.activeElement?.getAttribute("data-testid") === id, `pane-pick-${index}`, { timeout: 2_000 });
    // Back closes too.
    await pickButton.click();
    await page.getByTestId("channel-picker-back").click();
    await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });

    // Enter loads the highlighted row into this pane (a follow joins chat for it).
    await pickButton.click();
    await search.fill("chameleon");
    await search.press("Enter");
    await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
    await page.getByTestId("grid-header-chameleoncafe").waitFor({ timeout: 5_000 });
    if ((await paneOf("chameleoncafe")) !== index) throw new Error(`#chameleoncafe landed in pane ${await paneOf("chameleoncafe")}`);

    // "−" empties only that pane; the others keep their place.
    const before = await page.locator("[data-grid-channel]").evaluateAll((els) => els.map((el) => `${el.getAttribute("data-grid-channel")}@${el.getAttribute("data-pane-index")}`));
    await page.getByTestId(`pane-clear-${index}`).click();
    await page.getByTestId(`pane-empty-${index}`).waitFor({ timeout: 3_000 });
    const after = await page.locator("[data-grid-channel]").evaluateAll((els) => els.map((el) => `${el.getAttribute("data-grid-channel")}@${el.getAttribute("data-pane-index")}`));
    if (after.join() !== before.filter((p) => !p.startsWith("chameleoncafe@")).join()) throw new Error(`panes moved: ${before} -> ${after}`);

    // No other way to add a channel: no + tile, and Ctrl+K only jumps.
    if (await page.getByTestId("add-channel-tile").count()) throw new Error("+ tile is back");
    await page.keyboard.press("Control+k");
    await page.getByTestId("quick-switch").fill("zzznotachannel");
    if (await page.getByTestId("quick-switch-add").count()) throw new Error("Ctrl+K still offers to add");
    await page.keyboard.press("Escape");

    // Right-click a picker row: the channel menu (Leave closes the chat for good).
    await openPickerIn(index);
    await page.getByTestId("picker-row-chameleoncafe").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Leave #chameleoncafe" }).click();
    await page.getByTestId("picker-section-following").getByTestId("picker-row-chameleoncafe").waitFor({ timeout: 3_000 });
    await page.getByTestId("picker-row-newtnook").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Leave #newtnook" }).click();
    await page.getByTestId("picker-row-newtnook").waitFor({ state: "detached", timeout: 3_000 });
    await page.keyboard.press("Escape");
    const channels = await page.evaluate(() => JSON.parse(localStorage.getItem("zoochattr.settings") || "{}").channels);
    if (channels.includes("chameleoncafe") || channels.includes("newtnook")) throw new Error(`Leave didn't: ${channels}`);
  } finally {
    await page.keyboard.press("Escape").catch(() => {});
    await view(2);
    for (const name of ["geckotown", "lizardlounge"]) {
      if ((await paneOf(name)) !== null) continue;
      const empty = await firstEmptyPane();
      await pick(empty ?? 1, name);
    }
    await openAlone("geckotown");
  }
});

await step("emote menu inserts emotes and remembers favourites", async () => {
  const input = await messageBox(page, "geckotown");
  await page.getByTestId("emote-picker-button").first().click();
  const picker = page.getByTestId("emote-picker");
  await picker.waitFor({ timeout: 3_000 });
  await picker.getByRole("tab", { name: "Channel" }).click();
  await picker.locator('[data-emote-tile="geckoWave"]').waitFor({ timeout: 5_000 });
  await shot("05d-emote-menu");
  await picker.getByLabel("Search emotes").fill("catJ");
  await picker.locator('[data-emote-tile="catJAM"]').click();
  await page.waitForTimeout(200);
  if ((await input.inputValue()) !== "catJAM ") throw new Error(`picker inserted "${await input.inputValue()}"`);
  await input.fill("");
  await page.getByTestId("emote-picker-button").first().click();
  await picker.waitFor({ timeout: 3_000 });
  await picker.getByLabel("Search emotes").fill("peepo");
  await picker.locator('[data-emote-tile="peepoHappy"]').click({ button: "right" });
  await picker.getByLabel("Search emotes").fill("");
  await picker.getByRole("tab", { name: "Favourites" }).click();
  await picker.locator('[data-emote-tile="peepoHappy"]').waitFor({ timeout: 3_000 });
  if (await picker.locator('[data-emote-tile="catJAM"]').count()) throw new Error("non-favourite shown on the favourites tab");
  await shot("05e-favourites");
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "hidden", timeout: 3_000 });
});

await step("deleted messages stay readable, faded and crossed out", async () => {
  const { id } = await (await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("this one gets removed soon"))).json();
  await rowsWith("this one gets removed soon").last().waitFor({ timeout: 8_000 });
  await mockPost(`/__delete?channel=geckotown&id=${id}`);
  await page.locator(".chat-row.chat-row-deleted", { hasText: "this one gets removed soon" }).waitFor({ timeout: 5_000 });
});

await step("highlight words count as mentions", async () => {
  await openSettings("Chat & mentions");
  const box = page.locator("#pref-highlight");
  await box.fill("giveaway");
  await box.press("Control+Enter");
  await closeSettings();
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("big GIVEAWAY tonight folks"));
  await page.locator('.chat-row[data-mention="true"]', { hasText: "GIVEAWAY tonight" }).waitFor({ timeout: 8_000 });
});

await step("mention sound chimes once per cooldown for any open chat", async () => {
  // The mock's random chatter includes "@geckotester you seeing this?", which would chime mid-count.
  await mockPost("/__quiet");
  await page.waitForTimeout(300);
  await openSettings("Chat & mentions");
  await page.locator('label[for="pref-mention-sound"]').click();
  const cooldown = page.getByLabel("Mention sound cooldown in seconds");
  await cooldown.fill("1");
  await cooldown.press("Enter");
  await page.getByRole("button", { name: "Play mention sound" }).click();
  await closeSettings();
  const chimes = () => page.evaluate(() => window.__zoochattrStats().mentionChimes);
  const afterPreview = await chimes();
  if (afterPreview < 1) throw new Error("Play did not start a chime");
  await mockPost("/__say?channel=lizardlounge&text=" + encodeURIComponent("just chatting"));
  await page.waitForTimeout(400);
  if ((await chimes()) !== afterPreview) throw new Error("an ordinary line chimed");
  // Focused on #geckotown; #lizardlounge is still an open chat (not on screen).
  await mockPost("/__say?channel=lizardlounge&text=" + encodeURIComponent("hey geckotester"));
  await page.waitForFunction((n) => window.__zoochattrStats().mentionChimes > n, afterPreview, { timeout: 8_000 });
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("geckotester again"));
  await page.waitForTimeout(400);
  const held = await chimes();
  if (held !== afterPreview + 1) throw new Error(`cooldown did not hold: ${held} after preview ${afterPreview}`);
  await page.waitForTimeout(1_200);
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("nice take") + "&reply=geckotester");
  await page.locator('.chat-row[data-mention="true"]', { hasText: "nice take" }).waitFor({ timeout: 8_000 });
  await page.waitForFunction((n) => window.__zoochattrStats().mentionChimes > n, held, { timeout: 8_000 });
});

await step("a mention in a chat that isn't on screen shows beside the views; a click opens that chat alone", async () => {
  await openAlone("geckotown");
  const count = page.getByTestId("mentions-elsewhere");
  await openAlone("lizardlounge"); // reads the mentions of the step above
  await openAlone("geckotown");
  if (await count.count()) throw new Error(`a count without a mention: ${await count.getAttribute("aria-label")}`);
  await mockPost("/__say?channel=lizardlounge&text=" + encodeURIComponent("@geckotester over here"));
  await count.waitFor({ timeout: 5_000 });
  const name = await count.getAttribute("aria-label");
  if (name !== "1 mention in #lizardlounge") throw new Error(`the count is called "${name}"`);
  const at = await count.boundingBox();
  const title = await page.getByTestId("single-header").locator(".zc-title").boundingBox();
  if (at.x + at.width > title.x) throw new Error(`the count ends at ${at.x + at.width} px, over the chat's name at ${title.x} px`);
  await shot("05f-mention-elsewhere");
  await count.click();
  await page.locator('[data-single-header="lizardlounge"]').waitFor({ timeout: 3_000 });
  await count.waitFor({ state: "detached", timeout: 3_000 });
  await openAlone("geckotown");
  // By keyboard: Tab goes on to it from the views, also where those are folded up. The focus must not get lost with it.
  const size = page.viewportSize();
  await page.setViewportSize({ ...size, width: 700 });
  await mockPost("/__say?channel=lizardlounge&text=" + encodeURIComponent("@geckotester once more"));
  await count.waitFor({ timeout: 5_000 });
  await page.getByTestId("view-1").focus();
  await page.keyboard.press("Tab");
  if (!(await count.evaluate((el) => el === document.activeElement && getComputedStyle(el).opacity === "1"))) throw new Error("Tab from the views doesn't get to the count");
  await page.keyboard.press("Enter");
  await count.waitFor({ state: "detached", timeout: 3_000 });
  await page.waitForTimeout(150);
  if (await page.evaluate(() => document.activeElement === document.body)) throw new Error("opening the chat by keyboard lost the focus");
  await page.setViewportSize(size);
  await openAlone("geckotown");
});
await mockPost("/__quiet/off"); // resume even if a step above failed

await step("text size, emote size and sources apply straight away", async () => {
  await openSettings("Appearance");
  await page.getByRole("radio", { name: "Huge" }).click();
  await openSettings("Emotes");
  await page.getByRole("radio", { name: "2×" }).click();
  const vars = await page.evaluate(() => {
    const el = document.querySelector(".chat-log");
    return [el?.style.getPropertyValue("--chat-font"), el?.style.getPropertyValue("--emote-scale")];
  });
  if (vars[0] !== "20px" || vars[1] !== "2") throw new Error(`css vars are ${JSON.stringify(vars)}`);
  await openSettings("Appearance");
  const px = page.getByLabel("Text size in pixels");
  await px.fill("16");
  await px.press("Enter");
  const font = await page.evaluate(() => document.querySelector(".chat-log")?.style.getPropertyValue("--chat-font"));
  if (font !== "16px") throw new Error(`custom px gave ${font}`);
  await openSettings("Emotes");
  await shot("06b-settings-emotes");
  await page.locator('label[for="pref-provider-7tv"]').click();
  await closeSettings();
  const row = page.locator(".chat-row", { has: page.locator('img[alt="LilZ"]') }).last();
  await row.locator('img[alt="geckoWave"]').waitFor({ state: "detached", timeout: 5_000 });
  await row.getByText("geckoWave peepoHappy").waitFor({ timeout: 5_000 });
  await row.locator('img[alt="LilZ"]').waitFor({ timeout: 2_000 });
  await openSettings("Emotes");
  await page.locator('label[for="pref-provider-7tv"]').click();
  await page.getByRole("radio", { name: "1×" }).click();
  await openSettings("Appearance");
  await page.getByRole("radio", { name: "Medium" }).click();
  await closeSettings();
  await row.locator('img[alt="geckoWave"]').waitFor({ timeout: 5_000 });
});

await step("settings back up, reset and restore", async () => {
  await openSettings("Appearance");
  const px = page.getByLabel("Text size in pixels");
  const pxIs = (value) =>
    page.waitForFunction((v) => {
      const el = document.querySelector('[aria-label="Text size in pixels"]');
      return el instanceof HTMLInputElement && el.value === v;
    }, value, { timeout: 3_000 });
  await px.fill("17");
  await px.press("Enter");
  await px.blur();
  await openSettings("About & data");
  const downloading = page.waitForEvent("download", { timeout: 5_000 });
  await page.getByRole("button", { name: "Back up" }).click();
  const file = await (await downloading).path();
  const backup = JSON.parse(fs.readFileSync(file, "utf8"));
  if (backup.zoochattr !== 1 || backup.settings.textSize !== 17) throw new Error("backup file looks wrong");
  const reset = page.getByTestId("settings-reset");
  await reset.scrollIntoViewIfNeeded();
  await reset.click();
  await page.getByRole("button", { name: "Really reset?", exact: true }).waitFor({ timeout: 3_000 });
  await reset.click();
  await page.getByText("Settings reset").waitFor({ timeout: 3_000 });
  await openSettings("Appearance");
  await pxIs("13.5");
  await openSettings("About & data");
  await page.locator('input[type="file"]').setInputFiles(file);
  await page.getByText("Settings restored").waitFor({ timeout: 3_000 });
  await openSettings("Appearance");
  await pxIs("17");
  await px.fill("13.5");
  await px.press("Enter");
  await px.blur();
  await closeSettings();
});

await step("per-channel overrides turn a source off in one channel only", async () => {
  const panel = await openSettings("Per channel");
  await page.getByLabel("Channel for feature overrides").fill("geckotown");
  await panel.getByRole("button", { name: "Add", exact: true }).click();
  await page.getByTestId("channel-override-geckotown").waitFor({ timeout: 3_000 });
  await page.locator('label[for="override-geckotown-7tv"]').click();
  await closeSettings();
  const row = page.locator(".chat-row", { has: page.locator('img[alt="LilZ"]') }).last();
  await row.locator('img[alt="geckoWave"]').waitFor({ state: "detached", timeout: 5_000 });
  await row.getByText("geckoWave").waitFor({ timeout: 5_000 });
  await row.locator('img[alt="LilZ"]').waitFor({ timeout: 2_000 });
  await openSettings("Per channel");
  await page.locator('label[for="override-geckotown-7tv"]').click();
  await page.getByTestId("channel-override-geckotown").getByRole("button", { name: "Remove" }).click();
  await closeSettings();
  await row.locator('img[alt="geckoWave"]').waitFor({ timeout: 5_000 });
});

await step("Problems lists a failed emote download", async () => {
  await mockPost("/__fail-emotes?provider=7tv");
  // Reload emotes is on the channel's right-click menu (its name or its picker row).
  const name = page.getByTestId("single-header").locator(".zc-title");
  await name.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reload emotes" }).click();
  await page.waitForTimeout(1_000);
  // Emote status from the same menu opens the table beside the name.
  await name.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Emote status…" }).click();
  await page.getByTestId("emote-status").getByText("Emotes in #geckotown").waitFor({ timeout: 3_000 });
  await page.keyboard.press("Escape");
  await page.getByTestId("emote-status").waitFor({ state: "detached", timeout: 3_000 });
  await openSettings("Emotes");
  const list = page.getByTestId("problems-list");
  await list.waitFor({ timeout: 5_000 });
  await list.getByText(/7TV/).first().waitFor({ timeout: 3_000 });
  await shot("06c-problems");
  await page.getByRole("button", { name: "Clear the list" }).click();
  await page.getByText("No problems so far.").waitFor({ timeout: 3_000 });
  await closeSettings();
  await mockPost("/__unfail-emotes");
  await name.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Reload emotes" }).click();
});

/** Turns the wheel until the log pauses (one turn can be lost while older rows get their real height). */
const scrollUp = async (log) => {
  // Plain "Back to live chat" on Crested; the gecko-flavoured "Stick to live chat" on other themes.
  const pill = page.getByRole("button", { name: /(Stick|Back) to live chat/ });
  const box = await log.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let i = 0; i < 10 && !(await pill.isVisible()); i++) {
    await page.mouse.wheel(0, -600);
    await page.waitForTimeout(200);
  }
  await pill.waitFor({ timeout: 1_000 });
  return pill;
};

await step("scrolling up pauses the feed; the toe-pad button sticks back to live", async () => {
  const log = page.getByLabel("Chat messages");
  await mockPost("/__burst?channel=geckotown&n=60");
  await page.waitForFunction(() => {
    const el = document.querySelector('[aria-label="Chat messages"]');
    return el && el.scrollHeight > el.clientHeight + 200;
  }, null, { timeout: 15_000 });
  const pill = await scrollUp(log);
  await page.waitForTimeout(3_000);
  await shot("05a-paused");
  await pill.click();
  await pill.waitFor({ state: "detached", timeout: 3_000 });
});

await step("sending a message while scrolled up goes back to live; somebody else's line doesn't", async () => {
  const input = await messageBox(page, "geckotown");
  const pill = await scrollUp(page.getByLabel("Chat messages"));
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("said while you read back"));
  await page.getByRole("button", { name: /\d+ new · / }).waitFor({ timeout: 5_000 });
  await input.fill("my own line, from further up");
  await input.press("Enter");
  await pill.waitFor({ state: "detached", timeout: 3_000 });
  await rowsWith("my own line, from further up").first().waitFor({ timeout: 3_000 });
});

await step("a failed message you can't see is said in a toast, until its red line is in view", async () => {
  const input = await messageBox(page, "geckotown");
  await input.fill("please fail-later");
  await input.press("Enter");
  const pill = await scrollUp(page.getByLabel("Chat messages"));
  const toast = page.locator("[data-sonner-toast]", { hasText: "Your message to #geckotown wasn't sent" });
  await toast.getByText(/sending messages too quickly/).waitFor({ timeout: 6_000 });
  await shot("05a2-not-sent-toast");
  await pill.click();
  await rowsWith("please fail-later").getByText(/^Not sent: /).waitFor({ timeout: 3_000 });
  await toast.waitFor({ state: "detached", timeout: 3_000 });
});

await step("small windows: every chat is in view, with its name under it, and nothing scrolls", async () => {
  const size = page.viewportSize();
  // The two in the middle: 820 x 620 and half a screen at a Windows text size of 149 %. The first is the smallest window at that size.
  for (const [width, height] of [[242, 282], [360, 640], [550, 416], [640, 687], [1000, 420]]) {
    await page.setViewportSize({ width, height });
    for (const n of [1, 2, 3, 4, 6, 9]) {
      await view(n);
      await page.mouse.move(width / 2, height / 3);
      await page.waitForTimeout(60);
      const wrong = await page.evaluate((n) => {
        const panes = [...document.querySelectorAll("[data-pane-index]")];
        if (panes.length !== n) return `${panes.length} panes`;
        const { innerWidth: w, innerHeight: h } = window;
        let area = 0;
        for (const pane of panes) {
          const box = pane.getBoundingClientRect();
          if (box.left < -1 || box.top < -1 || box.right > w + 1 || box.bottom > h + 1) return `pane ${pane.dataset.paneIndex} sticks out`;
          const line = pane.querySelector(".zc-line").getBoundingClientRect();
          if (Math.abs(line.bottom - box.bottom) > 1) return `the name of pane ${pane.dataset.paneIndex} isn't under it`;
          area += box.width * box.height;
        }
        if (Math.abs(area / (w * h) - 1) > 0.02) return `the chats fill ${Math.round((area / (w * h)) * 100)} % of the window`;
        const canvas = document.querySelector("[data-testid='grid-canvas']");
        if (canvas && canvas.scrollHeight > canvas.clientHeight + 1) return "the chats scroll";
        if (document.documentElement.scrollWidth > w) return "the page scrolls sideways";
        const gear = document.querySelector("[data-testid='settings-gear']").getBoundingClientRect();
        return Math.abs(gear.right - w) > 1 || Math.abs(gear.bottom - h) > 2 ? "the gear isn't in the corner" : "";
      }, n);
      if (wrong) throw new Error(`${n} chats in ${width}x${height}: ${wrong}`);
    }
  }
  await page.setViewportSize({ width: 550, height: 416 });
  await view(3);
  await shot("05k-small-window");
  // The third chat takes the whole second row.
  const last = await page.locator('[data-pane-index="2"]').boundingBox();
  if (last.x > 1 || last.width < 549) throw new Error(`the last chat is ${last.width}px wide at x=${last.x}`);
  await page.setViewportSize(size);
  await view(1);
});

await step("small windows: the message box covers the whole line while you write, and changes its width once, also with animations off", async () => {
  const size = page.viewportSize();
  for (const motion of ["no-preference", "reduce"]) {
    await page.emulateMedia({ reducedMotion: motion });
    for (const [width, n] of [[550, 2], [550, 1], [242, 2], [800, 2]]) {
      const where = `${n} chat${n > 1 ? "s" : ""}, ${width}px, animations ${motion === "reduce" ? "off" : "on"}`;
      await page.setViewportSize({ width, height: 416 });
      await view(n);
      if (n > 1) await goTo("geckotown");
      else await openAlone("geckotown");
      await messageBox(page, "geckotown");
      const input = page.getByLabel("Message #geckotown");
      await input.waitFor({ timeout: 3_000 });
      await page.waitForTimeout(100);
      await page.evaluate(() => document.activeElement?.blur());
      await page.locator(".zc-line-box:not([data-writing])").waitFor({ timeout: 3_000 });
      await page.mouse.move(width / 2, 100);
      // Its place at every frame, from just before the click on.
      await page.evaluate(() => {
        const box = document.querySelector(".zc-line-box");
        const seen = (window.__places = []);
        const look = () => {
          if (window.__places !== seen) return;
          const { left, right } = box.getBoundingClientRect();
          const at = `${Math.round(left)}..${Math.round(right)}`;
          if (seen.at(-1) !== at) seen.push(at);
          requestAnimationFrame(look);
        };
        look();
      });
      const at = await input.boundingBox();
      await page.mouse.click(at.x + Math.min(30, at.width / 2), at.y + at.height / 2);
      await page.waitForTimeout(500);
      await page.keyboard.type("hello there");
      await page.waitForTimeout(300);
      const places = await page.evaluate(() => {
        const seen = window.__places;
        window.__places = null;
        return seen;
      });
      if (places.length !== 2) throw new Error(`${where}: the box was at ${places.join(", ")}`);
      if (width < 720 && places[1] !== `0..${width}`) throw new Error(`${where}: the open box is at ${places[1]}`);
      if ((await input.inputValue()) !== "hello there") throw new Error(`${where}: the box says "${await input.inputValue()}"`);
      if (n === 2 && width === 550) await shot(`05l-small-window-writing-${motion}`);
      await input.fill("");
      await input.blur();
      await page.locator(".zc-line-box-wide").waitFor({ state: "detached", timeout: 2_000 });
    }
  }
  await page.emulateMedia({ reducedMotion: null });
  await page.setViewportSize(size);
  await view(1);
});

await step("the shared message box sends to the focused grid pane", async () => {
  await view(2);
  const box = page.getByRole("region", { name: "#lizardlounge chat" });
  // Clicking a pane makes it the focused one; the box then asks to confirm the new channel.
  await page.getByTestId("grid-header-lizardlounge").click();
  const unlock = page.getByTestId("channel-switch-unlock");
  await unlock.waitFor({ timeout: 5_000 });
  if (words(await unlock.innerText()) !== "chat in #lizardlounge") {
    throw new Error(`grid unlock text: "${await unlock.innerText()}"`);
  }
  await shot("05b-grid-channel-ack");
  await unlock.click();
  const input = page.getByLabel("Message #lizardlounge");
  await input.fill("hello from the lizardlounge box");
  await input.press("Enter");
  await box.locator(".chat-row", { hasText: "hello from the lizardlounge box" }).first().waitFor({ timeout: 8_000 });
  const elsewhere = await page
    .getByRole("region", { name: "#geckotown chat" })
    .locator(".chat-row", { hasText: "hello from the lizardlounge box" })
    .count();
  if (elsewhere) throw new Error("message showed up in the wrong box");
  // Switching to the other pane locks the box again until confirmed.
  await page.getByTestId("grid-header-geckotown").click();
  await page.getByTestId("channel-switch-ack").waitFor({ timeout: 3_000 });
  await shot("05b-grid-send");
});

await step("grid Tab-complete list stays visible (not clipped by the box)", async () => {
  await page.getByTestId("channel-switch-unlock").click();
  const input = page.getByLabel("Message #geckotown");
  await input.fill("geck");
  await input.press("Tab");
  const list = page.getByTestId("tab-complete");
  await list.waitFor({ state: "visible", timeout: 3_000 });
  const box2 = await list.boundingBox();
  if (!box2 || box2.height < 20) throw new Error("tab-complete clipped or zero-height in grid");
  await list.locator("img").first().waitFor({ state: "visible", timeout: 3_000 });
  await shot("05b2-grid-tab-complete");
  await input.fill("");
  await view(1);
});

await step("narrow chats: the view switch shows only its current number until you point at it", async () => {
  await view(3);
  const left = page.getByTestId("bottom-bar-left");
  const three = left.getByTestId("view-3");
  const six = left.getByTestId("view-6");
  await page.mouse.move(640, 300);
  await six.waitFor({ state: "hidden", timeout: 2_000 });
  const folded = await left.boundingBox();
  // Pressed right where the "3" was: the numbers that open under the pointer must not take that click.
  await page.mouse.click(folded.x + 18, folded.y + folded.height / 2);
  await six.waitFor({ timeout: 2_000 });
  if ((await three.getAttribute("aria-checked")) !== "true") throw new Error("a click on the current number changed the view");
  await shot("05h-views-open");
  await page.mouse.move(640, 300);
  await six.waitFor({ state: "hidden", timeout: 2_000 });
  // The same by keyboard.
  await three.focus();
  await six.waitFor({ timeout: 2_000 });
  await three.blur();
  await six.waitFor({ state: "hidden", timeout: 2_000 });
  // A double-click on a number is one click: in the view it opens, another number can be under the pointer.
  for (const n of [1, 3, 2, 3]) {
    await left.getByRole("radiogroup").hover();
    await left.getByTestId(`view-${n}`).dblclick();
    await page.mouse.move(640, 300);
    if ((await left.getByTestId(`view-${n}`).getAttribute("aria-checked")) !== "true") throw new Error(`a double-click on ${n} opened another view`);
  }
});

await step("narrow chats: while you write, the message box also takes the line of the chat beside it", async () => {
  const pane = page.locator('[data-grid-channel="lizardlounge"]');
  const heights = () => page.locator("[data-testid^='grid-log-']").evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)).join());
  await page.getByTestId("grid-header-lizardlounge").getByRole("heading").click();
  const chats = await heights();
  const input = await messageBox(page, "lizardlounge");
  await input.focus();
  const wide = page.locator(".zc-line-box-wide");
  await wide.waitFor({ timeout: 2_000 });
  const line = await pane.boundingBox();
  const box = await wide.boundingBox();
  if (box.width < line.width * 1.5) throw new Error(`the box is ${box.width}px wide over a ${line.width}px chat`);
  if ((await heights()) !== chats) throw new Error(`the chats moved: ${chats} -> ${await heights()}`);
  await input.fill("half a thought");
  await shot("05i-wide-message-box");
  // When you leave it, both lines come back and your text waits in its own chat.
  await input.blur();
  await wide.waitFor({ state: "detached", timeout: 2_000 });
  const rest = await page.locator(".zc-line-box").boundingBox();
  if (rest.x < line.x || rest.x + rest.width > line.x + line.width) throw new Error("the box still lies over the chat beside it");
  if ((await input.inputValue()) !== "half a thought") throw new Error(`the text became "${await input.inputValue()}"`);
  await input.fill("");
});

await step("narrow chats: a reply is a line of its own over its chat, and leaves your text its room", async () => {
  const pane = page.locator('[data-grid-channel="lizardlounge"]');
  const input = await messageBox(page, "lizardlounge");
  await input.focus();
  await page.locator(".zc-line-box-wide").waitFor({ timeout: 2_000 });
  const room = (await input.boundingBox()).width;
  await mockPost("/__say?channel=lizardlounge&who=3&text=" + encodeURIComponent("who wants to answer this"));
  const row = pane.locator(".chat-row", { hasText: "who wants to answer this" }).last();
  await row.waitFor({ timeout: 5_000 });
  await row.hover();
  await row.getByTitle("Reply", { exact: true }).click();
  const reply = page.getByTestId("reply-banner");
  await reply.waitFor({ timeout: 2_000 });
  await page.keyboard.type("me");
  if (Math.abs((await input.boundingBox()).width - room) > 1) throw new Error(`room for the text: ${room}px, with a reply ${(await input.boundingBox()).width}px`);
  await shot("05j-reply-line");
  const look = async () => {
    const [chat, line, message] = [await pane.boundingBox(), await reply.boundingBox(), await row.boundingBox()];
    if (line.x < chat.x - 1 || line.x + line.width > chat.x + chat.width + 1) throw new Error("the reply lies over the chat beside it");
    if (line.width < chat.width - 3) throw new Error(`the reply is ${line.width}px wide in a ${chat.width}px chat`);
    if (message.y + message.height > line.y + 1) throw new Error("the reply covers the newest message");
    return Math.round((await page.getByTestId("grid-log-lizardlounge").boundingBox()).height);
  };
  const open = await look();
  await input.blur();
  await page.locator(".zc-line-box-wide").waitFor({ state: "detached", timeout: 2_000 });
  if ((await look()) !== open) throw new Error("the chat moves when the box closes");
  await page.getByLabel("Cancel reply").click();
  await reply.waitFor({ state: "detached", timeout: 2_000 });
  await input.fill("");
});

await step("a long text: the caret stays in view when the box gets another place", async () => {
  await view(3);
  const input = await messageBox(page, "lizardlounge");
  await input.fill("a long story about a gecko that sits on a warm rock and looks at the penguins ".repeat(4).trim());
  await input.press("End");
  // The end of the text is where the caret is.
  const hidden = () => input.evaluate((el) => Math.round(el.scrollWidth - el.clientWidth - el.scrollLeft));
  for (const keys of ["Control+g", "Control+g", "Alt+Shift+ArrowRight", "Alt+Shift+ArrowLeft"]) {
    await page.keyboard.press(keys);
    await page.waitForTimeout(300);
    if (!(await input.evaluate((el) => el === document.activeElement))) throw new Error(`${keys}: the caret isn't in the box`);
    if ((await hidden()) > 40) throw new Error(`${keys}: the caret is ${await hidden()}px outside the box`);
  }
  await input.fill("");
  await input.blur();
});

await step("the chat you write in can be dragged by its name, and keeps your text and the caret", async () => {
  // Off the view switch: open, it lies over the name.
  await page.mouse.move(640, 300);
  const input = await messageBox(page, "lizardlounge");
  await input.focus();
  await input.fill("half a thought");
  const name = page.locator(".zc-line-box-wide [data-drag]");
  await name.waitFor({ timeout: 2_000 });
  const from = await paneOf("lizardlounge");
  const to = from === 0 ? 1 : 0;
  const [start, end] = [await name.boundingBox(), await page.locator(`[data-pane-index="${to}"]`).boundingBox()];
  await page.mouse.move(start.x + 20, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + 120, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  if ((await paneOf("lizardlounge")) !== to) throw new Error("the chats didn't swap");
  if ((await input.inputValue()) !== "half a thought") throw new Error(`the text became "${await input.inputValue()}"`);
  if (!(await input.evaluate((el) => el === document.activeElement))) throw new Error("the caret left the box");
  await input.fill("");
  await input.blur();
});

await step("Ctrl+number with Settings open: Settings goes away when it covers that chat's message box", async () => {
  await view(4);
  await openSettings();
  // The top right chat: Settings lies over the right side.
  await page.keyboard.press("Control+2");
  await page.getByTestId("settings-panel").waitFor({ state: "detached", timeout: 2_000 });
  if (!(await page.evaluate(() => document.activeElement.closest(".zc-line-box") !== null))) throw new Error("the message box doesn't have the keyboard");
  await page.evaluate(() => document.activeElement.blur());
  await view(3);
  await page.mouse.move(640, 300);
});

await step("right after writing in one chat, the first press on another chat's − works; its picker ends above the views", async () => {
  await goTo("lizardlounge");
  await (await messageBox(page, "lizardlounge")).focus();
  await page.waitForTimeout(400);
  const index = (await paneOf("lizardlounge")) === 0 ? 1 : 0;
  const name = await page.locator(`[data-pane-index="${index}"]`).getAttribute("data-grid-channel");
  await page.evaluate(() => document.activeElement.blur());
  // As long as a hand presses.
  await page.getByTestId(`pane-clear-${index}`).click({ delay: 90 });
  await page.getByTestId(`pane-empty-${index}`).waitFor({ timeout: 2_000 });
  await openPickerIn(index);
  const picker = await page.getByTestId("channel-picker").boundingBox();
  const views = await page.getByTestId("bottom-bar-left").boundingBox();
  if (picker.y + picker.height > views.y + 1) throw new Error(`the picker ends at ${picker.y + picker.height}, the views start at ${views.y}`);
  await page.getByTestId(`picker-row-${name}`).click();
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
});

await step("the Tab key gets to every chat's message box, and each chat's name shows once", async () => {
  // The box only comes into a chat's line with the keyboard, so it waits there after that chat's own buttons.
  for (const login of ["geckotown", "lizardlounge"]) {
    await page.locator(`[data-grid-channel="${login}"] [data-testid^="pane-clear-"]`).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      return el?.closest(".zc-line-box") ? el.closest("[data-grid-channel]").getAttribute("data-grid-channel") : `"${el?.getAttribute("aria-label") ?? el?.tagName}"`;
    });
    if (at !== login) throw new Error(`Tab in #${login}'s line got to ${at}`);
  }
  // Beside the box where there is room for it, else in the box.
  const size = page.viewportSize();
  for (const [n, width] of [[3, 1200], [2, 1000], [2, 1900], [1, 800], [1, 1200]]) {
    await page.setViewportSize({ ...size, width });
    await view(n);
    // Off the view switch: open, it lies over the first chat's box.
    await page.mouse.move(640, 300);
    await canChat();
    const unlock = page.getByTestId("channel-switch-unlock");
    if (await unlock.count()) {
      await unlock.click();
      // The caret comes a moment later. Taken away too early, it would open the box again.
      await page.waitForFunction(() => document.activeElement?.matches("[data-composer]"), null, { timeout: 3_000 });
    }
    await page.evaluate(() => document.activeElement?.blur());
    await page.locator(".zc-line-box:not([data-writing])").waitFor({ timeout: 5_000 });
    const seen = await page.evaluate(() => {
      const box = document.querySelector("[data-composer]");
      const beside = box.closest(".zc-line").querySelector(".zc-name").getClientRects().length > 0;
      return { beside, inside: box.placeholder.toLowerCase() === `#${box.dataset.composer}`, says: box.placeholder };
    });
    if (seen.beside === seen.inside) throw new Error(`${n} chats, ${width}px: the name shows ${seen.beside ? "twice" : "nowhere"}, the box says "${seen.says}"`);
  }
  await page.setViewportSize(size);
  await view(3);
});

await step("a name clicked in another chat goes into that chat's message box, with the caret", async () => {
  const input = page.getByLabel("Message #geckotown");
  let name = "";
  for (let tries = 1; ; tries++) {
    await goTo("lizardlounge");
    const said = `that is my name ${tries}`;
    await mockPost("/__say?channel=geckotown&who=3&text=" + encodeURIComponent(said));
    const row = page.locator('[data-grid-channel="geckotown"] .chat-row', { hasText: said }).last();
    await row.waitFor({ timeout: 5_000 });
    const who = row.getByTitle(/^Mention @/);
    name = (await who.getAttribute("title")).replace("Mention ", "");
    // As long as a hand presses: a chat that moves under the pointer in that time loses the click.
    await who.click({ delay: 90 });
    const there = await input.waitFor({ timeout: 2_000 }).then(() => true, () => false);
    if (there) break;
    // Somebody can say something in just that moment, but not three times.
    if (tries === 3) throw new Error("three clicks on a name didn't open that chat's message box");
  }
  await page.waitForTimeout(200);
  if ((await input.inputValue()) !== `${name} `) throw new Error(`the box says "${await input.inputValue()}", not "${name} "`);
  if (!(await input.evaluate((el) => el === document.activeElement))) throw new Error("the caret isn't in the box");
  await input.fill("");
  await view(1);
});

await step("history server fills in chat said while ZooChattr was closed, once each", async () => {
  await openSettings();
  await page.getByTestId("settings-search").fill("History server");
  await page.getByLabel("History server address").fill(mock);
  await page.getByLabel("History server read token").fill("mock-read-token");
  await page.getByTestId("history-server-save").click();
  await page.getByTestId("history-server-status").filter({ hasText: "Connected" }).waitFor({ timeout: 5_000 });
  await shot("06d-history-server");
  await closeSettings();

  // Heard live and saved here, and by the history server too: it must not come back twice.
  await mockPost("/__say?channel=geckotown&text=" + encodeURIComponent("said before the restart"));
  await rowsWith("said before the restart").first().waitFor({ timeout: 8_000 });
  await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
  await page.waitForFunction(
    () => (localStorage.getItem("zoochattr.chat.geckotown") ?? "").includes("said before the restart"),
    null,
    { timeout: 5_000 },
  );
  // Only the history server has these.
  await mockPost("/__history?channel=geckotown&n=3&text=" + encodeURIComponent("missed while closed"));
  await page.reload();
  await page.getByTestId("bottom-bar-left").waitFor({ timeout: 10_000 });
  await openAlone("geckotown");
  await rowsWith("missed while closed 3").first().waitFor({ timeout: 15_000 });
  await page.getByText("Filled in 3 messages from your history server.").waitFor({ timeout: 3_000 });
  for (const text of ["missed while closed 1", "missed while closed 2", "missed while closed 3", "said before the restart"]) {
    const copies = await rowsWith(text).count();
    if (copies !== 1) throw new Error(`expected 1 row with "${text}", saw ${copies}`);
  }
  await shot("06e-history-filled");
});

await step("channels, view and login survive a reload", async () => {
  await page.reload();
  await page.getByTestId("single-header").waitFor({ timeout: 10_000 });
  if ((await page.getByTestId("single-header").getAttribute("data-single-header")) !== "geckotown") throw new Error("view 1 lost its channel");
  await openPickerIn("single");
  await page.getByTestId("picker-row-lizardlounge").waitFor({ timeout: 10_000 });
  await page.keyboard.press("Escape");
  await canChat();
});

await step("reconnects after the connection drops", async () => {
  await rowsWith(/Leopard_Lou|TokayTom|CrestedCarl/).first().waitFor({ timeout: 15_000 });
  await mockPost("/__drop");
  await page.getByText("Lost the connection to Twitch chat").first().waitFor({ timeout: 8_000 });
  await shot("06-dropped");
  await page.getByText("Reconnected.").first().waitFor({ timeout: 20_000 });
});

await step("refreshes an expired token and keeps chatting", async () => {
  await mockPost("/__expire");
  await mockPost("/__drop");
  await page.getByText("Reconnected.").nth(1).waitFor({ timeout: 25_000 });
  await canChat();
  // Reload cleared the in-memory send ack — confirm the target again before typing.
  const unlock = page.getByTestId("channel-switch-unlock");
  if (await unlock.count()) await unlock.click();
  const input = page.getByLabel("Message #geckotown");
  await input.fill("still here after refresh");
  await input.press("Enter");
  await rowsWith("still here after refresh").first().waitFor({ timeout: 8_000 });
});

await step("animal themes", async () => {
  await openSettings("Appearance");
  for (const [name, id] of [
    ["Penguin", "penguin"],
    ["Sea turtle", "turtle"],
    ["Elephant", "elephant"],
  ]) {
    await page.getByRole("button", { name: new RegExp(name) }).click();
    const skin = await page.evaluate(() => document.documentElement.dataset.skin);
    if (skin !== id) throw new Error(`theme is ${skin}, expected ${id}`);
    await shot(`07-theme-${id}`);
  }
  await page.getByRole("button", { name: /Crested gecko/ }).click();
  await closeSettings();
});

await step("appearance themes", async () => {
  await openSettings("Appearance");
  const search = page.getByTestId("settings-search");
  await search.fill("Light");
  await page.getByRole("button", { name: /^Light/ }).click();
  let skin = await page.evaluate(() => document.documentElement.dataset.skin);
  if (skin !== "light") throw new Error(`theme is ${skin}, expected light`);
  await shot("07-theme-light");

  await search.fill("Deuteranopia");
  await page.getByRole("button", { name: /^Deuteranopia/ }).click();
  skin = await page.evaluate(() => document.documentElement.dataset.skin);
  if (skin !== "deuteranopia") throw new Error(`theme is ${skin}, expected deuteranopia`);

  await search.fill("Eye comfort");
  await page.getByRole("button", { name: /^Eye comfort/ }).click();
  skin = await page.evaluate(() => document.documentElement.dataset.skin);
  if (skin !== "eyecomfort") throw new Error(`theme is ${skin}, expected eyecomfort`);
  await shot("07-theme-eyecomfort");

  await search.fill("");
  await page.getByRole("button", { name: /Crested gecko/ }).click();
  await closeSettings();
});

await step("read only hides the message box (Ctrl+Shift+R and Settings)", async () => {
  const boxShown = () => page.locator("[data-composer]").or(page.getByTestId("channel-switch-unlock")).first();
  await boxShown().waitFor({ timeout: 5_000 });
  await page.keyboard.press("Control+Shift+R");
  await page.getByTestId("composer").waitFor({ state: "detached", timeout: 3_000 });
  if (await page.getByTestId("channel-switch-ack").count()) {
    throw new Error("channel confirm still visible in read only");
  }
  if (await page.locator("[data-composer]").count()) {
    throw new Error("composer still visible in read only");
  }
  await openSettings();
  await page.getByTestId("settings-search").fill("Read only");
  await page.locator("#pref-read-only").waitFor({ timeout: 3_000 });
  const readOnlySwitch = page.getByRole("switch", { name: /^Read only/ });
  if ((await readOnlySwitch.getAttribute("aria-checked")) !== "true") {
    throw new Error("Settings row doesn't show read only as on");
  }
  await page.locator('label[for="pref-read-only"]').click();
  await page.getByTestId("settings-search").fill("");
  await closeSettings();
  await boxShown().waitFor({ timeout: 5_000 });
  await shot("07-read-only-off");

  // Going to another chat and back while the box is hidden: the chat has to be confirmed again.
  await view(2);
  for (const name of ["geckotown", "lizardlounge"]) await showInGrid(name);
  await goTo("geckotown");
  await messageBox(page, "geckotown");
  await page.locator('[data-composer="geckotown"]').waitFor({ timeout: 2_000 });
  await page.keyboard.press("Control+Shift+R");
  await page.locator("[data-composer]").waitFor({ state: "detached", timeout: 3_000 });
  await goTo("lizardlounge");
  await page.keyboard.press("Control+Shift+R");
  await page.getByRole("button", { name: /chat in #lizardlounge/i }).waitFor({ timeout: 3_000 });
  await goTo("geckotown");
  await page.getByRole("button", { name: /chat in #geckotown/i }).waitFor({ timeout: 3_000 });
  await openAlone("geckotown");
});

await step("log out falls back to anonymous reading", async () => {
  await openSettings("Account & history");
  await page.getByRole("button", { name: "Log out" }).click();
  await page.getByText("Not logged in").waitFor({ timeout: 5_000 });
  await closeSettings();
  await page.getByTestId("login-prompt").waitFor({ timeout: 5_000 });
  await openPickerIn("single");
  // Logged out: no follows, no dots, a note to log in; Added still lists the channels.
  await page.getByTestId("picker-follows-note").getByText("Log in to see the channels you follow.").waitFor({ timeout: 5_000 });
  if (await page.locator("[data-live-dot]").count()) throw new Error("live dots shown while logged out");
  await page.getByTestId("picker-section-added").getByTestId("picker-row-lizardlounge").waitFor({ timeout: 3_000 });
  await page.keyboard.press("Escape");
});

await step("an older login without the follows permission asks to log in again", async () => {
  await mockPost("/__old-scopes");
  try {
    await page.getByTestId("login-prompt").click();
    await page.getByRole("button", { name: "Get a login code" }).click();
    await canChat();
    await openPickerIn("single");
    // The picker's Following section asks to sign in again; Added keeps working.
    const chip = page.getByTestId("follows-login");
    await chip.waitFor({ timeout: 15_000 });
    await page.getByText("Sign in again to see follows.").waitFor({ timeout: 2_000 });
    if (await page.getByTestId("picker-row-chameleoncafe").count()) throw new Error("follows shown without the permission");
    await page.getByTestId("picker-section-added").getByTestId("picker-row-geckotown").waitFor({ timeout: 3_000 });
    await shot("07b-follows-relogin");
    await mockPost("/__new-scopes");
    await chip.click();
    await page.getByRole("button", { name: "Get a login code" }).click();
    await chip.waitFor({ state: "detached", timeout: 15_000 });
    await page.getByTestId("picker-section-following").getByTestId("picker-row-chameleoncafe").waitFor({ timeout: 10_000 });
    await page.keyboard.press("Escape");
  } finally {
    await mockPost("/__new-scopes");
  }
});

await step("small window: one line under the chat, and the window's title bar comes at the top edge", async () => {
  await page.setViewportSize({ width: 420, height: 760 });
  await openAlone("lizardlounge");
  const line = await page.getByTestId("single-header").boundingBox();
  if (Math.abs(line.y + line.height - 760) > 1 || line.height > 33) throw new Error(`the line is at ${JSON.stringify(line)}`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (overflow > 0) throw new Error(`page scrolls sideways by ${overflow}px`);
  // All six views, and none of them under the gear.
  await page.getByTestId("bottom-bar-left").getByRole("radiogroup").hover();
  const last = await page.getByTestId("view-9").boundingBox();
  const gear = await page.getByTestId("settings-gear").boundingBox();
  if (last.x + last.width > gear.x || gear.x + gear.width > 420) throw new Error("the views and the gear don't fit");
  await page.mouse.move(210, 300);
  await watchWindow();
  await page.mouse.move(200, 4);
  await page.waitForTimeout(300);
  await page.mouse.down();
  await page.mouse.move(230, 8, { steps: 4 });
  await page.mouse.up();
  const told = await windowTold();
  if (told !== "startDragging") throw new Error(`a drag at the top edge told the window "${told}"`);
  await page.mouse.move(210, 300);
  await shot("08-small-window");
});

await step("small window with nine chats: names swap them, and a chat's picker opens over all of them", async () => {
  await page.setViewportSize({ width: 550, height: 416 });
  await view(9);
  for (const [i, name] of ["geckotown", "lizardlounge"].entries()) if ((await paneOf(name)) !== i) await pick(i, name);
  await shot("08b-small-window-grid");
  const from = await page.getByTestId("grid-header-geckotown").locator(".zc-picture").boundingBox();
  const to = await page.locator('[data-grid-channel="lizardlounge"]').boundingBox();
  await page.mouse.move(from.x + 6, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + 30, { steps: 12 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  if ((await paneOf("geckotown")) !== 1 || (await paneOf("lizardlounge")) !== 0) throw new Error("the chats didn't swap");
  await openPickerIn(1);
  const picker = await page.getByTestId("channel-picker").boundingBox();
  if (picker.width < 549 || picker.height < 380) throw new Error(`the picker is ${picker.width}x${picker.height}`);
  await shot("08c-small-window-picker");
  await page.keyboard.press("Escape");
  await page.getByTestId("channel-picker").waitFor({ state: "detached", timeout: 3_000 });
  // No room for "−" there: it is in the menu of the chat's name.
  await page.getByTestId("grid-header-geckotown").locator(".zc-picture").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Clear this pane" }).click();
  await page.getByTestId("pane-empty-1").waitFor({ timeout: 3_000 });
});

await step("small window without the channel check: a press on another chat's button counts while you write", async () => {
  // The box and the caret come along at the press. The open box must not lie over the button then.
  const own = await browser.newContext({ viewport: { width: 550, height: 416 }, reducedMotion: process.env.E2E_MOTION === "reduce" ? "reduce" : "no-preference" });
  try {
    const session = await page.evaluate(() => sessionStorage.getItem("zoochattr.session"));
    const app = await own.newPage();
    await app.addInitScript((session) => {
      sessionStorage.setItem("zoochattr.session", session);
      const names = ["geckotown", "lizardlounge", "penguinpond", "turtlebay"];
      localStorage.setItem("zoochattr.settings", JSON.stringify({ channels: names, gridChannels: names, gridSlots: 4, mode: "grid", focused: "geckotown", confirmChannelSwitch: false }));
    }, session);
    await app.goto(url);
    const input = app.locator("[data-composer]");
    await input.click({ timeout: 10_000 });
    await app.locator(".zc-line-box-wide").waitFor({ timeout: 2_000 });
    const button = await app.getByTestId("pane-pick-3").boundingBox();
    await app.mouse.move(button.x + button.width / 2, button.y + button.height / 2);
    await app.mouse.down();
    await app.waitForTimeout(150);
    await app.mouse.up();
    await app.getByTestId("channel-picker").waitFor({ timeout: 2_000 });
    await app.keyboard.press("Escape");
    // The view numbers open under the pointer, and the message box over them.
    await app.getByTestId("bottom-bar-left").getByRole("radiogroup").hover();
    await app.keyboard.press("Control+3");
    await app.locator(".zc-line-box-wide").waitFor({ timeout: 2_000 });
    const top = await app.evaluate(() => document.elementFromPoint(60, innerHeight - 14)?.closest(".zc-line-box") !== null);
    if (!top) throw new Error("the view numbers lie over the message box");
  } finally {
    await own.close();
  }
});

await step("an open chat lets go of lines that left its buffer", async () => {
  // With saved chat off a channel keeps its newest 400 lines.
  const own = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  try {
    const app = await own.newPage();
    await app.addInitScript(() =>
      localStorage.setItem(
        "zoochattr.settings",
        JSON.stringify({ channels: ["geckotown"], gridChannels: ["geckotown"], gridSlots: 2, mode: "grid", focused: "geckotown", rememberChatHistory: false }),
      ),
    );
    await app.goto(url);
    const newest = (n) => app.getByText(`(#${n})`).last().waitFor({ timeout: 10_000 });
    await app.locator(".chat-row").first().waitFor({ timeout: 10_000 });
    await mockPost("/__burst?channel=geckotown&n=450");
    await newest(450);
    // The chat opens again with a full buffer, and then all of that is replaced by newer lines.
    await app.getByTestId("view-1").click();
    await app.getByTestId("single-header").waitFor({ timeout: 3_000 });
    await app.getByTestId("view-2").click();
    await app.getByTestId("grid-header-geckotown").waitFor({ timeout: 3_000 });
    await mockPost("/__burst?channel=geckotown&n=900");
    await newest(900);
    await app.waitForTimeout(500);
    const cdp = await own.newCDPSession(app);
    const { result: proto } = await cdp.send("Runtime.evaluate", { expression: "Object.prototype" });
    let held = 0;
    // React holds on to the previous screen until the next change, and now and then for one more. When all 900 lines came
    // in one go, that is the whole old buffer. So one more line follows before each count. Lines that leak stay in every count.
    for (let i = 0; i < 4; i++) {
      const lastLine = await app.locator(".chat-row").last().textContent();
      await mockPost("/__burst?channel=geckotown&n=1");
      await app.waitForFunction((before) => [...document.querySelectorAll(".chat-row")].at(-1)?.textContent !== before, lastLine, { timeout: 10_000 });
      await app.waitForTimeout(500);
      // Collects garbage first, then finds every object that is still in memory.
      const { objects } = await cdp.send("Runtime.queryObjects", { prototypeObjectId: proto.objectId });
      const { result } = await cdp.send("Runtime.callFunctionOn", {
        objectId: objects.objectId,
        functionDeclaration: "function () { return this.filter((o) => Object.hasOwn(o, 'twitchEmotes') && Object.hasOwn(o, 'badges')).length; }",
        returnByValue: true,
      });
      await cdp.send("Runtime.releaseObject", { objectId: objects.objectId });
      held = result.value;
      if (held >= 400 && held <= 600) break;
    }
    if (held < 400 || held > 600) throw new Error(`${held} lines in memory for a buffer of 400`);
  } finally {
    await own.close();
  }
});

await step("no uncaught errors", async () => {
  if (pageErrors.length) throw new Error(pageErrors.join(" | "));
});

await browser.close();
console.log(failures ? `\n${failures} step(s) failed` : "\nAll steps passed");
process.exit(failures ? 1 : 0);
