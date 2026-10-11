// Installed-extension tests in a disposable Firefox/Zen profile. Uses a local TLS fixture and openssl.
import assert from "node:assert/strict";
import { runEditorSmoke } from "./editor-smoke-checks.js";
import { spawn, execFileSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  writeFile,
  readFile,
  cp,
  readdir,
  unlink,
} from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { join, resolve } from "node:path";
import net from "node:net";
import { createServer } from "node:http";
import { createServer as createTLS } from "node:https";
if (process.argv.some(arg => arg.startsWith("--recall-assets=")))
  throw new Error("Local AI controls are retired from the editor. Use standalone native evaluators; run --study-sheets --external for the supported learning workflow.");
const work = await mkdtemp(join(tmpdir(), "glint-firefox-restoration-"));
const children = [];
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<!doctype html><title>Restoration fixture</title><p>Hello world. A saved passage.</p>",
  );
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const sourceURL = `http://127.0.0.1:${server.address().port}/`;
const certificate = join(work, "cert.pem"),
  privateKey = join(work, "key.pem");
execFileSync(
  "openssl",
  [
    "req",
    "-x509",
    "-newkey",
    "rsa:2048",
    "-nodes",
    "-keyout",
    privateKey,
    "-out",
    certificate,
    "-days",
    "1",
    "-subj",
    "/CN=chatgpt.com",
  ],
  { stdio: "ignore" },
);
const fileKey = "chatgpt-file:firefox-files:message-a:2:notes.md";
const panelHTML = `<aside data-app-shell-focus-area="right-panel"><div role="tabpanel" data-tab-id="${fileKey}"><p>Before. A quoted passage. After.</p></div></aside>`;
const fixtureHTML = `<!doctype html><title>File fixture</title><div data-chatgpt-search-message-ids="user"><p>Before. A quoted passage. After.</p></div>${panelHTML}`;
const fileServer = createTLS(
  { key: await readFile(privateKey), cert: await readFile(certificate) },
  (req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(fixtureHTML);
  },
);
await new Promise((r) => fileServer.listen(0, "127.0.0.1", r));
const fileURL = `https://chatgpt.com:${fileServer.address().port}/c/firefox-files`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, timeout = 20000) {
  let last;
  const deadline = Date.now() + timeout;
  for (let i = 0; i < Math.ceil(timeout / 100) && Date.now() < deadline; i++) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (error) {
      last = error;
    }
    await wait(100);
  }
  throw last || new Error("Browser test timed out");
}
function launch(exe, args, options = {}) {
  const child = spawn(exe, args, options);
  children.push(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr = (stderr + chunk).slice(-4000);
  });
  child.on("error", (error) => console.error(error.message));
  child.on("exit", (code) => {
    if (code) console.error(`Browser exited ${code}: ${stderr}`);
  });
  return child;
}
async function firefox(extension) {
  const profile = join(work, "zen-profile");
  await mkdir(profile);
  const probe = net.createServer();
  await new Promise((r) => probe.listen(0, "127.0.0.1", r));
  const port = probe.address().port;
  await new Promise((r) => probe.close(r));
  const prefs = {
    "marionette.port": port,
    "network.dns.localDomains": "chatgpt.com",
    "network.proxy.type": 0,
    "network.stricttransportsecurity.preloadlist": false,
    "dom.security.https_only_mode": false,
    "dom.security.https_first": false,
    "browser.shell.checkDefaultBrowser": false,
    "browser.startup.homepage_override.mstone": "ignore",
    "datareporting.policy.dataSubmissionEnabled": false,
    "toolkit.telemetry.enabled": false,
    "browser.tabs.warnOnClose": false,
  };
  await writeFile(
    join(profile, "user.js"),
    Object.entries(prefs)
      .map(([k, v]) => `user_pref(${JSON.stringify(k)}, ${JSON.stringify(v)});`)
      .join("\n"),
  );
  const child = launch(
    process.argv[2] || "/Applications/Zen.app/Contents/MacOS/zen",
    [
      "--headless",
      "--no-remote",
      "--profile",
      profile,
      "--marionette",
      "--remote-allow-system-access",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const socket = await until(
    () =>
      new Promise((resolve, reject) => {
        const s = net.connect(port, "127.0.0.1", () => resolve(s));
        s.once("error", reject);
      }),
  );
  let buffer = Buffer.alloc(0),
    seq = 0;
  const pending = new Map();
  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (true) {
      const colon = buffer.indexOf(58);
      if (colon < 0) break;
      const length = Number(buffer.subarray(0, colon));
      if (buffer.length < colon + 1 + length) break;
      const msg = JSON.parse(buffer.subarray(colon + 1, colon + 1 + length));
      buffer = buffer.subarray(colon + 1 + length);
      if (!Array.isArray(msg)) continue;
      const p = pending.get(msg[1]);
      if (p) {
        pending.delete(msg[1]);
        clearTimeout(p.timer);
        msg[2]
          ? p.reject(new Error(JSON.stringify(msg[2])))
          : p.resolve(msg[3]);
      }
    }
  });
  socket.on("error", () => {});
  function command(name, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++seq,
        payload = JSON.stringify([0, id, name, params]);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Marionette timeout: ${name}`));
      }, 20000);
      pending.set(id, { resolve, reject, timer });
      socket.write(`${Buffer.byteLength(payload)}:${payload}`);
    });
  }
  const session = await command("WebDriver:NewSession", {
    acceptInsecureCerts: true,
  });
  console.log(
    `Firefox/Zen ${session.capabilities.browserVersion}; fixture certificate override: ${session.capabilities.acceptInsecureCerts}`,
  );
  await command("Addon:Install", { path: extension, temporary: true });
  await command("Marionette:SetContext", { value: "chrome" });
  const uuid = (
    await command("WebDriver:ExecuteScript", {
      script:
        'return WebExtensionPolicy.getByID("persistent-highlighter@local").mozExtensionHostname;',
      args: [],
      sandbox: "default",
    })
  ).value;
  await command("Marionette:SetContext", { value: "content" });
  await command("WebDriver:Navigate", {
    url: `moz-extension://${uuid}/transfer.html`,
  });
  async function evaluate(expression) {
    const result = await command("WebDriver:ExecuteAsyncScript", {
      script: `const done=arguments[arguments.length-1]; Promise.resolve(${expression}).then(value=>done({value}),error=>done({error:String(error)}));`,
      args: [],
      sandbox: null,
      scriptTimeout: 18000,
    });
    const value = result.value;
    if (value.error) throw new Error(value.error);
    return value.value;
  }
  return {
    command,
    child,
    evaluate,
    send: (msg) =>
      evaluate(`browser.runtime.sendMessage(${JSON.stringify(msg)})`),
    close() {
      socket.destroy();
      child.kill();
    },
  };
}

