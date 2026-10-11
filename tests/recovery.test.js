import test from "node:test";
import { countColours } from "../src/colour-filter.js";
import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { recoveryMatch, recoveryCopies } from "../src/recovery.js";
import { createBackup, validateBackup } from "../src/transfer.js";

const source = "web:https://old-provider.example/old";
const sourceRow = (id, exact, patch = {}) => ({
  id,
  conversation: source,
  provider: "web",
  messageId: "old-message",
  scope: "message",
  url: "https://old-provider.example/old",
  title: "Saved conversation",
  note: "Keep this note",
  color: "#123456",
  createdAt: 1,
  anchor: { exact, prefix: "", suffix: "", start: 0, end: exact.length },
  ...patch,
});
const fixtureRows = () => [
  sourceRow("one", "Unique passage"),
  sourceRow("two", "Repeat"),
  sourceRow("three", "Later passage"),
];
const bundle = async (path) =>
  (
    await build({
      entryPoints: [path],
      bundle: true,
      write: false,
      format: "iife",
    })
  ).outputFiles[0].text;
const backgroundCode = await bundle("src/background.js");
const contentCode = await bundle("src/content.js");
const sidebarCode = await bundle("src/sidebar.js");
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

test("recovery never uses old offsets to choose between repeated passages", () => {
  assert.deepEqual(
    recoveryMatch("Repeat Repeat", {
      exact: "Repeat",
      prefix: "",
      suffix: "",
      start: 0,
    }),
    { status: "ambiguous" },
  );
  assert.equal(
    recoveryMatch("First Repeat Last Repeat", {
      exact: "Repeat",
      prefix: "Last ",
      suffix: "",
      start: 6,
    }).start,
    18,
  );
  assert.equal(
    recoveryMatch("Unique passage", { exact: "Unique passage" }).status,
    "matched",
  );
  assert.equal(
    recoveryMatch("Unique passage", { exact: "Edited passage" }).status,
    "missing",
  );
});

test("linked copies preserve originals and backup provenance, skip repeats, and keep local edits", () => {
  const original = fixtureRows();
  const saved = structuredClone(original);
  const target = {
    conversation: "web:https://new.example/",
    provider: "web",
    title: "Destination",
    url: "https://new.example/",
  };
  let id = 0;
  const copies = recoveryCopies(original, [], target, () => `copy-${++id}`);
  assert.deepEqual(original, saved);
  assert.equal(copies.added, 3);
  assert.equal(copies.rows[0].messageId, null);
  assert.equal(copies.rows[0].scope, "page");
  assert.equal(copies.rows[0].originalUrl, saved[0].url);
  assert.deepEqual(copies.rows[0].anchor, saved[0].anchor);
  copies.rows[0].note = "Destination edit";
  const again = recoveryCopies(original, copies.rows, target);
  assert.equal(again.added, 0);
  assert.equal(again.skipped, 3);
  assert.equal(again.rows[0].note, "Destination edit");
  const exported = validateBackup(
    createBackup({ [`annotations:${target.conversation}`]: copies.rows }),
  );
  assert.deepEqual(exported, copies.rows);
  assert.throws(
    () =>
      validateBackup(
        createBackup({
          a: [],
          "annotations:x": [{ ...copies.rows[0], recovery: { id: "x" } }],
        }),
      ),
    /invalid/,
  );
});

