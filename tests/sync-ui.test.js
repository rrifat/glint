import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { JSDOM } from "jsdom";
import { mountSyncPage } from "../src/sync-ui.js";
import { createSyncSession } from "../src/sync-session.js";
import { syncError } from "../src/sync-errors.js";
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

test("sync page explains missing helper, retries permission and only confirms a successful exchange", async () => {
  const dom = new JSDOM(await readFile("sync.html", "utf8"), {
    pretendToBeVisual: true,
  });
  const doc = dom.window.document;
  let missing = true,
    permission = true,
    runs = 0;
  const state = {
    enabled: false,
    paused: false,
    pending: 0,
    initializing: false,
    more: false,
    error: "",
    lastSync: null,
  };
  const listeners = new Set();
  const browser = {
    runtime: {
      id: "test",
      getPlatformInfo: async () => ({ os: "mac" }),
      getURL: (p) => `moz-extension://test/${p}`,
      getManifest: () => ({ optional_permissions: ["nativeMessaging"] }),
      async sendMessage(msg) {
        if (msg.type === "sync-connect") {
          if (missing)
            return {
              ok: false,
              error:
                "Uncaught Error: Specified native messaging host not found.",
            };
          state.enabled = true;
          state.pending = 8;
        }
        if (msg.type === "sync-now") {
          runs++;
          state.pending = Math.max(0, state.pending - 4);
          state.cursor = runs;
          if (!state.pending) state.lastSync = Date.now();
        }
        return { ok: true, status: structuredClone(state) };
      },
    },
    permissions: { request: async () => permission },
    storage: {
      onChanged: {
        addListener: (f) => listeners.add(f),
        removeListener: (f) => listeners.delete(f),
      },
    },
    tabs: { create: async () => {} },
  };
  const page = mountSyncPage({ browser, document: doc, window: dom.window });
  await page.ready;
  doc.getElementById("connect").click();
  await tick();
  assert.match(doc.getElementById("error-title").textContent, /Set up Glint/);
  assert.equal(doc.getElementById("setup").hidden, false);
  assert.doesNotMatch(
    doc.getElementById("status").textContent,
    /Shared successfully/,
  );
  permission = false;
  doc.getElementById("connect").click();
  await tick();
  assert.match(doc.getElementById("error-title").textContent, /Allow Glint/);
  permission = true;
  missing = false;
  doc.getElementById("connect").click();
  for (
    let i = 0;
    i < 30 &&
    !doc.getElementById("status").textContent.includes("Shared successfully");
    i++
  )
    await tick();
  assert.equal(
    runs,
    2,
    "the second bounded batch continues without another click",
  );
  assert.match(doc.getElementById("status").textContent, /Shared successfully/);
  assert.equal(doc.getElementById("error").hidden, true);
  assert.equal(doc.getElementById("setup").hidden, true);
  state.error = "disk unavailable";
  for (const listener of listeners)
    listener({ "glint-local-sync-v1": {} }, "local");
  await tick();
  assert.doesNotMatch(
    doc.getElementById("status").textContent,
    /Shared successfully/,
  );
  assert.equal(
    doc.getElementById("error-message").textContent,
    "disk unavailable",
  );
  page.dispose();
  assert.equal(listeners.size, 0);
  dom.window.close();
});

test("merge continuation stops on hidden pages, errors and no progress; resumes explicitly", async () => {
  let calls = 0,
    visible = true,
    state = { pending: 1, cursor: 1 },
    reported = "";
  const session = createSyncSession({
    async request() {
      calls++;
      return { status: state };
    },
    visible: () => visible,
    onStatus() {},
    onBusy() {},
    onError(e) {
      reported = e.message;
    },
  });
  await session.run();
  assert.equal(calls, 3);
  assert.match(reported, /stopped making progress/);
  state = { pending: 1, error: "offline" };
  await session.run();
  assert.equal(calls, 4, "errors do not retry automatically");
  visible = false;
  await session.run();
  assert.equal(calls, 4);
  visible = true;
  state = { pending: 0 };
  await session.run();
  assert.equal(calls, 5);
});

test("helper diagnostics distinguish setup, update, permission and storage problems", () => {
  assert.equal(
    syncError("No such native application com.glint.sync").action,
    "setup",
  );
  assert.equal(
    syncError("Access to the specified native messaging host is forbidden.")
      .action,
    "setup",
  );
  assert.match(syncError("protocol mismatch").title, /Update/);
  assert.equal(
    syncError("nativeMessaging permission denied").action,
    "permission",
  );
  assert.match(
    syncError("This browser has not exposed native messaging to Glint.")
      .message,
    /Update and reload/,
  );
  assert.equal(syncError("disk unavailable").message, "disk unavailable");
});

test("Chromium connect uses its required native messaging permission", async () => {
  const dom = new JSDOM(await readFile("sync.html", "utf8"), {
    pretendToBeVisual: true,
  });
  const doc = dom.window.document;
  const calls = [];
  const browser = {
    runtime: {
      id: "test",
      getPlatformInfo: async () => ({ os: "mac" }),
      getManifest: () => ({ permissions: ["nativeMessaging"] }),
      getURL: (p) => `chrome-extension://test/${p}`,
      async sendMessage(message) {
        calls.push(message.type);
        return {
          ok: true,
          status: { enabled: message.type === "sync-connect" },
        };
      },
    },
    permissions: {
      request: async () => {
        throw new Error("Required permission was requested again");
      },
    },
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    tabs: { async create() {} },
  };
  const page = mountSyncPage({ browser, document: doc, window: dom.window });
  await page.ready;
  doc.getElementById("connect").click();
  for (let i = 0; i < 20 && !calls.includes("sync-connect"); i++) await tick();
  assert.ok(calls.includes("sync-connect"));
  for (let i = 0; i < 20 && doc.getElementById("connect").disabled; i++)
    await tick();
  assert.equal(doc.getElementById("connect").disabled, false);
  assert.equal(doc.getElementById("error").hidden, true);
  page.dispose();
  dom.window.close();
});

test("unsupported operating systems keep transfer available without attempting local sync", async () => {
  const dom = new JSDOM(await readFile("sync.html", "utf8"), {
    pretendToBeVisual: true,
  });
  const calls = [];
  const browser = {
    runtime: {
      id: "test",
      getPlatformInfo: async () => ({ os: "win" }),
      getURL: (file) => file,
      async sendMessage(message) {
        calls.push(message.type);
        return { ok: true, status: { enabled: false } };
      },
    },
    permissions: {
      request: async () => {
        throw new Error("Should not request native access");
      },
    },
    storage: { onChanged: { addListener() {}, removeListener() {} } },
    tabs: {
      async create({ url }) {
        calls.push(url);
      },
    },
  };
  const page = mountSyncPage({
    browser,
    document: dom.window.document,
    window: dom.window,
  });
  await page.ready;
  const doc = dom.window.document;
  assert.equal(doc.getElementById("setup").hidden, true);
  assert.equal(doc.getElementById("connect").disabled, true);
  doc.getElementById("export").click();
  await tick();
  assert.ok(calls.includes("transfer.html"));
  assert.ok(!calls.includes("sync-now"));
  page.dispose();
  dom.window.close();
});