let zen;
let recallRegistration;
try {
  const recallAssets = process.argv
    .find((value) => value.startsWith("--recall-assets="))
    ?.slice("--recall-assets=".length);
  let extension = resolve("dist");
  if (recallAssets) {
    extension = join(work, "extension");
    await cp(resolve("dist"), extension, { recursive: true });
    const manifest = JSON.parse(
      await readFile(join(extension, "manifest.json"), "utf8"),
    );
    // Native permission UI is tested separately; pregrant only in this fixture.
    manifest.permissions.push("nativeMessaging");
    manifest.optional_permissions = manifest.optional_permissions.filter(
      (p) => p !== "nativeMessaging",
    );
    if (!manifest.optional_permissions.length)
      delete manifest.optional_permissions;
    await writeFile(join(extension, "manifest.json"), JSON.stringify(manifest));
    const host = `com.glint.test_${randomUUID().replaceAll("-", "")}`;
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
    const support = join(work, "support");
    execFileSync(
      resolve("build/native/Glint for Mac.app/Contents/MacOS/GlintSetup"),
      [
        "--install-recall",
        `--support-root=${support}`,
        `--assets-root=${recallAssets}`,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const hosts = join(
      homedir(),
      "Library/Application Support/Mozilla/NativeMessagingHosts",
    );
    await mkdir(hosts, { recursive: true });
    const registration = join(hosts, `${host}.json`);
    // Unique temporary test registration, never overwriting installed Glint.
    await writeFile(
      registration,
      JSON.stringify({
        name: host,
        description: "Disposable Glint recall test",
        type: "stdio",
        path: join(support, "GlintRecall/glint-recall"),
        allowed_extensions: ["persistent-highlighter@local"],
      }),
      { flag: "wx", mode: 0o600 },
    );
    recallRegistration = registration;
  }
  zen = await firefox(extension);
  const control = (await zen.command("WebDriver:GetWindowHandle")).value;
  const source = (await zen.command("WebDriver:NewWindow", { type: "tab" }))
    .handle;
  const switchTo = (handle) =>
    zen.command("WebDriver:SwitchToWindow", { handle });
  await switchTo(source);
  await zen.command("WebDriver:Navigate", { url: sourceURL });
  await zen.evaluate(
    `(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('p'));getSelection().removeAllRanges();getSelection().addRange(r);})()`,
  );
  await switchTo(control);
  const tab = await zen.evaluate(
    `(async()=> (await browser.tabs.query({})).find(t=>t.url===${JSON.stringify(sourceURL)}).id)()`,
  );
  const toPage = (msg) =>
    zen.evaluate(`browser.tabs.sendMessage(${tab},${JSON.stringify(msg)})`);
  await until(async () => {
    try {
      return await toPage({ type: "context" });
    } catch {
      return false;
    }
  });
  await toPage({ type: "highlight" });
  const backup = await until(async () => {
    const r = await zen.send({ type: "export" });
    return r.backup?.annotations.length ? r.backup : false;
  });
  const original = backup.annotations[0];
  assert.equal(original.anchor.exact, "Hello world. A saved passage.");
  const sidebarURL = await zen.evaluate(
    `browser.runtime.getURL('sidebar.html')`,
  );
  const searchWindow = (
    await zen.command("WebDriver:NewWindow", { type: "tab" })
  ).handle;
  await switchTo(searchWindow);
  await zen.command("WebDriver:Navigate", { url: sidebarURL });
  await zen.evaluate(
    `(()=>{const input=document.querySelector('#highlight-search');input.value='saved passage';input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await until(
    async () =>
      (await zen.evaluate(
        `document.querySelectorAll('.search-result').length`,
      )) === 1,
  );
  assert.match(
    await zen.evaluate(
      `document.querySelector('.search-result .quote').textContent`,
    ),
    /A saved passage/,
  );
  await zen.evaluate(
    `(()=>{const input=document.querySelector('#highlight-search');input.value='savd passge';input.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
  await until(
    async () =>
      (await zen.evaluate(
        `document.querySelector('.search-result-match')?.textContent`,
      )) === "Close spelling match",
  );
  console.log("PASS: Firefox sidebar exact and typo-tolerant search.");
  await switchTo(control);
  assert.equal(
    (
      await zen.send({
        type: "delete",
        conversation: original.conversation,
        id: original.id,
      })
    ).ok,
    true,
  );
  const saved = {
    ...original,
    id: "legacy-message",
    scope: "message",
    messageId: "missing-id",
    color: "teal",
    anchor: {
      exact: "A saved passage.",
      prefix: "Hello\n\nworld. ",
      suffix: "",
      start: 999,
      end: 1015,
    },
  };
  assert.equal(
    (
      await zen.send({
        type: "save",
        conversation: saved.conversation,
        annotation: saved,
      })
    ).ok,
    true,
  );
  assert.equal((await toPage({ type: "scroll", id: saved.id })).ok, true);
  await switchTo(source);
  assert.equal(
    await zen.evaluate(
      `getComputedStyle(document.querySelector('p'),'::highlight(ph-teal)').backgroundColor`,
    ),
    "rgb(0, 189, 176)",
  );
  await zen.command("WebDriver:Refresh");
  await switchTo(control);
  await until(async () => {
    try {
      return (await toPage({ type: "scroll", id: saved.id })).ok;
    } catch {
      return false;
    }
  });
  await switchTo(source);
  await zen.evaluate(
    `document.body.append(document.querySelector('p').cloneNode(true))`,
  );
  await switchTo(control);
  assert.match(
    (await toPage({ type: "scroll", id: saved.id })).reason,
    /Multiple passages/,
  );
  await switchTo(source);
  await zen.evaluate(`document.querySelectorAll('p')[1].remove()`);
  await switchTo(control);
  assert.equal((await toPage({ type: "scroll", id: saved.id })).ok, true);
  assert.equal(
    (
      await zen.send({
        type: "update",
        conversation: saved.conversation,
        id: saved.id,
        color: "blue",
        note: "Firefox verified",
      })
    ).ok,
    true,
  );
  assert.equal((await toPage({ type: "scroll", id: saved.id })).ok, true);
  const updated = (await zen.send({ type: "export" })).backup.annotations[0];
  assert.equal(updated.color, "blue");
  assert.equal(updated.note, "Firefox verified");
  assert.deepEqual(updated.anchor, saved.anchor);
  assert.equal(updated.messageId, saved.messageId);
  assert.equal(
    (
      await zen.send({
        type: "delete",
        conversation: saved.conversation,
        id: saved.id,
      })
    ).ok,
    true,
  );
  assert.equal((await toPage({ type: "scroll", id: saved.id })).ok, false);
  console.log(
    "PASS: Firefox installed highlighting, missing-ID restoration, teal styling, reload, ambiguity, recolour/note, unchanged anchors and deletion.",
  );

  await switchTo(source);
  await zen.command("WebDriver:Navigate", { url: fileURL });
  await switchTo(control);
  await until(async () => {
    try {
      return (
        (await toPage({ type: "context" })).conversation ===
        "chatgpt:conversation:firefox-files"
      );
    } catch {
      return false;
    }
  });
  await switchTo(source);
  await zen.evaluate(
    `(()=>{const r=document.createRange(); const n=document.querySelector('[role="tabpanel"] p').firstChild;r.setStart(n,8);r.setEnd(n,24);getSelection().removeAllRanges();getSelection().addRange(r);})()`,
  );
  await switchTo(control);
  await toPage({ type: "highlight" });
  const documentRow = await until(async () =>
    (await zen.send({ type: "export" })).backup.annotations.find(
      (a) => a.scope === "document",
    ),
  );
  assert.equal(documentRow.source.key, fileKey);
  assert.equal((await toPage({ type: "scroll", id: documentRow.id })).ok, true);
  await switchTo(source);
  await zen.evaluate(`document.querySelector('aside').remove()`);
  await switchTo(control);
  await until(
    async () =>
      (await toPage({ type: "context" })).sourceStatuses[documentRow.id] ===
      "closed",
  );
  assert.equal(
    (await toPage({ type: "scroll", id: documentRow.id })).ok,
    false,
  );
  await switchTo(source);
  await zen.evaluate(
    `document.body.insertAdjacentHTML('beforeend',${JSON.stringify(panelHTML.replace("message-a", "message-b"))})`,
  );
  await switchTo(control);
  assert.equal(
    (await toPage({ type: "scroll", id: documentRow.id })).ok,
    false,
  );
  await switchTo(source);
  await zen.command("WebDriver:Refresh");
  await switchTo(control);
  await until(async () => {
    try {
      return (await toPage({ type: "scroll", id: documentRow.id })).ok;
    } catch {
      return false;
    }
  });
  const pdfKey = fileKey.replace("2:notes.md", "3:notes.pdf");
  await switchTo(source);
  await zen.evaluate(
    `(()=>{const p=document.querySelector('[role="tabpanel"]');p.dataset.tabId=${JSON.stringify(pdfKey)};p.innerHTML='<div class="page"><canvas></canvas><div class="textLayer"><span>Before. A quoted passage. After.</span></div></div>';const n=p.querySelector('span').firstChild;const r=document.createRange();r.setStart(n,8);r.setEnd(n,24);getSelection().removeAllRanges();getSelection().addRange(r);})()`,
  );
  await switchTo(control);
  await toPage({ type: "highlight" });
  const pdfRow = await until(async () =>
    (await zen.send({ type: "export" })).backup.annotations.find(
      (a) => a.source?.key === pdfKey,
    ),
  );
  assert.equal((await toPage({ type: "scroll", id: pdfRow.id })).ok, true);
  assert.equal(
    (await toPage({ type: "scroll", id: documentRow.id })).ok,
    false,
  );
  await switchTo(source);
  assert.equal(
    await zen.evaluate(
      `getComputedStyle(document.querySelector('.textLayer span'),'::highlight(ph-yellow)').color`,
    ),
    "rgba(0, 0, 0, 0)",
  );
  await zen.evaluate(`document.querySelector('aside').remove()`);
  await switchTo(control);
  assert.equal((await toPage({ type: "scroll", id: pdfRow.id })).ok, false);
  const exported = (await zen.send({ type: "export" })).backup;
  assert.equal(exported.version, 4);
  assert.equal(
    exported.annotations.find((a) => a.id === documentRow.id).source.key,
    fileKey,
  );
  for (const row of [documentRow, pdfRow])
    assert.equal(
      (
        await zen.send({
          type: "delete",
          conversation: row.conversation,
          id: row.id,
        })
      ).ok,
      true,
    );
  console.log(
    "PASS: installed Firefox Markdown/PDF source isolation, same-quote copies, same-name files, reload, PDF transparency and version 4 export.",
  );
  if (recallAssets) {
    const shortContext = process.argv.includes("--short-context");
    const expressionLearning = process.argv.includes("--expression");
    const passage = expressionLearning ? "a piece of cake" : shortContext
      ? "needle or take a jab at"
      : "The visitor pass is valid for seven days. It can be extended once, but an extension requires approval from the reception desk.";
    const context = {
      before: "For example, instead of:",
      after:
        "He was trying to provoke me with those comments.ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
      capturedAt: Date.now(),
      method: "provider",
      status: "complete",
      truncated: [],
    };
    if (expressionLearning) context.after = "This task is very easy to do. এই কাজটি খুব সহজ।";
    await switchTo(source);
    await zen.evaluate(
      `document.body.insertAdjacentHTML('beforeend', '<p>'+${JSON.stringify(passage)}+'</p>')`,
    );
    await switchTo(control);
    const row = {
      id: "zen-recall",
      conversation: "chatgpt:conversation:firefox-files",
      provider: "chatgpt",
      scope: "conversation",
      messageId: null,
      anchor: {
        exact: passage,
        prefix: "",
        suffix: "",
        start: 0,
        end: passage.length,
      },
      color: "green",
      note: "Keep my note",
      url: fileURL,
      title: "English recall fixture",
      createdAt: Date.now(),
      ...(expressionLearning ? { context } : {}),
    };
    assert.equal(
      (
        await zen.send({
          type: "save",
          conversation: row.conversation,
          annotation: row,
        })
      ).ok,
      true,
    );
    const target = await zen.evaluate(
      `(async()=> (await browser.tabs.query({})).find(t=>t.url===${JSON.stringify(fileURL)}).id)()`,
    );
    const uuid = await zen.evaluate("new URL(location.href).host");
    await zen.command("WebDriver:Navigate", {
      url: `moz-extension://${uuid}/sidebar.html?tab=${target}&edit=${row.id}`,
    });
    await until(() =>
      zen.evaluate(
        '!!document.querySelector(".local-recall") && !document.querySelector(".local-recall button").disabled',
      ),
    );
    if (shortContext && !expressionLearning) {
      const refused = await zen.send({
        type: "recall-source",
        conversation: row.conversation,
        id: row.id,
      });
      assert.equal(refused.ok, false);
      assert.match(refused.error, /saved English before\/after context/);
      assert.equal(
        (
          await zen.send({
            type: "update",
            conversation: row.conversation,
            id: row.id,
            context,
          })
        ).ok,
        true,
      );
      await zen.evaluate('document.querySelector(".saved-context").open=true');
      await until(() =>
        zen.evaluate(
          'document.querySelector(".context-body").textContent.includes("He was trying to provoke me")',
        ),
      );
    }
    const button = (text) =>
      `[...document.querySelectorAll(".local-recall button")].find(b=>b.textContent===${JSON.stringify(text)})`;
    await zen.evaluate('document.querySelector(".local-recall").open=true');
    await zen.evaluate(`${button("Enable local recall")}.click()`);
    await until(() =>
      zen.evaluate(
        'document.querySelector(".local-recall .recall-status").textContent.startsWith("Ready.")',
      ),
    );
    console.log("Firefox native recall enabled.");
    if (expressionLearning) await zen.evaluate(`(()=>{const select=document.querySelector('[aria-label="Exercise"]');select.value='meaning';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
    const started = Date.now();
    await zen.evaluate(`${button("Generate recall draft")}.click()`);
    await until(async () => {
      const state = await zen.evaluate('({ready: !document.querySelector(".recall-proposal").hidden, status: document.querySelector(".local-recall .recall-status").textContent})');
      if (state.ready) return true;
      const status = state.status;
      if (!status.startsWith("Generating")) throw new Error(status);
    }, 40000);
    const durationMs = Date.now() - started;
    assert.equal(
      await zen.evaluate(
        'document.querySelector(".review-field textarea").value',
      ),
      "",
    );
    if (!expressionLearning) assert.equal(
      await zen.evaluate(
        'document.querySelector(".recall-source-answer").textContent',
      ),
      passage,
    );
    const expectedAnswer = expressionLearning ? await zen.evaluate('document.querySelector(".recall-draft-answer").value') : passage;
    if (expressionLearning) assert.match(await zen.evaluate('document.querySelector(".recall-expression-source").textContent'), /এই কাজটি/);
    await zen.evaluate(`${button("Accept draft")}.click()`);
    await until(() =>
      zen.evaluate(
        'document.querySelector(".local-recall .recall-status").textContent.startsWith("Accepted")',
      ),
    );
    assert.equal(
      await zen.evaluate(
        'document.querySelector(".review-toggle input").checked',
      ),
      false,
    );
    await zen.evaluate('document.querySelector(".save-note").click()');
    const saved = await until(async () => {
      const r = await zen.evaluate(
        `(async()=> (await browser.storage.local.get(${JSON.stringify("annotations:" + row.conversation)}))[${JSON.stringify("annotations:" + row.conversation)}].find(r=>r.id===${JSON.stringify(row.id)}))()`,
      );
      return r.review?.generated && r;
    });
    assert.equal(saved.anchor.exact, passage);
    assert.equal(saved.note, "Keep my note");
    assert.equal(saved.review.answer, expectedAnswer);
    assert.equal(saved.review.enabled, false);
    if (!expressionLearning) assert.match(saved.review.question, /\[blank\]/);
    if (expressionLearning) {
      assert.match(saved.review.generated.model, /expression-v1$/);
      assert.equal(saved.context.after, context.after);
      assert.match(saved.review.answer, /cake/);
    }
    if (shortContext && !expressionLearning) {
      assert.match(saved.review.question, /He was trying to provoke me/);
      assert.doesNotMatch(saved.review.question, /[\p{Script=Bengali}]/u);
      assert.equal(saved.context.after, context.after);
    }
    await zen.evaluate(`${button("Disable local recall")}.click()`);
    await until(() =>
      zen.evaluate(
        `${button("Enable local recall")}.textContent==='Enable local recall'`,
      ),
    );
    await writeFile(
      join(work, "recall-acceptance.json"),
      JSON.stringify({ durationMs, saved }, null, 2),
    );
    console.log(
      `PASS: installed Firefox real native model, source-exact preview, Accept/Save, preserved notes/anchors and review opt-in, disable (${durationMs} ms). Permission pregranted only in fixture.`,
    );
  }
  if (process.argv.includes("--study-sheets")) {
    const bankText = "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model";
    const bank = { id: "study-sheet-smoke", conversation: "chatgpt:conversation:firefox-files", provider: "chatgpt", scope: "conversation", messageId: null, url: fileURL, title: "Study sheet fixture", note: "Preserved note", color: "green", createdAt: Date.now(), anchor: { exact: bankText, prefix: "", suffix: "", start: 0, end: bankText.length } };
    assert.equal((await zen.send({type:"save",conversation:bank.conversation,annotation:bank})).ok,true);
    const target = await zen.evaluate(`(async()=> (await browser.tabs.query({})).find(t=>t.url===${JSON.stringify(fileURL)}).id)()`);
    const uuid = await zen.evaluate("new URL(location.href).host");
    await zen.command("WebDriver:Navigate", { url: `moz-extension://${uuid}/sidebar.html?tab=${target}&edit=${bank.id}` });
    await until(()=>zen.evaluate("!!document.querySelector('.learning-editor')"));
    assert.equal(await zen.evaluate("document.querySelector('.learning-editor').closest('[role=tabpanel]').hidden"), true);
    assert.equal(await zen.evaluate("document.querySelector('.review-editor').contains(document.querySelector('.learning-editor'))"), false);
    await zen.evaluate("document.querySelector('[role=tab][data-section=english]').click()");
    const studyClick = text => zen.evaluate(`[...document.querySelectorAll('.learning-editor button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`);
    await studyClick("Build study sheet");
    await until(()=>zen.evaluate("document.querySelectorAll('.learning-entry').length===3"));
    await zen.evaluate(`(()=>{const input=document.querySelector('[aria-label="Usage notes 2"]');input.value='Keep Firefox note';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await studyClick("Enable selected cards for review"); await studyClick("Save study sheet");
    const bankKey = `annotations:${bank.conversation}`;
    const savedBank = async()=> zen.evaluate(`(async()=> (await browser.storage.local.get(${JSON.stringify(bankKey)}))[${JSON.stringify(bankKey)}].find(row=>row.id===${JSON.stringify(bank.id)}))()`);
    await until(async()=> (await savedBank()).learningSheet?.entries.length===3);
    const sheet = (await savedBank()).learningSheet;
    assert.equal(sheet.entries.every(entry=>entry.card.enabled),true);
    await studyClick("Rebuild study sheet");
    await until(()=>zen.evaluate("!![...document.querySelectorAll('button')].find(button=>button.textContent==='Apply approved changes')"));
    await studyClick("Apply approved changes"); await studyClick("Save study sheet");
    await until(async()=> (await savedBank()).learningSheet.updatedAt>sheet.updatedAt);
    assert.equal((await savedBank()).learningSheet.entries[1].notes,"Keep Firefox note");
    assert.deepEqual((await savedBank()).learningSheet.entries.map(entry=>entry.card.id),sheet.entries.map(entry=>entry.card.id));
    assert.equal((await savedBank()).note,"Preserved note");
    assert.match(await zen.evaluate("document.querySelector('.learning-summary-state').textContent"), /3 expressions/);
    if (process.argv.includes("--external")) {
      // Authored responses exercise the transport/editor, not AI teaching quality.
      await zen.evaluate("document.querySelector('.learning-exchange').open=true");
      await studyClick("Copy request");
      await until(()=>zen.evaluate("document.querySelector('[aria-label=\"Learning request to copy\"]').value.includes('SOURCE JSON:')"));
      await until(()=>zen.evaluate("document.querySelector('.exchange-step:not([hidden])').dataset.step==='2'||!document.querySelector('.exchange-request').nextElementSibling.hidden"));
      if (await zen.evaluate("document.querySelector('.exchange-step:not([hidden])').dataset.step==='1'"))
        await studyClick("I've copied the request");
      const request = await zen.evaluate("JSON.parse(document.querySelector('[aria-label=\"Learning request to copy\"]').value.split('SOURCE JSON:\\n')[1])");
      const response = JSON.stringify({version:1,requestId:request.requestId,sourceRevision:request.sourceRevision,sheetRevision:request.sheetRevision,
        entries:request.existingEntries.map((entry,index)=>({entryId:entry.entryId,expression:entry.expression,occurrence:0,
          englishMeaning:["What tasks are still unfinished","Make a feature function correctly","A small model that uses few computing resources"][index],
          banglaMeaning:"",example:["What remains to be done before we leave?","I need to get a feature working before Friday.","We used a lightweight model for the app."][index],notes:""}))});
      await zen.evaluate(`(()=>{const input=document.querySelector('[aria-label="Assistant reply"]');input.value=${JSON.stringify(response)};input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
      const draftKey = `glint-editor-draft:${JSON.stringify([bank.conversation,bank.id])}`;
      await until(()=>zen.evaluate(`(async()=> (await browser.storage.local.get(${JSON.stringify(draftKey)}))[${JSON.stringify(draftKey)}]?.learningExchange?.response===${JSON.stringify(response)})()`));
      const sidebarURL = await zen.evaluate("location.href");
      await zen.command("WebDriver:Navigate", {url:sidebarURL});
      await until(()=>zen.evaluate("!!document.querySelector('.learning-exchange')"));
      await zen.evaluate("(()=>{document.querySelector('[role=tab][data-section=english]').click();document.querySelector('.learning-exchange').open=true})()");
      await until(()=>zen.evaluate(`document.querySelector('[aria-label="Assistant reply"]').value===${JSON.stringify(response)}`));
      await studyClick("Review suggestions");
      await until(()=>zen.evaluate("document.querySelectorAll('.learning-proposal').length===3"));
      assert.equal(await zen.evaluate("document.querySelectorAll('.learning-proposal input:checked').length"),0);
      await zen.evaluate("document.querySelectorAll('.learning-proposal input').forEach(input=>{input.checked=true;input.dispatchEvent(new Event('change'))})");
      await studyClick("Add approved suggestions to sheet");
      await until(()=>zen.evaluate("document.querySelector('[aria-label=\"English meaning 2\"]').value==='Make a feature function correctly'"));
      await studyClick("Save study sheet");
      await until(async()=> (await savedBank()).learningSheet.entries[1].englishMeaning==='Make a feature function correctly');
      const enriched = (await savedBank()).learningSheet;
      assert.deepEqual(enriched.entries.map(entry=>entry.card.id),sheet.entries.map(entry=>entry.card.id));
      assert.equal(enriched.entries[1].notes,"Keep Firefox note");
      assert.equal(enriched.entries.every(entry=>entry.card.enabled),true);
      assert.equal(enriched.entries[1].provenance.englishMeaning.model,"External AI (unverified)");
      assert.equal(enriched.entries[1].provenance.banglaMeaning.kind,"source");
      assert.equal((await savedBank()).anchor.exact,bankText);
      console.log("PASS: Firefox external request/response survives reopening, enriches all three cards with field approval and keeps source meanings, IDs and notes. Authored fixture; no hosted quality claim.");
    }
    await zen.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Review').click()");
    await until(()=>zen.evaluate("![...document.querySelectorAll('button')].find(button=>button.textContent==='Review up to 5 due highlights').disabled"));
    await zen.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Review up to 5 due highlights').click()");
    await until(()=>zen.evaluate("!!document.querySelector('.recall-question')"));
    assert.match(await zen.evaluate("document.querySelector('.recall-question').textContent"),/আর কী কী/);
    await zen.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Reveal passage and answer').click()");
    await until(()=>zen.evaluate("document.querySelector('.review-session button').hidden"));
    await zen.evaluate("[...document.querySelectorAll('button')].find(button=>button.textContent==='Remembered').click()");
    await until(()=>zen.evaluate("document.querySelector('.recall-question').textContent.includes('feature-টাকে')"));
    await zen.command("WebDriver:Navigate", { url: `moz-extension://${uuid}/transfer.html` });
    assert.equal((await zen.send({type:'export'})).backup.version,6);
    console.log("PASS: installed Firefox combined sheet, three cards, source/notes/IDs preserved on rebuild, independent review and format 6 export.");
  }
  if (process.argv.includes("--editor")) {
    const target = await zen.evaluate(`(async()=> (await browser.tabs.create({url:${JSON.stringify(sourceURL)}})).id)()`);
    const uuid = await zen.evaluate("new URL(location.href).host");
    await zen.command("WebDriver:Navigate", {url:`moz-extension://${uuid}/sidebar.html?tab=${target}`});
    await until(()=>zen.evaluate("!!document.querySelector('.highlight-filters')"));
    await runEditorSmoke({
      evaluate: zen.evaluate,
      copyRequest: async (card) => {
        const target = await zen.command("WebDriver:ExecuteScript", {
          script: `return [...${card}.querySelectorAll('button')].find(button=>button.textContent==='Copy request');`,
          args: [], sandbox: null,
        });
        await zen.command("WebDriver:ElementClick", { id: target.value["element-6066-11e4-a52e-4f735466cecf"] });
      },
      row: { id:"editor-base", conversation:`web:${sourceURL}`, provider:"web", scope:"page", messageId:null, url:sourceURL, title:"Restoration fixture", note:"", color:"yellow", createdAt:Date.now(), anchor:{exact:"Hello world. A saved passage.",prefix:"",suffix:"",start:0,end:28} },
    });
  }
  console.log("Isolated profile:", work);
} catch (error) {
  if (zen)
    console.error(
      await zen
        .evaluate("document.body.innerText")
        .catch(() => "No page diagnostics"),
    );
  throw error;
} finally {
  if (recallRegistration) await unlink(recallRegistration).catch(() => {});
  zen?.close();
  for (const child of children) child.kill();
  server.close();
  fileServer.close();
}