async function harness(url = "https://new-provider.example/new") {
  const bg = new JSDOM("", { runScripts: "outside-only" });
  const page = new JSDOM(
    "<p>Unique <b>passage</b></p><p>Repeat Repeat</p><textarea>Later passage</textarea>",
    { url, runScripts: "outside-only", pretendToBeVisual: true },
  );
  const data = {
    "identity-schema-version": 1,
    [`annotations:${source}`]: fixtureRows(),
    "highlight-library-v1": [
      {
        conversation: source,
        title: "Saved conversation",
        url: "https://old-provider.example/old",
        count: 3,
        activeCount: 3,
        archivedCount: 0,
        colourCounts: countColours(fixtureRows()),
        updatedAt: 1,
      },
    ],
  };
  const callbacks = [];
  let background,
    content,
    failWrite = false,
    writes = 0;
  const event = () => ({ addListener() {} });
  const storage = {
    local: {
      get: async (key) =>
        key === null
          ? structuredClone(data)
          : { [key]: structuredClone(data[key]) },
      set: async (changes) => {
        if (failWrite) throw new Error("Disk full");
        writes++;
        Object.assign(data, structuredClone(changes));
      },
    },
    onChanged: event(),
  };
  const tabs = {
    get: async () => ({
      id: 1,
      url: page.window.location.href,
      title: "Destination",
    }),
    sendMessage: async (id, msg) => content(msg),
    query: async () => [
      { id: 1, windowId: 10, url: page.window.location.href },
    ],
    onActivated: event(),
    onUpdated: event(),
  };
  bg.window.TextEncoder = TextEncoder;
  Object.defineProperty(bg.window, "crypto", { value: webcrypto });
  bg.window.browser = {
    storage,
    tabs,
    runtime: {
      getURL: (path) => `moz-extension://glint/${path}`,
      onMessage: {
        addListener(fn) {
          background = fn;
        },
      },
      onInstalled: event(),
    },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event() },
    webNavigation: { onHistoryStateUpdated: event() },
  };
  bg.window.eval(backgroundCode);
  page.window.browser = {
    storage,
    runtime: {
      onMessage: {
        addListener(fn) {
          content = fn;
        },
      },
      sendMessage: async (msg) =>
        background(msg, { url: page.window.location.href }),
    },
  };
  page.window.CSS = { highlights: new Map() };
  page.window.Highlight = class extends Set {
    constructor(...ranges) {
      super(ranges);
    }
  };
  const Observer = page.window.MutationObserver;
  page.window.MutationObserver = class extends Observer {
    constructor(callback) {
      super(callback);
      callbacks.push(this);
    }
  };
  page.window.eval(contentCode);
  await settle();
  return {
    bg,
    page,
    data,
    tabs,
    storage,
    get writes() {
      return writes;
    },
    fail() {
      failWrite = true;
    },
    send: (msg, sender = { url: "moz-extension://glint/sidebar.html?popup" }) =>
      background(msg, sender),
    context: () => content({ type: "context" }),
    content: (msg) => content(msg),
    close() {
      callbacks.forEach((observer) => observer.disconnect());
      page.window.close();
      bg.window.close();
    },
  };
}

test("preview writes nothing; confirmation copies all statuses and strict restoration survives DOM changes", async () => {
  const h = await harness();
  try {
    const original = structuredClone(h.data[`annotations:${source}`]);
    const target = {
      tabId: 1,
      url: h.page.window.location.href,
      conversation: (await h.context()).conversation,
    };
    const preview = await h.send({ type: "recovery-preview", target, source });
    assert.equal(h.writes, 0);
    assert.deepEqual(
      Array.from(preview.passages, (row) => row.status),
      ["matched", "ambiguous", "missing"],
    );
    const message = {
      type: "recovery-confirm",
      target,
      source,
      stamp: preview.stamp,
    };
    assert.equal((await h.send(message)).added, 3);
    assert.deepEqual(h.data[`annotations:${source}`], original);
    assert.equal((await h.send(message)).skipped, 3);
    await h.content({ type: "navigate" });
    let states = Object.values((await h.context()).recoveryStatuses);
    assert.deepEqual(states, ["matched", "ambiguous", "missing"]);
    const active = [...h.page.window.CSS.highlights.values()].flatMap((set) => [
      ...set,
    ]);
    assert.equal(active.length, 1);
    assert.equal(active[0].toString(), "Unique passage");
    h.page.window.document.querySelector("p").textContent =
      "Unique passage Unique passage";
    const later = h.page.window.document.createElement("p");
    later.textContent = "Later passage";
    h.page.window.document.body.append(later);
    await h.content({ type: "navigate" });
    states = Object.values((await h.context()).recoveryStatuses);
    assert.deepEqual(states, ["ambiguous", "ambiguous", "matched"]);
  } finally {
    h.close();
  }
});

test("recovery rejects changed source, changed text, navigation, foreign callers and storage failures", async () => {
  const h = await harness("https://claude.ai/chat/destination-id");
  try {
    const target = {
      tabId: 1,
      url: h.page.window.location.href,
      conversation: (await h.context()).conversation,
    };
    const preview = await h.send({ type: "recovery-preview", target, source });
    const message = {
      type: "recovery-confirm",
      target,
      source,
      stamp: preview.stamp,
    };
    await assert.rejects(
      h.send(message, { url: "https://example.com" }),
      /popup or sidebar/,
    );
    h.data[`annotations:${source}`][0].note = "Changed";
    await assert.rejects(h.send(message), /changed/);
    h.data[`annotations:${source}`][0].note = "Keep this note";
    h.page.window.document.querySelector("p").textContent = "Changed text";
    await assert.rejects(h.send(message), /changed/);
    h.page.window.document.querySelector("p").textContent = "Unique passage";
    h.page.window.history.pushState({}, "", "/chat/other-id");
    await assert.rejects(h.send(message), /changed/);
    h.page.window.history.pushState({}, "", "/chat/destination-id");
    h.fail();
    await assert.rejects(h.send(message), /Disk full/);
    assert.equal(h.data[`annotations:${target.conversation}`], undefined);
  } finally {
    h.close();
  }
});

