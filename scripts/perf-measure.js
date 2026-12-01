// Measures how much main-thread script time Glint adds to a page that keeps
// changing, like a chat answer streaming in. Runs a disposable Chromium
// profile per extension variant; no personal browser data is read.
// Usage: node scripts/perf-measure.js /path/to/chromium [label=extensionDir ...]
// A variant without "=dir" (e.g. "none") runs with no extension loaded.
import { spawn } from "node:child_process";
import { mkdtemp } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const [executable, ...variantArgs] = process.argv.slice(2);
if (!executable) throw new Error("Pass a Chromium executable.");
const variants = (variantArgs.length ? variantArgs : ["none", `current=${resolve("dist-chromium")}`]).map(
  (arg) => {
    const [label, dir] = arg.split("=");
    return { label, dir: dir ? resolve(dir) : null };
  },
);
const STREAM_MS = 8000,
  INTERVAL_MS = 16,
  RUNS = 3,
  HIGHLIGHTS = 30;

const paragraphs = Array.from(
  { length: 200 },
  (_, i) =>
    `Paragraph ${i} explains topic ${i} with distinctive wording number ${i * 7919} so each quote is unique on the page.`,
);
const html = `<!doctype html><title>Streaming fixture</title><main><h1>Streaming fixture</h1><div id="chat">${paragraphs
  .map((text) => `<p>${text}</p>`)
  .join("")}</div></main><script>
window.stream = (ms, interval) => new Promise((done) => {
  const chat = document.getElementById("chat");
  let p = document.createElement("p"), text = document.createTextNode("");
  p.append(text); chat.append(p);
  const end = performance.now() + ms;
  const id = setInterval(() => {
    if (performance.now() > end) { clearInterval(id); done(); return; }
    // Mix of text growth (characterData) and new elements (childList), as chats do.
    text.data += " token" + Math.random().toString(36).slice(2, 6);
    if (Math.random() < 0.08) {
      const span = document.createElement("span"); span.textContent = " **";
      p.append(span);
    }
    if (Math.random() < 0.03) {
      p = document.createElement("p"); text = document.createTextNode("");
      p.append(text); chat.append(p);
    }
  }, interval);
});
</script>`;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const base = `http://127.0.0.1:${server.address().port}`;

