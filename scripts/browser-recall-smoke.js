// Real model + installed Chromium, in a disposable profile and support root.
// Nothing is registered in personal browser folders; no model download here.
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  cp,
  mkdir,
  readFile,
  writeFile,
  readdir,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

const executable =
  process.argv[2] || "/Applications/Helium.app/Contents/MacOS/Helium";
const assets = process.argv[3];
if (!assets)
  throw new Error(
    "Pass the browser executable and verified native evaluation assets directory.",
  );
const work = await mkdtemp(join(tmpdir(), "glint-recall-browser-"));
const extension = join(work, "extension"),
  profile = join(work, "profile"),
  support = join(work, "support");
const host = `com.glint.test_${randomUUID().replaceAll("-", "")}`;
await cp(resolve("dist-chromium"), extension, { recursive: true });
for (const file of await readdir(extension))
  if (file.endsWith(".js")) {
    const path = join(extension, file);
    await writeFile(
      path,
      (await readFile(path, "utf8")).replaceAll(
        '"com.glint.recall"',
        JSON.stringify(host),
      ),
    );
  }
const shortContext = process.argv.includes("--short-context");
const passage = shortContext
  ? "needle or take a jab at"
  : "A rollback cancels every pending change in an interrupted transaction. It must not leave half of the update saved.";
const context = {
  before: "For example, instead of:",
  after:
    "He was trying to provoke me with those comments.ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
  capturedAt: Date.now(),
  method: "generic",
  status: "complete",
  truncated: [],
};
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(`<!doctype html><title>Recall acceptance</title><p>${passage}</p>`);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const child = spawn(
  executable,
  [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profile}`,
    "--remote-debugging-pipe",
    `--disable-extensions-except=${extension}`,
    `--load-extension=${extension}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] },
);
let sequence = 0,
  buffer = "",
  errors = "";