test("sidebar recovery requires preview and explicit confirmation, renders source text safely", async () => {
  const h = await harness();
  const ui = new JSDOM('<div id="app"></div>', {
    url: "https://extension.local/sidebar.html",
    runScripts: "outside-only",
  });
  try {
    h.data[`annotations:${source}`][0].anchor.exact =
      "<img src=x onerror=alert(1)>";
    ui.window.browser = {
      tabs: h.tabs,
      storage: h.storage,
      runtime: { sendMessage: h.send },
    };
    ui.window.eval(sidebarCode);
    await settle();
    const details = ui.window.document.querySelector(".recovery");
    details.open = true;
    await settle();
    const select = details.querySelector("select");
    select.value = source;
    select.dispatchEvent(new ui.window.Event("change"));
    const buttons = details.querySelectorAll("button");
    assert.equal(buttons[2].disabled, true);
    buttons[0].click();
    await settle();
    assert.equal(h.writes, 0);
    assert.equal(details.querySelectorAll("img").length, 0);
    assert.equal(buttons[2].disabled, false);
    buttons[2].click();
    await settle();
    await settle();
    assert.equal(h.writes, 1);
    assert.match(details.textContent, /Linked 3 highlights/);
  } finally {
    ui.window.close();
    h.close();
  }
});

const documentConversation = "chatgpt:conversation:documents";
const documentKey = "chatgpt-file:documents:source-message:2:notes.md";
async function legacyDocumentHarness() {
  const h = await harness("https://chatgpt.com/c/documents");
  h.page.window.document.body.innerHTML = `<div data-user-message-bubble>Before Unique passage After</div><div role="tabpanel" data-tab-id="${documentKey}"><p>Before Unique passage After</p></div>`;
  h.data[`annotations:${documentConversation}`] = [
    sourceRow("legacy", "Unique passage", {
      conversation: documentConversation,
      provider: "chatgpt",
      url: h.page.window.location.href,
      messageId: null,
      scope: "page",
    }),
  ];
  await h.content({ type: "navigate" });
  return {
    h,
    target: {
      tabId: 1,
      url: h.page.window.location.href,
      conversation: documentConversation,
    },
    base: { id: "legacy", destination: "document" },
  };
}

test("legacy source linking previews without writes, requires confirmation, preserves notes and never falls back into a message", async () => {
  const { h, target, base } = await legacyDocumentHarness();
  try {
    const key = `annotations:${documentConversation}`;
    const original = structuredClone(h.data[key][0]);
    assert.equal(
      h.page.window.CSS.highlights.get("ph-custom-123456")?.size || 0,
      0,
    );
    const writes = h.writes;
    const p = await h.send({ ...base, target, type: "source-link-preview" });
    assert.equal(h.writes, writes);
    assert.equal(p.name, "notes.md");
    const result = await h.send({
      ...base,
      target,
      type: "source-link-confirm",
      stamp: p.stamp,
    });
    assert.notEqual(result.id, original.id);
    assert.equal(h.data[key].length, 1);
    const linked = h.data[key][0];
    assert.equal(linked.scope, "document");
    assert.equal(linked.source.key, documentKey);
    assert.equal(linked.note, original.note);
    assert.equal(linked.color, original.color);
    assert.equal(linked.anchor.prefix, "Before ");
    assert.equal(linked.anchor.suffix, " After");
    await h.content({ type: "navigate" });
    assert.equal(h.page.window.CSS.highlights.get("ph-custom-123456").size, 1);
    h.page.window.document.querySelector('[role="tabpanel"]').remove();
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(
      h.page.window.CSS.highlights.get("ph-custom-123456")?.size || 0,
      0,
    );
    assert.equal((await h.context()).sourceStatuses[result.id], "closed");
    await assert.rejects(
      h.send({ ...base, target, type: "source-link-confirm", stamp: p.stamp }),
      /already linked/,
    );
  } finally {
    h.close();
  }
});

