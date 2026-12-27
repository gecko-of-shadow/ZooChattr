// Measures the mock UI with 1, 4 and 9 chats, each quiet and busy. Rust/WebView2 numbers need a built ZooChattr.exe.
//   node scripts/perf.mjs
//
//   PERF_SHA=name          names the output file
//   PERF_HEAVY_RATE=50     busy messages a second per channel
//   PERF_HISTORY=1         "remember chat history" on (the app's default), each chat filled with PERF_FILL lines first
//   PERF_FILL=3000
//   PERF_WINDOW_MS=4000    how long each quiet and busy window lasts
//   PERF_ONLY=load         skip typing, view toggles and swaps
//   PERF_CHROME_ARGS       extra Chrome arguments, separated by spaces
//
// Dev-server numbers include React's development checks. For the shipped code, serve a mock build instead:
//   npx vite build --mode mock --outDir perf/dist && npx vite preview --outDir perf/dist --port 17440
// and start the mock with MOCK_CACHE_PICTURES=1, so emote pictures are cached as they are from the real servers.
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const { chromium } = require("playwright-core");

const url = process.env.E2E_URL ?? "http://127.0.0.1:17440";
const chromePath =
  process.env.CHROME_PATH ??
  ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "/usr/local/bin/google-chrome", "/usr/bin/google-chrome"].find((p) => fs.existsSync(p));
const sha = process.env.PERF_SHA ?? "working-tree";
const heavyRate = Number(process.env.PERF_HEAVY_RATE ?? 50);
const historyOn = process.env.PERF_HISTORY === "1";
const fillLines = Number(process.env.PERF_FILL ?? 3000);
const windowMs = Number(process.env.PERF_WINDOW_MS ?? 4000);
const loadOnly = process.env.PERF_ONLY === "load";
const extraArgs = (process.env.PERF_CHROME_ARGS ?? "").split(/\s+(?=--)/).filter(Boolean);
const mock = "http://127.0.0.1:17423";
const post = (route) => fetch(`${mock}${route}`, { method: "POST" });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const outDir = "perf";
fs.mkdirSync(outDir, { recursive: true });

function pct(sorted, p) {
  if (!sorted.length) return null;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[i].toFixed(2));
}
const summarize = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return { n: sorted.length, p50: pct(sorted, 50), p95: pct(sorted, 95) };
};