const pending = new Map();
child.stderr.on("data", (b) => {
  errors = (errors + b).slice(-4000);
});
child.stdio[4].on("data", (chunk) => {
  buffer += chunk;
  let end;
  while ((end = buffer.indexOf("\0")) >= 0) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const request = pending.get(message.id);
    if (request) {
      pending.delete(message.id);
      clearTimeout(request.timer);
      message.error
        ? request.reject(new Error(JSON.stringify(message.error)))
        : request.resolve(message.result);
    }
  }
});
function command(method, params = {}, sessionId) {
  return new Promise((resolve, reject) => {
    const id = ++sequence,
      timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}\n${errors}`));
      }, 40000);
    pending.set(id, { resolve, reject, timer });
    child.stdio[3].write(
      JSON.stringify({
        id,
        method,
        params,
        ...(sessionId ? { sessionId } : {}),
      }) + "\0",
    );
  });
}
async function evaluate(session, expression) {
  const result = await command(
    "Runtime.evaluate",
    { expression, awaitPromise: true, returnByValue: true, userGesture: true },
    session,
  );
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(fn) {
  const deadline = Date.now() + 40000;
  while (Date.now() < deadline) {
    const result = await fn();
    if (result) return result;
    await wait(100);
  }
  throw new Error("Browser test timed out.");
}
async function page(address) {
  const { targetId } = await command("Target.createTarget", { url: address });
  const { sessionId } = await command("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await until(() =>
    evaluate(
      sessionId,
      `location.href === ${JSON.stringify(address)} && document.readyState === "complete"`,
    ),
  );
  return sessionId;
}
let panel;
async function screenshots(prefix) {
  for (const [theme, width] of [
    ["light", 380],
    ["dark", 380],
    ["dark", 240],
  ]) {
    await command(
      "Emulation.setDeviceMetricsOverride",
      { width, height: 1400, deviceScaleFactor: 1, mobile: false },
      panel,
    );
    await command(
      "Emulation.setEmulatedMedia",
      { features: [{ name: "prefers-color-scheme", value: theme }] },
      panel,
    );
    assert.equal(
      await evaluate(
        panel,
        "document.documentElement.scrollWidth <= innerWidth",
      ),
      true,
    );
    const screenshot = await command(
      "Page.captureScreenshot",
      { captureBeyondViewport: true },
      panel,
    );
    await writeFile(
      join(work, `${prefix}-${theme}-${width}.png`),
      Buffer.from(screenshot.data, "base64"),
    );
  }
}
try {
  console.log("Fixture:", work);
  console.log("Browser:", (await command("Browser.getVersion")).product);
  const worker = await until(async () =>
    (await command("Target.getTargets")).targetInfos.find(
      (t) => t.type === "service_worker" && t.url.endsWith("/background.js"),
    ),
  );
  const extensionId = new URL(worker.url).host;
  const setup = resolve(
    "build/native/Glint for Mac.app/Contents/MacOS/GlintSetup",
  );
  const { stdout } = await promisify(execFile)(setup, [
    "--install-recall",
    `--support-root=${support}`,
    `--assets-root=${assets}`,
    `--chromium-id=${extensionId}`,
  ]);
  console.log(stdout.trim());
  // Chromium reads NativeMessagingHosts beneath this disposable user-data dir.
  const hosts = join(profile, "NativeMessagingHosts");
  await mkdir(hosts, { recursive: true });
  await writeFile(
    join(hosts, `${host}.json`),
    JSON.stringify({
      name: host,
      description: "Disposable recall acceptance",
      type: "stdio",
      path: join(support, "GlintRecall/glint-recall"),
      allowed_origins: [`chrome-extension://${extensionId}/`],
    }),
    { flag: "wx" },
  );
  const source = await page(url);
  const { sessionId: workerSession } = await command("Target.attachToTarget", {
    targetId: worker.targetId,
    flatten: true,
  });
  const tabId = await evaluate(
    workerSession,
    `(async()=> (await chrome.tabs.query({url:${JSON.stringify(url)}}))[0].id)()`,
  );
  panel = await page(
    `chrome-extension://${extensionId}/sidebar.html?tab=${tabId}`,
  );
  await evaluate(panel, 'document.body.classList.add("popup")');
  console.log("Source and editor loaded.");
  const row = {
    id: "recall-smoke",
    conversation: `web:${url}`,
    provider: "web",
    scope: "page",
    messageId: null,
    anchor: {
      exact: passage,
      prefix: "",
      suffix: "",
      start: 0,
      end: passage.length,
    },
    color: "green",
    note: "Keep this note",
    url,
    title: "Recall acceptance",
    createdAt: Date.now(),
    review: {
      enabled: false,
      enabledAt: Date.now(),
      updatedAt: Date.now(),
      question: "Existing question",
      answer: "Existing answer",
    },
  };
  const send = (msg) =>
    evaluate(panel, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`);
  assert.equal(
    (
      await send({
        type: "save",
        conversation: row.conversation,
        annotation: row,
      })
    ).ok,
    true,
  );
  await until(() =>
    evaluate(panel, '!!document.querySelector(".highlight-card .editor")'),
  );
  await evaluate(
    panel,
    'document.querySelector(".highlight-card .editor").open=true',
  );
  await until(() =>
    evaluate(
      panel,
      '!!document.querySelector(".local-recall") && !document.querySelector(".local-recall button").disabled',
    ),
  );
  await evaluate(panel, 'document.querySelector(".local-recall").open=true');
  const button = (text) =>
    `[...document.querySelectorAll(".local-recall button")].find(b=>b.textContent===${JSON.stringify(text)})`;
  const click = (text) => evaluate(panel, `${button(text)}.click()`);
  assert.equal(
    await evaluate(panel, `${button("Generate recall draft")}.hidden`),
    true,
  );
  await click("Enable local recall");
  await until(async () => {
    const status = await evaluate(
      panel,
      'document.querySelector(".local-recall [role=status]").textContent',
    );
    if (status.startsWith("Ready.")) return true;
    if (
      await evaluate(
        panel,
        '!document.querySelector(".local-recall button").disabled',
      )
    )
      throw new Error(status);
  });
  if (shortContext) {
    await click("Generate recall draft");
    await until(() =>
      evaluate(
        panel,
        'document.querySelector(".local-recall [role=status]").textContent.includes("saved English before/after context")',
      ),
    );
    assert.deepEqual(
      await evaluate(
        panel,
        '[...document.querySelectorAll(".review-editor > label textarea")].map(t=>t.value)',
      ),
      ["Existing question", "Existing answer"],
    );
    assert.equal(
      (
        await send({
          type: "recall-source",
          conversation: row.conversation,
          id: row.id,
        })
      ).ok,
      false,
    );
    assert.equal(
      (
        await send({
          type: "update",
          conversation: row.conversation,
          id: row.id,
          context,
        })
      ).ok,
      true,
    );
    await evaluate(panel, 'document.querySelector(".saved-context").open=true');
    await until(() =>
      evaluate(
        panel,
        'document.querySelector(".context-body").textContent.includes("He was trying to provoke me")',
      ),
    );
  }
  const started = Date.now();
  await click("Generate recall draft");
  await until(async () => {
    if (
      await evaluate(
        panel,
        '!document.querySelector(".recall-proposal").hidden',
      )
    )
      return true;
    const status = await evaluate(
      panel,
      'document.querySelector(".local-recall [role=status]").textContent',
    );
    if (!status.startsWith("Generating")) throw new Error(status);
  });
  const duration = Date.now() - started;
  assert.deepEqual(
    await evaluate(
      panel,
      '[...document.querySelectorAll(".review-editor > label textarea")].map(t=>t.value)',
    ),
    ["Existing question", "Existing answer"],
  );
  assert.equal(
    await evaluate(
      panel,
      'document.querySelector(".recall-source-answer").textContent',
    ),
    passage,
  );
  const question = await evaluate(
    panel,
    'document.querySelector(".recall-proposal textarea").value',
  );
  assert.match(question, /\[blank\]/);
  if (shortContext) {
    assert.match(question, /He was trying to provoke me/);
    assert.doesNotMatch(question, /[\p{Script=Bengali}]/u);
  }
  await screenshots("preview");
  await evaluate(
    panel,
    'document.querySelector(".recall-proposal textarea").value += "\\nTry recalling before revealing."',
  );
  await click("Accept draft");
  await until(() =>
    evaluate(
      panel,
      'document.querySelector(".local-recall [role=status]").textContent.startsWith("Accepted")',
    ),
  );
  const key = `annotations:${row.conversation}`;
  const saved = () =>
    evaluate(
      panel,
      `(async()=> (await chrome.storage.local.get(${JSON.stringify(key)}))[${JSON.stringify(key)}][0])()`,
    );
  assert.equal((await saved()).review.question, "Existing question");
  assert.equal(
    await evaluate(
      panel,
      'document.querySelector(".review-toggle input").checked',
    ),
    false,
  );
  await evaluate(panel, 'document.querySelector(".save-note").click()');
  await until(async () => (await saved()).review.generated);
  const accepted = await saved();
  assert.equal(accepted.anchor.exact, passage);
  assert.equal(accepted.note, "Keep this note");
  assert.equal(accepted.review.answer, passage);
  assert.equal(accepted.review.enabled, false);
  assert.equal(
    accepted.review.question,
    question + "\nTry recalling before revealing.",
  );
  assert.match(accepted.review.generated.sourceRevision, /^[a-f0-9]{64}$/);
  await until(() => evaluate(source, '!!CSS.highlights.get("ph-green")?.size'));
  // Check the new section in both themes and at a narrow popup width.
  await screenshots("saved");
  await click("Disable local recall");
  assert.equal((await saved()).review.question, accepted.review.question);
  // Manual review still works after disabling the model.
  await evaluate(
    panel,
    'document.querySelector(".review-toggle input").click(); document.querySelector(".save-note").click()',
  );
  await until(async () => (await saved()).review.enabled);
  console.log(
    JSON.stringify(
      {
        durationMs: duration,
        question,
        savedReview: (await saved()).review,
        coreHighlightRegistry: true,
        narrowOverflow: false,
      },
      null,
      2,
    ),
  );
  await writeFile(
    join(work, "acceptance.json"),
    JSON.stringify(
      {
        browser: (await command("Browser.getVersion")).product,
        durationMs: duration,
        question,
        accepted,
      },
      null,
      2,
    ),
  );
  console.log("Native recall browser acceptance passed.");
} catch (error) {
  if (panel)
    console.error(
      await evaluate(panel, "document.body.innerText").catch(
        () => "No panel diagnostics",
      ),
    );
  throw error;
} finally {
  for (const request of pending.values()) clearTimeout(request.timer);
  try {
    await command("Browser.close");
  } catch {
    child.kill("SIGTERM");
  }
  server.close();
}
