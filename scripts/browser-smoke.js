// Installed-extension smoke test in an isolated Chromium profile. No personal browser data is read.
// Usage: node scripts/browser-smoke.js /path/to/chromium
import assert from "node:assert/strict";
import { runEditorSmoke } from "./editor-smoke-checks.js";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const executable = process.argv[2];
if (!executable)
  throw new Error("Pass a Chromium executable that supports --load-extension.");
const work = await mkdtemp(join(tmpdir(), "glint-browser-smoke-"));
const downloads = join(work, "downloads");
await mkdir(downloads);
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    "<!doctype html><title>Glint smoke test</title><p>Hello world. A saved passage.</p>",
  );
});
await new Promise((resolve, reject) => {
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
});
const url = `http://127.0.0.1:${server.address().port}/`;
const extension = resolve("dist-chromium");
const child = spawn(
  executable,
  [
    "--headless=new",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${join(work, "profile")}`,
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
child.stderr.on("data", (chunk) => {
  errors = (errors + chunk).slice(-5000);
});
const pending = new Map();
let fileFixture = "";
child.stdio[4].on("data", (chunk) => {
  buffer += chunk.toString();
  let end;
  while ((end = buffer.indexOf("\0")) !== -1) {
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    const request = pending.get(message.id);
    if (message.method === "Fetch.requestPaused") {
      void command(
        "Fetch.fulfillRequest",
        {
          requestId: message.params.requestId,
          responseCode: 200,
          responseHeaders: [
            { name: "Content-Type", value: "text/html; charset=utf-8" },
          ],
          body: Buffer.from(fileFixture).toString("base64"),
        },
        message.sessionId,
      ).catch((error) => {
        errors += error.message;
      });
    }
    if (request) {
      pending.delete(message.id);
      message.error
        ? request.reject(new Error(JSON.stringify(message.error)))
        : request.resolve(message.result);
    }
  }
});
function command(method, params = {}, sessionId) {
  const callSite = new Error(method);
  return new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timed out: ${method}\n${errors}`));
    }, 10000);
    pending.set(id, {
      resolve: (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      reject: (error) => {
        clearTimeout(timer);
        error.stack += `\n${callSite.stack}`;
        reject(error);
      },
    });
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
    { expression, awaitPromise: true, returnByValue: true },
    session,
  );
  if (result.exceptionDetails)
    throw new Error(JSON.stringify(result.exceptionDetails));
  return result.result.value;
}
async function until(check) {
  for (let i = 0; i < 60; i++) {
    const result = await check();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("Browser check did not complete.");
}
async function page(url) {
  const { targetId } = await command("Target.createTarget", { url });
  const { sessionId } = await command("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  await until(async () => {
    try {
      return await evaluate(
        sessionId,
        `location.href === ${JSON.stringify(url)} && document.readyState === "complete"`,
      );
    } catch (error) {
      // A newly attached target may still be replacing its initial context.
      if (
        /Cannot find context|Execution context was destroyed/.test(
          error.message,
        )
      )
        return false;
      throw error;
    }
  });
  return sessionId;
}
try {
  const version = await command("Browser.getVersion");
  console.log(`Browser: ${version.product}`);
  const worker = await until(async () =>
    (await command("Target.getTargets")).targetInfos.find(
      (t) => t.type === "service_worker" && t.url.endsWith("/background.js"),
    ),
  );
  const id = new URL(worker.url).host;
  await command("Browser.setDownloadBehavior", {
    behavior: "allow",
    downloadPath: downloads,
  });
  const source = await page(url);
  const transfer = await page(`chrome-extension://${id}/transfer.html`);
  const send = (msg) =>
    evaluate(transfer, `chrome.runtime.sendMessage(${JSON.stringify(msg)})`);
  const tabId = await evaluate(
    transfer,
    `(async () => (await chrome.tabs.query({})).find(t => t.url === ${JSON.stringify(url)}).id)()`,
  );
  const toPage = (message) =>
    evaluate(
      transfer,
      `chrome.tabs.sendMessage(${tabId}, ${JSON.stringify(message)})`,
    );
  const context = await until(async () => {
    try {
      return await toPage({ type: "context" });
    } catch {
      return false;
    }
  });
  assert.equal(context.supported, true);
  await evaluate(
    source,
    `(() => { const range = document.createRange(); range.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(range); })()`,
  );
  if (process.env.GLINT_SEARCH_ONLY === "1") {
    await toPage({ type: "highlight" });
    const saved = await until(async () => {
      const backup = (await send({ type: "export" })).backup;
      return backup.annotations?.[0] || false;
    });
    const note = "The total is the sum of these amounts.";
    assert.equal(
      (
        await send({
          type: "update",
          conversation: saved.conversation,
          id: saved.id,
          note,
        })
      ).ok,
      true,
    );
    const sidebar = await page(`chrome-extension://${id}/sidebar.html`);
    await command(
      "Emulation.setDeviceMetricsOverride",
      { width: 400, height: 900, deviceScaleFactor: 1, mobile: false },
      sidebar,
    );
    const search = async (query) => {
      await evaluate(
        sidebar,
        `(() => { const input = document.querySelector('#highlight-search'); input.value = ${JSON.stringify(query)}; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelectorAll('.search-result').length === 1 && document.querySelector('.search-result .editor')?.textContent.includes('Edit highlight')`,
        ),
      );
    };
    await search("Total sum of");
    await search("totl smu");
    assert.equal(
      await evaluate(
        sidebar,
        `document.querySelector('.search-result-match')?.textContent`,
      ),
      "Close spelling match",
    );
    const screenshot = await command("Page.captureScreenshot", {}, sidebar);
    await writeFile(
      join(work, "search-fuzzy.png"),
      Buffer.from(screenshot.data, "base64"),
    );
    console.log(
      "PASS: installed Chromium sidebar phrase and typo-tolerant search.",
    );
    console.log(`Isolated test profile and screenshot: ${work}`);
  } else {
    if (process.env.GLINT_TOOLBOX_VISUAL === "1")
      await evaluate(
        transfer,
        `chrome.storage.local.set({ 'saved-custom-colors-v1': ['#ffb3b3', '#b6e8c6', '#c0a4ea', '#14d8c8', '#f7ce8d', '#ff4757', '#bfe3ff'] })`,
      );
    // Bring the page forward before pointer input; newer Chromium versions
    // otherwise blur the toolbox while activating its previously background tab.
    await command("Page.bringToFront", {}, source);
    // Drag the real installed toolbox through its closed shadow root using CDP.
    await evaluate(
      source,
      `document.querySelector('p').dispatchEvent(new MouseEvent('mouseup', {bubbles:true}))`,
    );
    if (process.env.GLINT_TOOLBOX_VISUAL === "1") {
      await command(
        "Emulation.setDeviceMetricsOverride",
        { width: 480, height: 320, deviceScaleFactor: 1, mobile: false },
        source,
      );
      await command("DOM.enable", {}, source);
      const nodes = async () =>
        (
          await command(
            "DOM.getFlattenedDocument",
            { depth: -1, pierce: true },
            source,
          )
        ).nodes;
      await until(async () =>
        (await nodes()).some((node) =>
          node.attributes?.includes("custom-toggle"),
        ),
      );
      // Saved colours replace the rarely used presets after yellow.
      await until(async () =>
        (await nodes()).some(
          (node) =>
            node.attributes?.includes("swatch") &&
            node.attributes?.includes("#ffb3b3"),
        ),
      );
      const compact = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-compact.png"),
        Buffer.from(compact.data, "base64"),
      );
      const more = (await nodes()).find((node) =>
        node.attributes?.includes("custom-toggle"),
      );
      const { frameTree } = await command("Page.getFrameTree", {}, source);
      const { executionContextId } = await command(
        "Page.createIsolatedWorld",
        { frameId: frameTree.frame.id, worldName: "glint-toolbox-visual" },
        source,
      );
      const { object } = await command(
        "DOM.resolveNode",
        { nodeId: more.nodeId, executionContextId },
        source,
      );
      await command(
        "Runtime.callFunctionOn",
        {
          objectId: object.objectId,
          functionDeclaration: "function(){this.click()}",
        },
        source,
      );
      await command(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        source,
      );
      // Many saved colours must wrap rather than widen the toolbox.
      await until(async () =>
        (await nodes()).some((node) =>
          node.attributes?.includes("delete-saved-colour"),
        ),
      );
      const snapshot = await nodes();
      const byClass = (name) =>
        snapshot.find(
          (node) =>
            node.attributes?.[node.attributes.indexOf("class") + 1] === name,
        );
      const right = async (node) => {
        const { model } = await command(
          "DOM.getBoxModel",
          { nodeId: node.nodeId },
          source,
        );
        return model.border[2];
      };
      // The toolbar stretches with the panel, so compare against its last
      // control: the panel may only extend past it by its own padding.
      const slack =
        (await right(byClass("palette"))) -
        (await right(byClass("custom-toggle")));
      assert.ok(
        slack <= 16,
        `Saved colours widened the toolbox by ${slack}px beyond its toolbar`,
      );
      const expanded = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-expanded-dark.png"),
        Buffer.from(expanded.data, "base64"),
      );
      const inToolbox = (body) =>
        command(
          "Runtime.callFunctionOn",
          {
            objectId: object.objectId,
            functionDeclaration: `function(){const root=this.getRootNode();${body}}`,
            returnByValue: true,
          },
          source,
        );
      await inToolbox(
        "root.querySelector('.edit-colours').click();root.querySelector('.saved-swatch[data-color=\"#c0a4ea\"]').click();setTimeout(()=>root.querySelector('.saved-swatch[data-color=\"#ff4757\"]').click(),50);",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const managing = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-edit-colours.png"),
        Buffer.from(managing.data, "base64"),
      );
      const bar = await inToolbox(
        "return [...root.querySelectorAll('.toolbar .swatch')].map(b=>b.dataset.color)",
      );
      assert.deepEqual(bar.result.value, ["yellow", "#ffb3b3", "#b6e8c6", "#ff4757"]);
      await inToolbox(
        "root.querySelector('.edit-colours').click();root.querySelector('.add-colour').click();",
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const adding = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-add-colour.png"),
        Buffer.from(adding.data, "base64"),
      );
      const blue = (await nodes()).find((node) => {
        const index = node.attributes?.indexOf("data-color") ?? -1;
        return index >= 0 && node.attributes[index + 1] === "blue";
      });
      assert.ok(blue, "Toolbox has a blue swatch");
      const { object: blueObject } = await command(
        "DOM.resolveNode",
        { nodeId: blue.nodeId, executionContextId },
        source,
      );
      await command(
        "Runtime.callFunctionOn",
        {
          objectId: blueObject.objectId,
          functionDeclaration: "function(){this.click()}",
        },
        source,
      );
      await until(
        async () =>
          (await send({ type: "export" })).backup.annotations?.[0]?.color ===
          "blue",
      );
      await until(() => evaluate(source, `getSelection().isCollapsed`));
      await evaluate(
        source,
        `document.querySelector('p').dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 30, clientY: 25 }))`,
      );
      await new Promise((resolve) => setTimeout(resolve, 250));
      const editing = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-editing.png"),
        Buffer.from(editing.data, "base64"),
      );
      console.log(
        "PASS: installed toolbox compact, expanded, pinning, add-colour and editing visual fixtures.",
      );
      console.log(`Isolated test profile and screenshots: ${work}`);
    } else {
      await command("DOM.enable", {}, source);
      async function toolbox(fn) {
        await command("DOM.getDocument", { depth: -1, pierce: true }, source);
        const { nodes } = await command(
          "DOM.getFlattenedDocument",
          { depth: -1, pierce: true },
          source,
        );
        const handleNode = nodes.find((n) =>
          n.attributes?.includes("drag-handle"),
        );
        assert.ok(handleNode, "Toolbox has a move handle");
        const { frameTree } = await command("Page.getFrameTree", {}, source);
        const { executionContextId } = await command(
          "Page.createIsolatedWorld",
          { frameId: frameTree.frame.id, worldName: "glint-toolbox-smoke" },
          source,
        );
        const { object } = await command(
          "DOM.resolveNode",
          { nodeId: handleNode.nodeId, executionContextId },
          source,
        );
        const result = await command(
          "Runtime.callFunctionOn",
          {
            objectId: object.objectId,
            functionDeclaration: fn,
            returnByValue: true,
          },
          source,
        );
        if (result.exceptionDetails)
          throw new Error(JSON.stringify(result.exceptionDetails));
        return result.result.value;
      }
      const beforeDrag = await toolbox(
        `function(){const r=this.getBoundingClientRect();const p=this.closest('.palette').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2,left:p.left,top:p.top}}`,
      );
      await command(
        "Input.dispatchMouseEvent",
        {
          type: "mousePressed",
          x: beforeDrag.x,
          y: beforeDrag.y,
          button: "left",
          clickCount: 1,
        },
        source,
      );
      await command(
        "Input.dispatchMouseEvent",
        {
          type: "mouseMoved",
          x: beforeDrag.x + 180,
          y: beforeDrag.y + 130,
          button: "left",
          buttons: 1,
        },
        source,
      );
      await command(
        "Input.dispatchMouseEvent",
        {
          type: "mouseReleased",
          x: beforeDrag.x + 180,
          y: beforeDrag.y + 130,
          button: "left",
          clickCount: 1,
        },
        source,
      );
      const moved = await toolbox(
        `function(){const p=this.closest('.palette');return {left:parseFloat(p.style.left),top:parseFloat(p.style.top),hidden:p.hidden,dragging:this.hasAttribute('data-dragging')}}`,
      );
      assert.equal(
        moved.left,
        beforeDrag.left + 180,
        JSON.stringify({ beforeDrag, moved }),
      );
      assert.equal(moved.top, beforeDrag.top + 130);
      assert.equal(moved.hidden, false);
      assert.equal(moved.dragging, false);
      assert.equal(
        await evaluate(source, "getSelection().toString()"),
        "Hello world. A saved passage.",
      );
      await command(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "light" }] },
        source,
      );
      const toolboxLight = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-light.png"),
        Buffer.from(toolboxLight.data, "base64"),
      );
      await command(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        source,
      );
      await toolbox(
        `function(){this.getRootNode().querySelector('.custom-toggle').click()}`,
      );
      const toolboxDark = await command("Page.captureScreenshot", {}, source);
      await writeFile(
        join(work, "toolbox-dark.png"),
        Buffer.from(toolboxDark.data, "base64"),
      );
      await toolbox(
        `function(){this.getRootNode().querySelector('.custom-toggle').click()}`,
      );
      await command("Emulation.setEmulatedMedia", { features: [] }, source);
      await toolbox(
        `function(){this.focus();this.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));}`,
      );
      assert.equal(
        await toolbox(
          `function(){return parseFloat(this.closest('.palette').style.left)}`,
        ),
        moved.left + 10,
      );
      await toolbox(
        `function(){this.getRootNode().querySelector('.custom-toggle').click()}`,
      );
      assert.equal(
        await toolbox(
          `function(){return parseFloat(this.closest('.palette').style.left)}`,
        ),
        moved.left + 10,
      );
      await toolbox(
        `function(){this.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',shiftKey:true,bubbles:true}));this.getRootNode().querySelector('[data-color="yellow"]').click()}`,
      );

      const backup = await until(async () => {
        const result = await send({ type: "export" });
        return result.backup?.annotations.length ? result.backup : false;
      });
      assert.equal(backup.annotations.length, 1);
      assert.equal(
        backup.annotations[0].anchor.exact,
        "Hello world. A saved passage.",
      );
      const row = backup.annotations[0];
      assert.equal(row.context.status, "missing");
      assert.equal(
        (
          await send({
            type: "update",
            conversation: row.conversation,
            id: row.id,
            color: "#123456",
            note: "Read on iPhone",
          })
        ).ok,
        true,
      );
      await command("Page.reload", {}, source);
      await until(async () => {
        try {
          return (await toPage({ type: "scroll", id: row.id })).ok;
        } catch {
          return false;
        }
      });
      const edited = (await send({ type: "export" })).backup;
      assert.equal(edited.annotations[0].color, "#123456");
      assert.equal(edited.annotations[0].note, "Read on iPhone");
      assert.deepEqual((await send({ type: "saved-colors" })).colors, [
        "#123456",
      ]);
      await until(() =>
        evaluate(
          source,
          `document.querySelector('style[data-ph-ui]')?.textContent.includes('ph-custom-123456')`,
        ),
      );
      const paints = await evaluate(
        source,
        `(() => {
    document.body.style.backgroundColor = 'black';
    document.body.style.color = 'white';
    const paragraph = document.querySelector('p');
    const normal = getComputedStyle(paragraph, '::highlight(ph-custom-123456)').backgroundColor;
    const preset = getComputedStyle(paragraph, '::highlight(ph-yellow)').backgroundColor;
    const ink = getComputedStyle(paragraph, '::highlight(ph-custom-123456)').color;
    const presetInk = getComputedStyle(paragraph, '::highlight(ph-yellow)').color;
    const layer = document.createElement('div'); layer.className = 'textLayer';
    const span = document.createElement('span'); span.textContent = 'PDF fixture';
    layer.append(span); document.body.append(layer);
    const pdf = getComputedStyle(span, '::highlight(ph-custom-123456)').backgroundColor;
    const pdfPreset = getComputedStyle(span, '::highlight(ph-yellow)').backgroundColor;
    const pdfInk = getComputedStyle(span, '::highlight(ph-custom-123456)').color;
    layer.remove();
    return { normal, preset, pdf, pdfPreset, ink, presetInk, pdfInk };
  })()`,
      );
      assert.deepEqual(paints, {
        normal: "rgb(18, 52, 86)",
        preset: "rgb(255, 214, 0)",
        pdf: "rgba(18, 52, 86, 0.4)",
        pdfPreset: "rgba(255, 214, 0, 0.4)",
        ink: "rgb(255, 255, 255)",
        presetInk: "rgb(0, 0, 0)",
        pdfInk: "rgba(0, 0, 0, 0)",
      });
      assert.equal(
        (await send({ type: "delete-saved-color", color: "#123456" })).ok,
        true,
      );
      assert.deepEqual((await send({ type: "saved-colors" })).colors, []);
      assert.equal(
        (await send({ type: "export" })).backup.annotations[0].color,
        "#123456",
      );
      await evaluate(transfer, 'document.getElementById("text").click()');
      const textFile = await until(async () =>
        (await readdir(downloads)).find((name) => name.endsWith(".txt")),
      );
      const text = await readFile(join(downloads, textFile), "utf8");
      assert.ok(text.includes("Read on iPhone"));
      assert.ok(text.includes(row.url));
      assert.ok(text.includes(row.anchor.exact));
      const fixture = join(work, "backup.json");
      await writeFile(
        fixture,
        JSON.stringify({
          ...edited,
          annotations: [...edited.annotations, { ...row, id: "imported-copy" }],
        }),
      );
      const { root } = await command("DOM.getDocument", {}, transfer);
      const { nodeId } = await command(
        "DOM.querySelector",
        { nodeId: root.nodeId, selector: "#import-file" },
        transfer,
      );
      await command(
        "DOM.setFileInputFiles",
        { nodeId, files: [fixture] },
        transfer,
      );
      await until(() =>
        evaluate(transfer, '!document.getElementById("import").disabled'),
      );
      await evaluate(transfer, 'document.getElementById("import").click()');
      await until(() =>
        evaluate(
          transfer,
          'document.getElementById("status").textContent.includes("Imported 1 highlights; skipped 1")',
        ),
      );
      assert.equal(
        (await send({ type: "export" })).backup.annotations.length,
        2,
      );
      assert.equal((await send({ type: "import", backup: edited })).skipped, 1);
      assert.equal(
        (
          await send({
            type: "delete",
            conversation: row.conversation,
            id: row.id,
          })
        ).ok,
        true,
      );
      assert.equal(
        (
          await send({
            type: "delete",
            conversation: row.conversation,
            id: "imported-copy",
          })
        ).ok,
        true,
      );
      assert.equal(
        (await send({ type: "export" })).backup.annotations.length,
        0,
      );
      assert.equal((await toPage({ type: "scroll", id: row.id })).ok, false);
      const oldProjectUrl =
        "https://chatgpt.com/g/g-p-old-name/c/stable-chat-id";
      const newProjectUrl =
        "https://chatgpt.com/g/g-p-new-name/c/stable-chat-id";
      const legacyConversation = `chatgpt:${oldProjectUrl}`;
      const canonicalConversation = "chatgpt:conversation:stable-chat-id";
      const legacy = {
        ...row,
        id: "legacy-url",
        conversation: legacyConversation,
        provider: "chatgpt",
        url: oldProjectUrl,
      };
      delete legacy.originalUrl;
      const legacyData = { [`annotations:${legacyConversation}`]: [legacy] };
      await evaluate(
        transfer,
        `(async () => { await chrome.storage.local.set(${JSON.stringify(legacyData)}); await chrome.storage.local.remove("identity-schema-version"); })()`,
      );
      assert.equal((await send({ type: "library" })).ok, true);
      let migrated = (await send({ type: "export" })).backup.annotations.find(
        (item) => item.id === "legacy-url",
      );
      assert.equal(migrated.conversation, canonicalConversation);
      assert.equal(migrated.originalUrl, oldProjectUrl);
      assert.equal(
        (
          await send({
            type: "load",
            conversation: canonicalConversation,
            url: newProjectUrl,
            title: "Renamed project",
          })
        ).ok,
        true,
      );
      migrated = (await send({ type: "export" })).backup.annotations.find(
        (item) => item.id === "legacy-url",
      );
      assert.equal(migrated.url, newProjectUrl);
      assert.equal(migrated.originalUrl, oldProjectUrl);
      assert.equal(
        (
          await send({
            type: "delete",
            conversation: canonicalConversation,
            id: "legacy-url",
          })
        ).ok,
        true,
      );
      console.log(
        "PASS: installed extension creation, restoration, transfer, deletion, and renamed provider URL migration.",
      );
      const recoverySource = `web:${url}old`;
      const seed = {
        ...row,
        id: "recover-original",
        conversation: recoverySource,
        url: `${url}old`,
        originalUrl: `${url}old`,
        note: "Original note",
      };
      assert.equal(
        (
          await send({
            type: "save",
            conversation: recoverySource,
            annotation: seed,
          })
        ).ok,
        true,
      );
      const sidebar = await page(`chrome-extension://${id}/sidebar.html`);
      await command("Page.bringToFront", {}, source);
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.page-title')?.textContent === 'Glint smoke test'`,
        ),
      );
      await evaluate(
        sidebar,
        `(() => { const input = document.querySelector('#highlight-search'); input.value = 'Original note'; input.dispatchEvent(new Event('input', { bubbles: true })); })()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelectorAll('.search-result').length === 1 && document.querySelector('.search-result .editor')?.textContent.includes('Edit highlight')`,
        ),
      );
      await command(
        "Emulation.setDeviceMetricsOverride",
        { width: 400, height: 900, deviceScaleFactor: 1, mobile: false },
        sidebar,
      );
      const searchScreenshot = await command(
        "Page.captureScreenshot",
        {},
        sidebar,
      );
      await writeFile(
        join(work, "search.png"),
        Buffer.from(searchScreenshot.data, "base64"),
      );
      await command(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "dark" }] },
        sidebar,
      );
      const darkSearchScreenshot = await command(
        "Page.captureScreenshot",
        {},
        sidebar,
      );
      await writeFile(
        join(work, "search-dark.png"),
        Buffer.from(darkSearchScreenshot.data, "base64"),
      );
      await command(
        "Emulation.setEmulatedMedia",
        { features: [{ name: "prefers-color-scheme", value: "light" }] },
        sidebar,
      );
      await evaluate(
        sidebar,
        `document.querySelector('.search-clear').click()`,
      );
      assert.equal(
        await evaluate(sidebar, `document.querySelector('.current').hidden`),
        false,
      );
      await evaluate(
        sidebar,
        `document.querySelector('.recovery').open = true`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `Array.from(document.querySelector('.recovery select')?.options || []).some(o => o.value === ${JSON.stringify(recoverySource)})`,
        ),
      );
      await evaluate(
        sidebar,
        `(() => { const s = document.querySelector('.recovery select'); s.value = ${JSON.stringify(recoverySource)}; s.dispatchEvent(new Event('change')); document.querySelector('.recovery button').click(); })()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.recovery [role=status]').textContent.includes('1 matched')`,
        ),
      );
      await command(
        "Emulation.setDeviceMetricsOverride",
        { width: 400, height: 1100, deviceScaleFactor: 1, mobile: false },
        sidebar,
      );
      await evaluate(
        sidebar,
        `document.querySelector('.recovery').scrollIntoView()`,
      );
      const screenshot = await command("Page.captureScreenshot", {}, sidebar);
      await writeFile(
        join(work, "recovery.png"),
        Buffer.from(screenshot.data, "base64"),
      );
      assert.equal(
        (await send({ type: "export" })).backup.annotations.length,
        1,
      ); // Preview did not copy anything.
      await evaluate(
        sidebar,
        `Array.from(document.querySelectorAll('.recovery button')).find(b => b.textContent === 'Confirm link to this page').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.recovery [role=status]').textContent.includes('Linked 1 highlights')`,
        ),
      );
      const recoveredBackup = (await send({ type: "export" })).backup;
      assert.equal(recoveredBackup.version, 4);
      assert.equal(recoveredBackup.annotations.length, 2);
      const copy = recoveredBackup.annotations.find((a) => a.recovery);
      assert.equal(copy.recovery.conversation, recoverySource);
      assert.equal(copy.originalUrl, seed.url);
      assert.equal(copy.conversation, row.conversation);
      await command("Page.reload", {}, source);
      await until(async () => {
        try {
          return (await toPage({ type: "scroll", id: copy.id })).ok;
        } catch {
          return false;
        }
      });
      assert.equal(
        (
          await send({
            type: "delete",
            conversation: copy.conversation,
            id: copy.id,
          })
        ).ok,
        true,
      );
      assert.equal(
        (await send({ type: "export" })).backup.annotations[0].note,
        "Original note",
      );
      console.log(
        "PASS: generic recovery UI preview, explicit confirmation, preserved original, strict reload restoration, and independent deletion.",
      );
      // A legacy message anchor must restore even when no provider selector remains.
      const fallback = {
        ...row,
        id: "missing-message-id",
        scope: "message",
        messageId: "old-message-id",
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
          await send({
            type: "save",
            conversation: row.conversation,
            annotation: fallback,
          })
        ).ok,
        true,
      );
      await until(
        async () => (await toPage({ type: "scroll", id: fallback.id })).ok,
      );
      assert.equal(
        await evaluate(
          source,
          `getComputedStyle(document.querySelector('p'), '::highlight(ph-teal)').backgroundColor`,
        ),
        "rgb(0, 189, 176)",
      );
      await command("Page.reload", {}, source);
      await until(async () => {
        try {
          return (await toPage({ type: "scroll", id: fallback.id })).ok;
        } catch {
          return false;
        }
      });
      await evaluate(
        source,
        `document.body.append(document.querySelector('p').cloneNode(true))`,
      );
      assert.match(
        (await toPage({ type: "scroll", id: fallback.id })).reason,
        /Multiple passages/,
      );
      await evaluate(source, `document.querySelectorAll('p')[1].remove()`);
      assert.equal(
        (await toPage({ type: "scroll", id: fallback.id })).ok,
        true,
      );
      const restored = (await send({ type: "export" })).backup.annotations.find(
        (a) => a.id === fallback.id,
      );
      assert.deepEqual(restored.anchor, fallback.anchor);
      assert.equal(restored.messageId, fallback.messageId);
      assert.equal(
        (
          await send({
            type: "delete",
            conversation: row.conversation,
            id: fallback.id,
          })
        ).ok,
        true,
      );
      assert.equal(
        (await toPage({ type: "scroll", id: fallback.id })).ok,
        false,
      );
      console.log(
        "PASS: missing message ID, whitespace-tolerant context, reload, duplicate rejection, preserved anchors and deletion.",
      );
      // Provider-shaped fixture fulfilled locally: no signed-in account or network
      // response is used, while the real installed content script selects ChatGPT.
      const fileURL = "https://chatgpt.com/c/glint-source-files";
      const fileKey = "chatgpt-file:glint-source-files:message-a:2:notes.md";
      const panelHTML = `<aside data-app-shell-focus-area="right-panel"><div role="tabpanel" data-tab-id="${fileKey}"><p>Before. A quoted passage. After.</p></div></aside>`;
      fileFixture = `<!doctype html><title>File source fixture</title><div data-chatgpt-search-message-ids="user-message" data-user-message-bubble><p>Before. A quoted passage. After.</p></div>${panelHTML}`;
      const filePage = await page("about:blank");
      await command(
        "Fetch.enable",
        { patterns: [{ urlPattern: `${fileURL}*`, requestStage: "Request" }] },
        filePage,
      );
      await command("Page.navigate", { url: fileURL }, filePage);
      const fileTab = await until(() =>
        evaluate(
          transfer,
          `(async () => (await chrome.tabs.query({})).find(t => t.url === ${JSON.stringify(fileURL)})?.id)()`,
        ),
      );
      const fileMessage = (msg) =>
        evaluate(
          transfer,
          `chrome.tabs.sendMessage(${fileTab}, ${JSON.stringify(msg)})`,
        );
      await until(async () => {
        try {
          return (await fileMessage({ type: "context" })).supported;
        } catch {
          return false;
        }
      });
      await evaluate(
        filePage,
        `(() => { const r = document.createRange(); const n = document.querySelector('[role="tabpanel"] p').firstChild; r.setStart(n, 8); r.setEnd(n, 24); getSelection().removeAllRanges(); getSelection().addRange(r); })()`,
      );
      await fileMessage({ type: "highlight" });
      const fileRow = await until(async () =>
        (await send({ type: "export" })).backup.annotations.find(
          (a) => a.scope === "document",
        ),
      );
      assert.equal(fileRow.source.key, fileKey);
      assert.equal(fileRow.context.method, "document");
      assert.equal(
        fileRow.context.location,
        fileRow.source.name,
        JSON.stringify(fileRow),
      );
      assert.equal(fileRow.anchor.exact, "A quoted passage");
      assert.equal((await send({ type: "export" })).backup.version, 4);
      const yellowCount = () =>
        evaluate(filePage, `CSS.highlights.get('ph-yellow')?.size || 0`);
      await until(async () => (await yellowCount()) === 1);
      await evaluate(filePage, `document.querySelector('aside').remove()`);
      await until(async () => (await yellowCount()) === 0);
      assert.match(
        (await fileMessage({ type: "scroll", id: fileRow.id })).reason,
        /original file/,
      );
      await evaluate(
        filePage,
        `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(panelHTML.replace("message-a", "message-b"))})`,
      );
      assert.equal(
        (await fileMessage({ type: "scroll", id: fileRow.id })).ok,
        false,
      );
      await command("Page.reload", {}, filePage);
      await until(async () => {
        try {
          return (await fileMessage({ type: "scroll", id: fileRow.id })).ok;
        } catch {
          return false;
        }
      });
      assert.equal(
        await evaluate(
          filePage,
          `[...CSS.highlights.get('ph-yellow')][0].startContainer.parentElement.closest('[data-tab-id]').dataset.tabId`,
        ),
        fileKey,
      );
      // Reuse the nodes for a PDF text layer. A different key cannot inherit the
      // Markdown highlight, and a new PDF highlight stays bound to the PDF.
      const pdfKey = fileKey.replace("2:notes.md", "3:notes.pdf");
      await evaluate(
        filePage,
        `(() => { const p = document.querySelector('[role="tabpanel"]'); p.dataset.tabId = ${JSON.stringify(pdfKey)}; p.innerHTML = '<div class="page"><canvas></canvas><div class="textLayer"><span>Before. A quoted passage. After.</span></div></div>'; const r = document.createRange(); const n = p.querySelector('span').firstChild; r.setStart(n, 8); r.setEnd(n, 24); getSelection().removeAllRanges(); getSelection().addRange(r); })()`,
      );
      await fileMessage({ type: "highlight" });
      const pdfRow = await until(async () =>
        (await send({ type: "export" })).backup.annotations.find(
          (a) => a.source?.key === pdfKey,
        ),
      );
      assert.equal(
        (await fileMessage({ type: "scroll", id: fileRow.id })).ok,
        false,
      );
      assert.equal(
        (await fileMessage({ type: "scroll", id: pdfRow.id })).ok,
        true,
      );
      assert.equal(
        await evaluate(
          filePage,
          `getComputedStyle(document.querySelector('.textLayer span'), '::highlight(ph-yellow)').color`,
        ),
        "rgba(0, 0, 0, 0)",
      );
      await evaluate(filePage, `document.querySelector('aside').remove()`);
      await until(async () => (await yellowCount()) === 0);
      // Real sidebar preview/confirmation for an old page record.
      const oldFileRow = {
        ...fileRow,
        id: "legacy-file",
        scope: "page",
        note: "Keep my note",
      };
      delete oldFileRow.source;
      assert.equal(
        (
          await send({
            type: "save",
            conversation: oldFileRow.conversation,
            annotation: oldFileRow,
          })
        ).ok,
        true,
      );
      await evaluate(
        filePage,
        `document.body.insertAdjacentHTML('beforeend', ${JSON.stringify(panelHTML)})`,
      );
      await command("Page.bringToFront", {}, filePage);
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.page-title')?.textContent === 'File source fixture'`,
        ),
      );
      await until(() =>
        evaluate(
          sidebar,
          `[...document.querySelectorAll('.current .source-status')].some(c => c.textContent.includes('source not recorded'))`,
        ),
      );
      await evaluate(
        sidebar,
        `(() => { const card = [...document.querySelectorAll('.current .highlight-card')].find(c => c.querySelector('.source-status')?.textContent.includes('source not recorded')); card.querySelector('.editor > summary').click(); })()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `(() => { const card = [...document.querySelectorAll('.current .highlight-card')].find(c => c.querySelector('.source-status')?.textContent.includes('source not recorded')); const state = {cards:document.querySelectorAll('.current .highlight-card').length, source:card?.querySelector('.source-status')?.textContent, open:card?.querySelector('.editor')?.open, choices:!!card?.querySelector('.source-choice')}; if(!state.choices) throw new Error(JSON.stringify(state)); return true; })()`,
        ),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.source-choice button')].find(b => b.textContent === 'Link to open document').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `!Array.from(document.querySelectorAll('.source-choice button')).find(b => b.textContent === 'Confirm source').hidden`,
        ),
      );
      await evaluate(
        sidebar,
        `document.querySelector('.source-choice').scrollIntoView()`,
      );
      const sourceScreenshot = await command(
        "Page.captureScreenshot",
        {},
        sidebar,
      );
      await writeFile(
        join(work, "source-link.png"),
        Buffer.from(sourceScreenshot.data, "base64"),
      );
      assert.ok(
        (await send({ type: "export" })).backup.annotations.some(
          (a) => a.id === "legacy-file",
        ),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.source-choice button')].find(b => b.textContent === 'Confirm source').click()`,
      );
      const linked = await until(async () =>
        (await send({ type: "export" })).backup.annotations.find(
          (a) => a.note === "Keep my note" && a.scope === "document",
        ),
      );
      assert.notEqual(linked.id, oldFileRow.id);
      assert.equal(linked.source.key, fileKey);
      const organise = (message) =>
        evaluate(
          sidebar,
          `chrome.runtime.sendMessage(${JSON.stringify(message)})`,
        );
      const createdCollection = await organise({
        type: "organisation",
        action: "create",
        name: "Research",
        description: "Installed R1 fixture",
      });
      assert.equal(
        createdCollection.ok,
        true,
        JSON.stringify(createdCollection),
      );
      assert.equal(
        (
          await organise({
            type: "organisation",
            action: "membership",
            conversation: linked.conversation,
            highlightId: linked.id,
            collectionId: createdCollection.collection.id,
            active: true,
          })
        ).ok,
        true,
      );
      const capturedContext = {
        capturedAt: 1,
        method: "document",
        status: "partial",
        heading: "Fixture section",
        before: "Before.",
        truncated: [],
      };
      assert.equal(
        (
          await organise({
            type: "update",
            conversation: linked.conversation,
            id: linked.id,
            context: capturedContext,
            archived: true,
          })
        ).ok,
        true,
      );
      const organisedBackup = (await send({ type: "export" })).backup;
      assert.equal(organisedBackup.version, 4);
      assert.deepEqual(
        organisedBackup.annotations.find((r) => r.id === linked.id).context,
        capturedContext,
      );
      assert.equal(
        organisedBackup.collections[0].id,
        createdCollection.collection.id,
      );
      assert.equal(organisedBackup.memberships[0].highlightId, linked.id);
      assert.equal(
        (await send({ type: "import", backup: organisedBackup })).added,
        0,
      );
      const beforeOrganisation = await send({
        type: "export",
        beforeOrganisation: true,
      });
      assert.equal(beforeOrganisation.backup.format, "glint-backup");
      assert.ok(beforeOrganisation.backup.version >= 1);
      assert.ok(Array.isArray(beforeOrganisation.backup.annotations));
      for (const annotation of [fileRow, pdfRow, linked])
        assert.equal(
          (
            await send({
              type: "delete",
              conversation: annotation.conversation,
              id: annotation.id,
            })
          ).ok,
          true,
        );
      console.log(
        "PASS: installed ChatGPT Markdown/PDF source isolation, close/switch/reload, transparent PDF text, version 4 backup and sidebar legacy source confirmation.",
      );
      const organisationState = await organise({
        type: "organisation",
        action: "read",
      });
      assert.equal(
        organisationState.memberships.some(
          (m) => m.highlightId === linked.id && m.active,
        ),
        false,
      );
      console.log(
        "PASS: installed R1 collection/membership services, context/archive format-4 backup, repeat import, pre-upgrade recovery export and deletion cleanup.",
      );
      const reviewRow = {
        ...row,
        id: "review-fixture",
        createdAt: 1,
        note: "",
        context: {
          capturedAt: 1,
          method: "generic",
          status: "missing",
          truncated: [],
        },
      };
      assert.equal(
        (
          await send({
            type: "save",
            conversation: reviewRow.conversation,
            annotation: reviewRow,
          })
        ).ok,
        true,
      );
      await command("Page.bringToFront", {}, source);
      await command("Page.reload", {}, sidebar);
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.current .highlight-card .quote')?.textContent === 'Hello world. A saved passage.'`,
        ),
      );
      await evaluate(sidebar, `window.scrollTo(0,0)`);
      const sourcesShot = await command("Page.captureScreenshot", {}, sidebar);
      await writeFile(
        join(work, "sources-refresh.png"),
        Buffer.from(sourcesShot.data, "base64"),
      );
      await evaluate(
        sidebar,
        `document.querySelector('.current .editor').open = true`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `!!document.querySelector('.current .collection-picker input[type=checkbox]')`,
        ),
      );
      for (const [name, theme, width] of [
        ["review-editor-light", "light", 380],
        ["review-editor-dark", "dark", 380],
        ["review-editor-narrow", "light", 240],
      ]) {
        await command(
          "Emulation.setDeviceMetricsOverride",
          { width, height: 620, deviceScaleFactor: 1, mobile: false },
          sidebar,
        );
        await command(
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: theme }] },
          sidebar,
        );
        await evaluate(
          sidebar,
          `(()=>{document.querySelector('.current [role=tab][data-section=review]').click();document.querySelector('.current .review-editor').scrollIntoView({block:'start'})})()`,
        );
        const shot = await command("Page.captureScreenshot", {}, sidebar);
        await writeFile(
          join(work, `${name}.png`),
          Buffer.from(shot.data, "base64"),
        );
      }
      await command(
        "Emulation.setDeviceMetricsOverride",
        { width: 400, height: 1100, deviceScaleFactor: 1, mobile: false },
        sidebar,
      );
      await command("Emulation.setEmulatedMedia", { features: [] }, sidebar);
      await evaluate(
        sidebar,
        `(() => {
        const card=[...document.querySelectorAll('.current .highlight-card')].at(-1);
        const membership=card.querySelector('.collection-picker input[type=checkbox]'); membership.checked=true;membership.dispatchEvent(new Event('change'));
        for(const [label,value] of [['Highlight note','Why this matters'],['Recall question','What does this passage say?'],['Recall answer','Hello world and a saved passage.']]) {const field=card.querySelector('[aria-label="'+label+'"]');field.value=value;field.dispatchEvent(new Event('input'));}
        const enabled=card.querySelector('.review-editor input[type=checkbox]');enabled.checked=true;enabled.dispatchEvent(new Event('input'));
        card.querySelector('.save-note').click();
      })()`,
      );
      await until(
        async () =>
          (await send({ type: "export" })).backup.annotations.find(
            (a) => a.id === reviewRow.id,
          )?.review?.enabled,
      );
      const learningBackup = (await send({ type: "export" })).backup;
      assert.equal(learningBackup.version, 5);
      assert.equal(
        learningBackup.annotations.find((a) => a.id === reviewRow.id).note,
        "Why this matters",
      );
      await evaluate(
        sidebar,
        `(() => {const input=document.querySelector('.current .select-highlight input');input.checked=true;input.dispatchEvent(new Event('change'));[...document.querySelectorAll('.selected-reuse button')].find(b=>b.textContent==='Preview selected highlights').click();})()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('[aria-label="Exact output preview"]')?.value.includes('Why this matters')`,
        ),
      );
      assert.ok(
        await evaluate(
          sidebar,
          `document.querySelector('[aria-label="Exact output preview"]').value.includes('Hello world. A saved passage.')`,
        ),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.selected-reuse button')].find(b=>b.textContent==='Close preview').click(); [...document.querySelectorAll('.view-navigation button')].find(b=>b.textContent==='Topics').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('[aria-label="Topic"]')?.options.length >= 3`,
        ),
      );
      await evaluate(
        sidebar,
        `(() => {const select=document.querySelector('[aria-label="Topic"]'); select.value=${JSON.stringify(createdCollection.collection.id)};select.dispatchEvent(new Event('change'));})()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelectorAll('.topics-view .highlight-card').length === 1`,
        ),
      );
      await evaluate(
        sidebar,
        `document.querySelector('.topics-view .archive-highlight').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelectorAll('.topics-view .highlight-card').length === 0`,
        ),
      );
      await evaluate(
        sidebar,
        `(() => {const select=document.querySelector('[aria-label="Archive filter"]');select.value='archived';select.dispatchEvent(new Event('change'));})()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.topics-view .archive-highlight')?.textContent==='Restore highlight'`,
        ),
      );
      await evaluate(
        sidebar,
        `document.querySelector('.topics-view .archive-highlight').click()`,
      );
      await until(
        async () =>
          !(await send({ type: "export" })).backup.annotations.find(
            (a) => a.id === reviewRow.id,
          ).archived,
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.view-navigation button')].find(b=>b.textContent==='Review').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `[...document.querySelectorAll('.review-view button')].some(b=>b.textContent==='Review up to 5 due highlights'&&!b.disabled)`,
        ),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.review-view button')].find(b=>b.textContent==='Review up to 5 due highlights').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('.recall-question')?.textContent === 'What does this passage say?'`,
        ),
      );
      const recallShot = await command("Page.captureScreenshot", {}, sidebar);
      await writeFile(
        join(work, "review-question.png"),
        Buffer.from(recallShot.data, "base64"),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.review-view button')].find(b=>b.textContent==='Reveal passage and answer').click()`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `![...document.querySelectorAll('.review-view button')].find(b=>b.textContent==='Remembered').closest('[hidden]')`,
        ),
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.review-view button')].find(b=>b.textContent==='Remembered').click()`,
      );
      await until(
        async () =>
          (await send({ type: "export" })).backup.reviewEvents.length === 1,
      );
      assert.equal(
        (await send({ type: "export" })).backup.annotations.find(
          (a) => a.id === reviewRow.id,
        ).anchor.exact,
        reviewRow.anchor.exact,
      );
      await evaluate(
        sidebar,
        `[...document.querySelectorAll('.view-navigation button')].find(b=>b.textContent==='Topics').click(); const archive=document.querySelector('[aria-label="Archive filter"]');archive.value='active';archive.dispatchEvent(new Event('change'));`,
      );
      await until(() =>
        evaluate(
          sidebar,
          `document.querySelector('[aria-label="Topic"]')?.options.length >= 3`,
        ),
      );
      await evaluate(
        sidebar,
        `const topic=document.querySelector('[aria-label="Topic"]');topic.value=${JSON.stringify(createdCollection.collection.id)};topic.dispatchEvent(new Event('change'));window.scrollTo(0,0)`,
      );
      await until(() =>
        evaluate(sidebar, `!document.querySelector('.topic-actions').hidden`),
      );
      for (const theme of ["light", "dark"]) {
        await command(
          "Emulation.setEmulatedMedia",
          { features: [{ name: "prefers-color-scheme", value: theme }] },
          sidebar,
        );
        const shot = await command("Page.captureScreenshot", {}, sidebar);
        await writeFile(
          join(work, `topics-refresh-${theme}.png`),
          Buffer.from(shot.data, "base64"),
        );
      }
      await evaluate(
        sidebar,
        `document.querySelector('.delete-topic').click()`,
      );
      assert.equal(
        (
          await evaluate(
            sidebar,
            `chrome.runtime.sendMessage({type:'organisation',action:'read'})`,
          )
        ).collections.find((c) => c.id === createdCollection.collection.id)
          .deleted,
        false,
      );
      await evaluate(
        sidebar,
        `document.querySelector('.delete-topic').click()`,
      );
      await until(
        async () =>
          (
            await evaluate(
              sidebar,
              `chrome.runtime.sendMessage({type:'organisation',action:'read'})`,
            )
          ).collections.find((c) => c.id === createdCollection.collection.id)
            .deleted,
      );
      assert.ok(
        (await send({ type: "export" })).backup.annotations.some(
          (a) => a.id === reviewRow.id,
        ),
      );
      console.log(
        "PASS: visible topic deletion requires confirmation and preserves saved highlights.",
      );
      console.log(
        "PASS: installed Topics editor, atomic note/membership/review save, archive/restore, selected-output preview, recall reveal and persisted review event.",
      );
      const deletionRows = [1, 2, 3].map(n => ({ ...reviewRow, id: `search-delete-${n}`, note: '', anchor: {exact:'Search deletion fixture',prefix:'',suffix:'',start:0,end:23} }));
      for (const annotation of deletionRows) assert.equal((await send({type:'save', conversation:annotation.conversation, annotation})).ok, true);
      await evaluate(sidebar, `[...document.querySelectorAll('.selected-reuse button')].find(b=>b.textContent==='Clear selection').click(); const input=document.querySelector('#highlight-search');input.value='Search deletion fixture';input.dispatchEvent(new Event('input',{bubbles:true}));window.scrollTo(0,0)`);
      await until(() => evaluate(sidebar, `document.querySelectorAll('.search-result').length===3`));
      const deletionShot = await command('Page.captureScreenshot', {}, sidebar);
      await writeFile(join(work,'search-deletion.png'),Buffer.from(deletionShot.data,'base64'));
      await evaluate(sidebar, `document.querySelector('.search-result .editor').open=true`);
      await until(() => evaluate(sidebar, `!!document.querySelector('.search-result .remove')`));
      assert.equal(await evaluate(sidebar, `!!document.querySelector('.search-result .collection-picker') && !!document.querySelector('.search-result .review-editor') && !!document.querySelector('.search-result .saved-context')`), true);
      await until(() => evaluate(sidebar, `document.querySelector('.search-result .save-note').disabled===false`));
      const searchNote = 'Full note saved through the shared search card. '.repeat(10);
      await evaluate(sidebar, `const note=document.querySelector('.search-result [aria-label="Highlight note"]');note.value=${JSON.stringify(searchNote)};note.dispatchEvent(new Event('input'));document.querySelector('.search-result .save-note').click()`);
      await until(async () => (await send({type:'export'})).backup.annotations.some(a=>a.id.startsWith('search-delete-') && a.note===searchNote));
      await until(() => evaluate(sidebar, `document.querySelector('.search-result .save-note')?.disabled===false`));
      await evaluate(sidebar, `document.querySelector('.search-result .remove').click()`);
      await until(() => evaluate(sidebar, `document.querySelectorAll('.search-result').length===2`));
      await evaluate(sidebar, `document.querySelector('.select-search-results').click();document.querySelector('.selected-reuse .delete-highlight').click()`);
      assert.equal((await send({type:'export'})).backup.annotations.filter(a=>a.id.startsWith('search-delete-')).length,2);
      await evaluate(sidebar, `document.querySelector('.selected-reuse .delete-highlight').click()`);
      await until(async () => !(await send({type:'export'})).backup.annotations.some(a=>a.id.startsWith('search-delete-')));
      await until(() => evaluate(sidebar, `document.querySelectorAll('.search-result').length===0`));
      assert.ok((await send({type:'export'})).backup.annotations.some(a=>a.id===reviewRow.id));
      console.log('PASS: installed shared search card deletion and confirmed bulk deletion refresh results and preserve other records.');
      if (process.argv.includes("--editor")) await runEditorSmoke({
        evaluate: (expression) => evaluate(sidebar, expression),
        copyRequest: async (card) => {
          const point = await evaluate(sidebar, `(()=>{const button=[...${card}.querySelectorAll('button')].find(button=>button.textContent==='Copy request');button.scrollIntoView({block:'center'});const rect=button.getBoundingClientRect();return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}})()`);
          for (const type of ["mousePressed", "mouseReleased"])
            await command("Input.dispatchMouseEvent", { type, ...point, button: "left", clickCount: 1 }, sidebar);
        },
        row: { ...reviewRow, review: undefined, color: "yellow", createdAt: Date.now() },
        capture: async (name, card) => {
          for (const theme of ["light", "dark"]) for (const width of [380, 240]) {
            await command("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false }, sidebar);
            await command("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: theme }] }, sidebar);
            await new Promise((resolve) => setTimeout(resolve, 160));
            await evaluate(sidebar, card ? `${card}.querySelector('.editor-workspace').scrollIntoView({block:'start'})` : "window.scrollTo(0,0)");
            assert.equal(await evaluate(sidebar, "document.documentElement.scrollWidth<=innerWidth"), true);
            const shot = await command("Page.captureScreenshot", {}, sidebar);
            await writeFile(join(work, `editor-${name}-${theme}-${width}.png`), Buffer.from(shot.data, "base64"));
          }
        },
      });
      console.log(`Isolated test profile and generated exports: ${work}`);
    }
  }
} finally {
  child.kill();
  server.close();
}