async function launch(dir) {
  const work = await mkdtemp(join(tmpdir(), "glint-perf-"));
  const args = [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${join(work, "profile")}`,
    "--remote-debugging-pipe",
    ...(dir
      ? [`--disable-extensions-except=${dir}`, `--load-extension=${dir}`]
      : ["--disable-extensions"]),
    "about:blank",
  ];
  const child = spawn(executable, args, {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  let sequence = 0,
    buffer = "";
  const pending = new Map();
  child.stdio[4].on("data", (chunk) => {
    buffer += chunk;
    let end;
    while ((end = buffer.indexOf("\0")) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const request = pending.get(message.id);
      if (!request) continue;
      pending.delete(message.id);
      message.error
        ? request.reject(new Error(JSON.stringify(message.error)))
        : request.resolve(message.result);
    }
  });
  const command = (method, params = {}, sessionId) =>
    new Promise((ok, fail) => {
      const id = ++sequence;
      const timer = setTimeout(() => fail(new Error(`Timed out: ${method}`)), 30000);
      pending.set(id, {
        resolve: (v) => (clearTimeout(timer), ok(v)),
        reject: (e) => (clearTimeout(timer), fail(e)),
      });
      child.stdio[3].write(
        JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0",
      );
    });
  const evaluate = async (session, expression) => {
    const r = await command(
      "Runtime.evaluate",
      { expression, awaitPromise: true, returnByValue: true },
      session,
    );
    if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };
  const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function open(url) {
    const { targetId } = await command("Target.createTarget", { url });
    const { sessionId } = await command("Target.attachToTarget", { targetId, flatten: true });
    for (let i = 0; i < 100; i++) {
      try {
        if (
          await evaluate(
            sessionId,
            `location.href === ${JSON.stringify(url)} && document.readyState === "complete"`,
          )
        )
          break;
      } catch {}
      await wait(100);
    }
    return { targetId, sessionId };
  }
  return { child, command, evaluate, open, wait };
}

// Creates real highlights through the content script, as Alt+Shift+H does.
async function seed(browser, tabUrl) {
  const tab = await browser.open(tabUrl);
  await browser.wait(1500);
  const { targetInfos } = await browser.command("Target.getTargets");
  const worker = targetInfos.find((t) => t.type === "service_worker" && t.url.startsWith("chrome-extension://"));
  const id = new URL(worker.url).host;
  const panel = await browser.open(`chrome-extension://${id}/sidebar.html`);
  const tabId = await browser.evaluate(
    panel.sessionId,
    `chrome.tabs.query({}).then(tabs => tabs.find(t => t.url === ${JSON.stringify(tabUrl)}).id)`,
  );
  for (let i = 0; i < HIGHLIGHTS; i++) {
    const n = 10 + i * 6;
    await browser.evaluate(
      tab.sessionId,
      `(() => { const p = document.querySelectorAll("#chat p")[${n}]; const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); })()`,
    );
    await browser.evaluate(
      panel.sessionId,
      `chrome.tabs.sendMessage(${tabId}, { type: "highlight" })`,
    );
    await browser.wait(120);
  }
  await browser.wait(800);
  const saved = await browser.evaluate(
    panel.sessionId,
    `chrome.storage.local.get(null).then(d => Object.entries(d).filter(([k]) => k.startsWith("annotations:")).reduce((n, [, rows]) => n + rows.length, 0))`,
  );
  await browser.command("Target.closeTarget", { targetId: panel.targetId });
  await browser.command("Target.closeTarget", { targetId: tab.targetId });
  return saved;
}

async function measure(browser, url) {
  const tab = await browser.open(url);
  await browser.command("Performance.enable", {}, tab.sessionId);
  await browser.wait(1500); // let Glint load and restore
  const metric = async () =>
    Object.fromEntries(
      (await browser.command("Performance.getMetrics", {}, tab.sessionId)).metrics.map((m) => [m.name, m.value]),
    );
  const before = await metric();
  await browser.evaluate(tab.sessionId, `window.stream(${STREAM_MS}, ${INTERVAL_MS})`);
  await browser.wait(400); // include any trailing restoration work
  const after = await metric();
  const drawn = await browser.evaluate(
    tab.sessionId,
    `[...(CSS.highlights?.values?.() || [])].reduce((n, h) => n + h.size, 0)`,
  );
  await browser.command("Target.closeTarget", { targetId: tab.targetId });
  return {
    script: (after.ScriptDuration - before.ScriptDuration) * 1000,
    task: (after.TaskDuration - before.TaskDuration) * 1000,
    drawn,
  };
}

// Script time spent loading a page with no highlights, until Glint settles.
async function measureLoad(browser, url) {
  const tab = await browser.open("about:blank");
  await browser.command("Performance.enable", {}, tab.sessionId);
  await browser.command("Page.enable", {}, tab.sessionId);
  await browser.command("Page.navigate", { url }, tab.sessionId);
  for (let i = 0; i < 100; i++) {
    try {
      if (
        await browser.evaluate(
          tab.sessionId,
          `location.href === ${JSON.stringify(url)} && document.readyState === "complete"`,
        )
      )
        break;
    } catch {}
    await browser.wait(50);
  }
  await browser.wait(1000);
  const metrics = Object.fromEntries(
    (await browser.command("Performance.getMetrics", {}, tab.sessionId)).metrics.map((m) => [m.name, m.value]),
  );
  await browser.command("Target.closeTarget", { targetId: tab.targetId });
  return metrics.ScriptDuration * 1000;
}
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const results = [];
for (const variant of variants) {
  const browser = await launch(variant.dir);
  try {
    let seeded = 0;
    if (variant.dir)
      try {
        seeded = await seed(browser, `${base}/highlighted`);
      } catch (error) {
        throw new Error(`${variant.label}: creating highlights failed: ${error.message}`);
      }
    const loads = [];
    for (let i = 0; i < 7; i++)
      for (let attempt = 1; ; attempt++) {
        try {
          loads.push(await measureLoad(browser, `${base}/load-${i}`));
          break;
        } catch (error) {
          if (attempt === 3) throw error;
        }
      }
    results.push({
      variant: variant.label,
      scenario: "page load, no highlights",
      "script ms (median)": Math.round(median(loads) * 10) / 10,
      "all main-thread ms (median)": "",
      "script ms per run": loads.map((v) => v.toFixed(1)).join(", "),
      highlights: "",
    });
    for (const [scenario, path] of [
      ["no highlights", "/plain"],
      [`${HIGHLIGHTS} highlights`, "/highlighted"],
    ]) {
      if (!variant.dir && path === "/highlighted") continue;
      const runs = [];
      for (let i = 0; i < RUNS; i++)
        for (let attempt = 1; ; attempt++) {
          try {
            runs.push(await measure(browser, base + path));
            break;
          } catch (error) {
            // Headless tabs occasionally report a navigation mid-command.
            console.error(`${variant.label} / ${scenario}: retrying (${error.message})`);
            if (attempt === 3) throw error;
          }
        }
      results.push({
        variant: variant.label,
        scenario,
        "script ms (median)": Math.round(median(runs.map((r) => r.script))),
        "all main-thread ms (median)": Math.round(median(runs.map((r) => r.task))),
        "script ms per run": runs.map((r) => Math.round(r.script)).join(", "),
        highlights: path === "/highlighted" ? `${seeded} saved / ${runs.at(-1).drawn} drawn` : "",
      });
    }
  } finally {
    browser.child.kill();
  }
}
server.close();
console.log(`Streaming for ${STREAM_MS / 1000} s, a change every ${INTERVAL_MS} ms; ${RUNS} runs each.`);
console.table(results);