test("source linking rejects foreign callers, changed file identity, changed saved note, duplicate quotes and failed writes", async () => {
  const { h, target, base } = await legacyDocumentHarness();
  try {
    const request = { ...base, target, type: "source-link-preview" };
    await assert.rejects(
      h.send(request, { url: target.url }),
      /popup or sidebar/,
    );
    let p = await h.send(request);
    const panel = h.page.window.document.querySelector('[role="tabpanel"]');
    panel.dataset.tabId = documentKey.replace(
      "source-message",
      "another-message",
    );
    await assert.rejects(
      h.send({ ...request, type: "source-link-confirm", stamp: p.stamp }),
      /changed/,
    );
    panel.dataset.tabId = documentKey;
    p = await h.send(request);
    h.data[`annotations:${documentConversation}`][0].note = "New saved note";
    await assert.rejects(
      h.send({ ...request, type: "source-link-confirm", stamp: p.stamp }),
      /changed/,
    );
    panel.append(panel.firstChild.cloneNode(true));
    await assert.rejects(h.send(request), /more than once/);
    panel.lastChild.remove();
    p = await h.send(request);
    const before = structuredClone(h.data);
    h.fail();
    await assert.rejects(
      h.send({ ...request, type: "source-link-confirm", stamp: p.stamp }),
      /Disk full/,
    );
    assert.deepEqual(h.data, before);
  } finally {
    h.close();
  }
});

test("explicit conversation linking excludes open files and recovery deliberately drops original file identity", async () => {
  const { h, target, base } = await legacyDocumentHarness();
  try {
    const request = {
      ...base,
      destination: "conversation",
      target,
      type: "source-link-preview",
    };
    const p = await h.send(request);
    assert.equal(p.name, "Conversation messages");
    const result = await h.send({
      ...request,
      type: "source-link-confirm",
      stamp: p.stamp,
    });
    const row = h.data[`annotations:${documentConversation}`][0];
    assert.equal(row.scope, "conversation");
    assert.equal(row.source, undefined);
    await h.content({ type: "navigate" });
    const range = [...h.page.window.CSS.highlights.get("ph-custom-123456")][0];
    assert.ok(
      range.startContainer.parentElement.closest("[data-user-message-bubble]"),
    );
    h.page.window.document.querySelector("[data-user-message-bubble]").remove();
    assert.equal(
      (await h.content({ type: "scroll", id: result.id })).ok,
      false,
    );
    const documentRow = {
      ...row,
      scope: "document",
      source: { kind: "chatgpt-file", key: documentKey, name: "notes.md" },
    };
    const copied = recoveryCopies([documentRow], [], {
      conversation: "web:https://example.com/",
      provider: "web",
      url: "https://example.com/",
      title: "Destination",
    }).rows[0];
    assert.equal(copied.scope, "page");
    assert.equal(copied.source, undefined);
  } finally {
    h.close();
  }
});

test("source-choice UI preserves drafts, allows cancellation and only writes after confirmation", async () => {
  const { h } = await legacyDocumentHarness();
  const ui = new JSDOM('<div id="app"></div>', {
    url: "https://extension.local/sidebar.html",
    runScripts: "outside-only",
  });
  try {
    ui.window.browser = {
      tabs: h.tabs,
      storage: h.storage,
      runtime: { sendMessage: h.send },
    };
    ui.window.eval(sidebarCode);
    await settle();
    ui.window.document.querySelector(".highlight-card .editor").open = true;
    await settle();
    const choices = ui.window.document.querySelector(".source-choice");
    const button = (text) =>
      [...choices.querySelectorAll("button")].find(
        (b) => b.textContent === text,
      );
    const note = ui.window.document.querySelector(".highlight-card textarea");
    note.value = "Unsaved note";
    note.dispatchEvent(new ui.window.Event("input"));
    const writes = h.writes;
    button("Link to open document").click();
    await settle();
    assert.match(choices.textContent, /Save your note/);
    assert.equal(h.writes, writes);
    ui.window.document.querySelector(".save-note").click();
    await settle();
    button("Link to open document").click();
    await settle();
    assert.equal(button("Confirm source").hidden, false);
    button("Cancel").click();
    assert.equal(
      h.data[`annotations:${documentConversation}`][0].scope,
      "page",
    );
    button("Link to open document").click();
    await settle();
    button("Confirm source").click();
    await settle();
    assert.equal(
      h.data[`annotations:${documentConversation}`][0].scope,
      "document",
    );
    assert.equal(
      h.data[`annotations:${documentConversation}`][0].note,
      "Unsaved note",
    );
  } finally {
    ui.window.close();
    h.close();
  }
});
