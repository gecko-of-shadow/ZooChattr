// Long-running stability check: opens ZooChattr in headless Chrome, joins live channels
// anonymously, and logs memory / DOM / message counters once a minute.
//
//   SOAK_URL=http://127.0.0.1:17420 SOAK_MINUTES=60 SOAK_CHANNELS=xqc,summit1g npm run soak
//   SOAK_MOCK=1 SOAK_MINUTES=45 npm run soak          (mock UI on :17440, Windows Chrome auto-detected)
//
// SOAK_HISTORY=1 turns "remember chat history" on, as it is by default in the app: up to 25,000 lines a channel stay in
// memory, so at 50 lines a second the count levels off after about 9 minutes.
import fs from "node:fs";
import path from "node:path";
import { chromium } from "playwright-core";

function defaultChromePath() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const candidates = [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "/usr/local/bin/google-chrome",
    "/usr/bin/google-chrome",
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0];
}

const mockMode = process.env.SOAK_MOCK === "1";
const url = process.env.SOAK_URL ?? (mockMode ? "http://127.0.0.1:17440" : "http://127.0.0.1:17420");
const minutes = Number(process.env.SOAK_MINUTES ?? 60);
const intervalMs = Number(process.env.SOAK_INTERVAL_MS ?? 60_000);
const channels = (process.env.SOAK_CHANNELS ?? (mockMode ? "geckotown,lizardlounge,penguinpond,elephantroom" : "xqc,summit1g"))
  .split(",")
  .map((c) => c.trim())
  .filter(Boolean);
// The grid view (2/3/4/6/9) that fits every channel; view 1 is the single-chat view.
const gridView = [2, 3, 4, 6, 9].find((v) => v >= Math.min(9, channels.length)) ?? 9;
const historyOn = process.env.SOAK_HISTORY === "1";
// Extra Chrome arguments, separated by spaces.
const extraArgs = (process.env.SOAK_CHROME_ARGS ?? "").split(/\s+(?=--)/).filter(Boolean);
const outDir = process.env.SOAK_OUT ?? "soak";
const chromePath = defaultChromePath();

fs.mkdirSync(outDir, { recursive: true });
const log = fs.createWriteStream(path.join(outDir, "soak.jsonl"), { flags: "a" });

const browser = await chromium.launch({
  executablePath: chromePath,
  headless: true,
  args: ["--enable-precise-memory-info", "--js-flags=--expose-gc", ...extraArgs],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errors = [];
page.on("pageerror", (err) => errors.push(String(err)));
page.on("console", (msg) => {
  if (msg.type() === "error") errors.push(msg.text());
});

// The app keeps saved chat in files. The browser stand-in would rewrite all of it in localStorage at each save.
await page.addInitScript(() => {
  const setItem = Storage.prototype.setItem;
  Storage.prototype.setItem = function (key, value) {
    if (!key.startsWith("zoochattr.chat.")) setItem.call(this, key, value);
  };
});
await page.goto(url);
await page.evaluate(
  ({ list, view, history, mock }) =>
    localStorage.setItem(
      "zoochattr.settings",
      JSON.stringify({
        channels: list,
        gridChannels: list,
        gridSlots: view,
        mode: "grid",
        confirmChannelSwitch: false,
        rememberChatHistory: history,
        // The mock channels are nobody's: no asking the public service for their chat.
        ...(mock ? { publicRecentMessages: false } : {}),
        autoCheckUpdates: false,
      }),
    ),
  { list: channels, view: gridView, history: historyOn, mock: mockMode },
);
await page.reload();
if (mockMode && process.env.SOAK_HEAVY !== "0") {
  await fetch("http://127.0.0.1:17423/__heavy?rate=50", { method: "POST" });
}

const started = Date.now();
let sample = 0;
while (Date.now() - started < minutes * 60_000) {
  await page.waitForTimeout(intervalMs);
  sample++;
  const stats = await page.evaluate(() => {
    if (typeof gc === "function") gc();
    const memory = performance.memory;
    return {
      ...(window.__zoochattrStats?.() ?? {}),
      heapMB: memory ? Number((memory.usedJSHeapSize / 1048576).toFixed(1)) : null,
      domNodes: document.getElementsByTagName("*").length,
    };
  });
  const row = {
    t: new Date().toISOString(),
    minute: Number(((Date.now() - started) / 60_000).toFixed(1)),
    ...stats,
    errors: errors.splice(0),
  };
  log.write(`${JSON.stringify(row)}\n`);
  console.log(
    `[${row.minute}m] read=${row.read} received=${row.received} rows=${row.rows} ` +
      `lines=${(row.channels ?? []).reduce((sum, c) => sum + c.messages, 0)} heap=${row.heapMB}MB dom=${row.domNodes} errors=${row.errors.length}`,
  );
  if (sample % 15 === 0) await page.screenshot({ path: path.join(outDir, `soak-${sample}m.png`) });
  // Flip views now and then, like a person would.
  const flip = sample % 10 === 5 ? 1 : sample % 10 === 0 ? gridView : null;
  if (flip !== null) {
    // In narrow chats the switch only shows its current number until you point at it.
    await page.getByTestId("bottom-bar-left").getByRole("radiogroup").hover().catch(() => {});
    await page.getByTestId(`view-${flip}`).click().catch(() => {});
    await page.mouse.move(400, 300);
  }
}

await page.screenshot({ path: path.join(outDir, "soak-final.png") });
if (mockMode) await fetch("http://127.0.0.1:17423/__heavy/off", { method: "POST" }).catch(() => {});
await browser.close();
log.end();