let profileDir = "";
/** Linux: the same numbers from /proc. Clock ticks are 1/100 s. Pages Chrome's processes share are counted once each. */
function sampleProc() {
  const total = { ws: 0, cpu: 0, n: 0 };
  const parents = new Map();
  const roots = new Set();
  for (const pid of fs.readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      // The command name is in brackets and may hold spaces.
      const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      parents.set(pid, { parent: fields[1], ticks: Number(fields[11]) + Number(fields[12]) });
      if (fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").includes(profileDir)) roots.add(pid);
    } catch {
      // Gone meanwhile.
    }
  }
  const ours = (pid) => {
    for (let at = pid; at && parents.has(at); at = parents.get(at).parent) if (roots.has(at)) return true;
    return false;
  };
  for (const [pid, { ticks }] of parents) {
    if (!ours(pid)) continue;
    try {
      total.ws += Number(/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, "utf8"))?.[1] ?? 0) * 1024;
    } catch {
      // Not readable: the process time still counts.
    }
    total.cpu += ticks / 100;
    total.n++;
  }
  return total;
}
async function sampleProcs() {
  if (process.platform === "linux") return sampleProc();
  const marker = profileDir.replace(/'/g, "''");
  const script = `
$marker = '${marker}'
$all = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($marker) }
$ids = @($all | ForEach-Object { $_.ProcessId })
if (-not $ids.Count) { '{"ws":0,"cpu":0,"n":0}'; exit }
$rows = Get-Process -Id $ids -ErrorAction SilentlyContinue
$ws = ($rows | Measure-Object WorkingSet64 -Sum).Sum
$cpu = ($rows | Measure-Object CPU -Sum).Sum
[pscustomobject]@{ ws=$ws; cpu=$cpu; n=@($rows).Count } | ConvertTo-Json -Compress
`;
  const { stdout } = await execFileAsync("powershell", ["-NoProfile", "-Command", script], { windowsHide: true });
  const parsed = JSON.parse(stdout.trim() || '{"ws":0,"cpu":0,"n":0}');
  return { ws: Number(parsed.ws) || 0, cpu: Number(parsed.cpu) || 0, n: Number(parsed.n) || 0 };
}
/** Main-thread seconds of the page so far, by kind of work. */
async function pageWork(client) {
  const { metrics } = await client.send("Performance.getMetrics");
  const value = (name) => metrics.find((m) => m.name === name)?.value ?? 0;
  return {
    main: value("TaskDuration"),
    script: value("ScriptDuration"),
    style: value("RecalcStyleDuration"),
    layout: value("LayoutDuration"),
  };
}
async function cpuWindow({ client }, ms) {
  const work = await pageWork(client);
  const a = await sampleProcs();
  const t0 = Date.now();
  await wait(ms);
  const b = await sampleProcs();
  const dt = (Date.now() - t0) / 1000;
  const after = await pageWork(client);
  const msPerSecond = (key) => Number((((after[key] - work[key]) / dt) * 1000).toFixed(1));
  return {
    cpuPctOfOneCore: dt > 0 ? Number((((b.cpu - a.cpu) / dt) * 100).toFixed(1)) : null,
    ramMB: Number((b.ws / 1048576).toFixed(1)),
    processes: b.n,
    /** The page's main thread: milliseconds of work in each second. */
    pageMsPerSecond: { main: msPerSecond("main"), script: msPerSecond("script"), style: msPerSecond("style"), layout: msPerSecond("layout") },
  };
}

/** JavaScript memory in use once garbage is collected. */
async function heapMB({ client }) {
  await client.send("HeapProfiler.collectGarbage");
  const { usedSize } = await client.send("Runtime.getHeapUsage");
  return Number((usedSize / 1048576).toFixed(1));
}

/** Turns the wheel up through the first chat, then back down, while every chat is busy. */
async function scrolling({ page, client }) {
  const box = await page.getByTestId("chat-log-scroll").first().boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.evaluate(() => {
    window.__frames = [];
    let last = performance.now();
    const tick = (now) => {
      window.__frames?.push(now - last);
      last = now;
      if (window.__frames) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const work = await pageWork(client);
  for (let i = 0; i < 120; i++) {
    await page.mouse.wheel(0, i < 90 ? -240 : 720);
    await wait(16);
  }
  const after = await pageWork(client);
  const frames = await page.evaluate(() => {
    const seen = window.__frames.slice(1);
    window.__frames = undefined;
    return seen;
  });
  const back = page.getByRole("button", { name: /to live chat/ }).first();
  if (await back.count()) await back.click();
  return {
    frameMs: summarize(frames),
    slowFrames: frames.filter((ms) => ms > 25).length,
    pageMainMs: Number(((after.main - work.main) * 1000).toFixed(0)),
  };
}

/** Quiet, busy and scrolling, for however many chats are open. */
async function load(session, channels) {
  if (historyOn) {
    for (const channel of channels) await post(`/__burst?channel=${channel}&n=${fillLines}`);
  }
  // Pictures, spell checker and the first paint are done by then.
  await wait(3000);
  const quiet = await cpuWindow(session, windowMs);
  const heapQuiet = await heapMB(session);
  await post(`/__heavy?rate=${heavyRate}`);
  await wait(1500);
  const busy = await cpuWindow(session, windowMs);
  const scroll = await scrolling(session);
  await post("/__heavy/off");
  return { quiet, busy, scroll, heapMB: heapQuiet };
}

async function open(channels, extra = {}) {
  profileDir = path.join(os.tmpdir(), `zoo-perf-${channels.length}-${Date.now()}`);
  const context = await chromium.launchPersistentContext(profileDir, {
    executablePath: chromePath,
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: ["--disable-renderer-backgrounding", "--disable-background-timer-throttling", ...extraArgs],
  });
  await context.addInitScript((settings) => {
    localStorage.setItem("zoochattr.settings", JSON.stringify(settings));
    // The app keeps saved chat in files. The browser stand-in would rewrite all of it in localStorage at each save.
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (!key.startsWith("zoochattr.chat.")) setItem.call(this, key, value);
    };
  }, {
    channels,
    gridChannels: channels,
    gridSlots: 9,
    mode: "grid",
    focused: channels[0],
    confirmChannelSwitch: false,
    rememberChatHistory: historyOn,
    publicRecentMessages: false,
    autoCheckUpdates: false,
    spellCheck: true,
    ...extra,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  const errors = [];
  page.on("pageerror", (err) => errors.push(String(err)));
  const t0 = Date.now();
  await page.goto(url, { waitUntil: "domcontentloaded" });
  await page.locator(".chat-row").first().waitFor({ timeout: 20_000 });
  const startupMs = Date.now() - t0;
  const client = await context.newCDPSession(page);
  await client.send("Performance.enable");
  const dir = profileDir;
  const close = async () => {
    await context.close();
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { context, page, client, errors, startupMs, close };
}

async function typing(page) {
  await page.evaluate(() => {
    window.__handler = [];
    window.__paint = [];
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (entry.name !== "keydown") continue;
        window.__handler.push(entry.processingEnd - entry.startTime);
        window.__paint.push(entry.duration);
      }
    }).observe({ type: "event", durationThreshold: 0 });
  });
  const input = page.getByLabel(/Message #/i).first();
  if (!(await input.count())) return { handler: summarize([]), paint: summarize([]), note: "no composer (logged out)" };
  await input.click();
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  await page.keyboard.type("hello perf typing", { delay: 16 });
  await page.waitForTimeout(300);
  const raw = await page.evaluate(() => ({ handler: window.__handler.slice(), paint: window.__paint.slice() }));
  return { handler: summarize(raw.handler), paint: summarize(raw.paint) };
}

async function login(page) {
  // The login prompt sits where the shared message box goes until you're logged in.
  await page.getByRole("button", { name: "Log in with Twitch" }).first().click();
  await page.getByRole("button", { name: "Get a login code" }).click();
  await page.locator("[data-composer], [data-testid='channel-switch-unlock']").first().waitFor({ timeout: 20_000 });
  await page.getByRole("dialog", { name: /Log in with Twitch/ }).waitFor({ state: "detached", timeout: 10_000 }).catch(() => {});
  // The mock login opens an /activate tab; headless Chrome then throttles the app tab to ~2 fps.
  for (const p of page.context().pages()) if (p !== page) await p.close();
  await page.bringToFront();
  const unlock = page.getByTestId("channel-switch-unlock");
  if (await unlock.count()) await unlock.first().click();
}

const report = {
  sha,
  measuredAt: new Date().toISOString(),
  host: "headless Chrome against the mock UI, not the Tauri WebView2 process",
  heavyRate,
  history: historyOn ? fillLines : false,
};
const names = [
  "geckotown", "lizardlounge", "penguinpond", "elephantroom", "turtlecove",
  "owlperch", "otterbank", "foxden", "badgerburrow",
];
// Heavy mode is per channel, so nine chats (the grid maximum) get 9 x rate messages a second.
for (const count of [1, 4, 9]) {
  const channels = names.slice(0, count);
  const session = await open(channels);
  report[`chats${count}`] = { startupMs: session.startupMs, ...(await load(session, channels)) };
  if (!loadOnly && count > 1) {
    await login(session.page);
    report[`chats${count}`].typing = await typing(session.page);
  }
  if (!loadOnly && count === 4) {
    const toggles = [];
    for (let i = 0; i < 30; i++) {
      const t0 = Date.now();
      await session.page.keyboard.press("Control+g");
      await session.page.waitForTimeout(30);
      toggles.push(Date.now() - t0);
    }
    report.toggleMs = summarize(toggles);
    const swaps = [];
    for (let i = 0; i < 30; i++) {
      const t0 = Date.now();
      await session.page.keyboard.press("Alt+Shift+ArrowRight");
      await session.page.waitForTimeout(20);
      swaps.push(Date.now() - t0);
    }
    report.swapMs = summarize(swaps);
  }
  report[`chats${count}`].pageErrors = session.errors;
  await session.close();
}

if (!loadOnly) {
  const spellOff = await open(["geckotown", "lizardlounge"], { spellCheck: false });
  await login(spellOff.page);
  report.typingSpellOff = await typing(spellOff.page);
  await spellOff.close();
}

const outPath = `${outDir}/${sha}.json`;
fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
