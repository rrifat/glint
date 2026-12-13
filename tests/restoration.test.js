import test from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { build } from "esbuild";
import { createAnchor } from "../src/anchors.js";

const code = (
  await build({
    entryPoints: ["src/content.js"],
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;

async function fixture(
  markup,
  url = "https://gemini.google.com/app/regression",
) {
  const dom = new JSDOM(`<body>${markup}</body>`, {
    url,
    runScripts: "outside-only",
    pretendToBeVisual: true,
  });
  const w = dom.window,
    rows = [],
    messages = [],
    observers = [];
  let ui, listener;
  const attach = w.Element.prototype.attachShadow;
  w.Element.prototype.attachShadow = function (options) {
    ui = attach.call(this, options);
    return ui;
  };
  const Observer = w.MutationObserver;
  w.MutationObserver = class extends Observer {
    constructor(callback) {
      super(callback);
      observers.push(this);
    }
  };
  w.CSS = { highlights: new Map() };
  w.Highlight = class extends Set {
    constructor(...ranges) {
      super(ranges);
    }
  };
  w.Range.prototype.getBoundingClientRect = () => ({ left: 10, bottom: 30 });
  w.Range.prototype.getClientRects = () => [];
  w.Element.prototype.scrollIntoView = function () {
    this.dataset.scrolled = "true";
  };
  w.browser = {
    storage: { onChanged: { addListener() {} } },
    runtime: {
      onMessage: {
        addListener(fn) {
          listener = fn;
        },
      },
      sendMessage: async (msg) => {
        messages.push(msg);
        if (msg.type === "load")
          return {
            ok: true,
            rows: structuredClone(
              rows.filter(
                (row) =>
                  !row.conversation || row.conversation === msg.conversation,
              ),
            ),
          };
        if (msg.type === "saved-colors") return { ok: true, colors: [] };
        if (msg.type === "save") rows.push(structuredClone(msg.annotation));
        if (msg.type === "delete")
          rows.splice(
            rows.findIndex((a) => a.id === msg.id),
            1,
          );
        if (msg.type === "update") {
          // Like the background, only the fields sent are changed.
          const row = rows.find((a) => a.id === msg.id);
          if (msg.color !== undefined) row.color = msg.color;
          if (msg.note !== undefined) row.note = msg.note;
        }
        return { ok: true };
      },
    },
  };
  const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));
  function select(root, quote) {
    const node = root.firstChild,
      range = w.document.createRange();
    const start = node.data.indexOf(quote);
    range.setStart(node, start);
    range.setEnd(node, start + quote.length);
    w.getSelection().removeAllRanges();
    w.getSelection().addRange(range);
    root.dispatchEvent(new w.MouseEvent("mouseup", { bubbles: true }));
    return range;
  }
  w.eval(code);
  await settle();
  return {
    w,
    rows,
    messages,
    // The toolbox is built on first use, so look it up when a test needs it.
    get ui() {
      return ui;
    },
    select,
    settle,
    reload: () => listener({ type: "navigate" }),
    scroll: (id) => listener({ type: "scroll", id }),
    painted: (color = "yellow") => [...w.CSS.highlights.get(`ph-${color}`)],
    close() {
      observers.forEach((o) => o.disconnect());
      dom.window.close();
    },
  };
}

test("Gemini repeated quotes stay in their original messages across writes and replacement", async () => {
  const f = await fixture(
    "<model-response>Original repeated passage.</model-response><model-response>Another repeated passage.</model-response>",
  );
  try {
    const [first, second] = f.w.document.querySelectorAll("model-response");
    f.select(first, "repeated passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.painted()[0].startContainer.parentElement, first);
    f.select(second, "Another");
    f.ui.querySelector('[data-color="blue"]').click();
    await f.settle();
    assert.equal(f.rows.length, 2);
    assert.equal(f.painted()[0].startContainer.parentElement, first);
    f.select(second, "Another");
    f.ui.querySelector(".remove").click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    first.textContent = "Original repeated passage.";
    await f.settle(190);
    assert.equal(f.painted()[0].startContainer.parentElement, first);
    first.remove();
    await f.settle(190);
    assert.equal(f.painted().length, 0, "must not move to the remaining quote");
    f.w.document.body.prepend(first);
    await f.settle(190);
    assert.equal(f.painted()[0].startContainer.parentElement, first);
  } finally {
    f.close();
  }
});

test("identical ID-less messages stay unresolved regardless of mutation order", async () => {
  const f = await fixture(
    "<model-response>Identical passage.</model-response><model-response>Identical passage.</model-response>",
  );
  try {
    const first = f.w.document.querySelector("model-response");
    f.select(first, "Identical passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    assert.equal(f.painted().length, 0);
    assert.match(f.ui.querySelector(".status").textContent, /ambiguous/);
    first.textContent = "Identical passage.";
    await f.settle(190);
    assert.equal(f.painted().length, 0);
    await f.reload();
    assert.equal(f.painted().length, 0);
  } finally {
    f.close();
  }
});

test("a replaced selection cannot silently save or recolour a different passage", async () => {
  const f = await fixture(
    "<model-response>First passage and second passage.</model-response>",
  );
  try {
    const root = f.w.document.querySelector("model-response");
    f.select(root, "First passage");
    root.textContent = "Replacement passage.";
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 0);
    assert.match(
      f.ui.querySelector(".status").textContent,
      /selection changed/i,
    );
    f.select(root, "Replacement");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    f.select(root, "Replacement");
    root.textContent = "Changed passage.";
    f.ui.querySelector('[data-color="blue"]').click();
    await f.settle();
    assert.equal(f.rows[0].color, "yellow");
    assert.match(f.ui.querySelector(".status").textContent, /passage changed/i);
    await f.settle(190);
    assert.equal(f.painted().length, 0);
  } finally {
    f.close();
  }
});

test("restoration runs while Gemini continues streaming", async () => {
  const f = await fixture(
    "<model-response>Saved passage.</model-response><model-response>Streaming</model-response>",
  );
  let interval;
  try {
    const [first, stream] = f.w.document.querySelectorAll("model-response");
    const range = f.select(first, "Saved passage");
    f.rows.push({
      id: "legacy",
      messageId: null,
      scope: "message",
      color: "yellow",
      anchor: createAnchor(first, range),
    });
    await f.reload();
    first.textContent = "Saved passage.";
    interval = setInterval(() => stream.firstChild.appendData("."), 30);
    await f.settle(240);
    assert.equal(f.painted()[0].toString(), "Saved passage");
    assert.equal(f.painted()[0].startContainer, first.firstChild);
  } finally {
    clearInterval(interval);
    f.close();
  }
});

test("range validation retains anchors crossing excluded script text", async () => {
  const f = await fixture(
    "<model-response>Start<script>excluded</script>end</model-response>",
  );
  try {
    const root = f.w.document.querySelector("model-response");
    const range = f.w.document.createRange();
    range.selectNodeContents(root);
    f.rows.push({
      id: "excluded",
      messageId: null,
      scope: "message",
      color: "yellow",
      anchor: createAnchor(root, range),
    });
    await f.reload();
    assert.equal(f.rows[0].anchor.exact, "Startend");
    assert.equal(f.painted().length, 1);
  } finally {
    f.close();
  }
});

test("saved message highlights survive lost selectors and paragraph whitespace changes without rewriting anchors", async () => {
  const f = await fixture(
    '<section data-message-id="original">Before:\n\n“Saved passage”\n\nAfter.</section>',
    "https://chatgpt.com/c/regression",
  );
  try {
    const original = f.w.document.querySelector("section");
    f.select(original, "Saved passage");
    f.ui.querySelector('[data-color="teal"]').click();
    await f.settle();
    const saved = structuredClone(f.rows[0]);
    original.outerHTML =
      "<article>Before:“<strong>Saved passage</strong>”After.</article>";
    await f.settle(190);
    assert.equal(f.painted("teal")[0].toString(), saved.anchor.exact);
    assert.deepEqual(
      f.rows[0],
      saved,
      "restoration must not persist replacement anchors",
    );
    assert.equal((await f.scroll(saved.id)).ok, true);
    assert.equal(f.w.document.querySelector("strong").dataset.scrolled, "true");
    f.select(f.w.document.querySelector("strong"), "Saved passage");
    f.ui.querySelector('[data-color="blue"]').click();
    await f.settle();
    assert.equal(
      f.rows.length,
      1,
      "editing the fallback must not create a duplicate",
    );
    assert.equal(f.rows[0].color, "blue");
    assert.deepEqual(f.rows[0].anchor, saved.anchor);
    await f.reload();
    assert.equal(f.painted("blue")[0].toString(), saved.anchor.exact);
    f.select(f.w.document.querySelector("strong"), "Saved passage");
    f.ui.querySelector(".remove").click();
    await f.settle();
    assert.equal(f.rows.length, 0);
    assert.equal(f.painted("blue").length, 0);
  } finally {
    f.close();
  }
});

test("fallback rechecks uniqueness after duplicate loading, removal and changed context", async () => {
  const f = await fixture(
    '<div data-message-id="original">Before: Saved passage. After.</div>',
    "https://chatgpt.com/c/regression",
  );
  try {
    const root = f.w.document.querySelector("[data-message-id]");
    f.select(root, "Saved passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    root.setAttribute("data-message-id", "replacement");
    await f.settle(190);
    assert.equal(f.painted().length, 1);
    const duplicate = root.cloneNode(true);
    duplicate.removeAttribute("data-message-id");
    duplicate.textContent = "Before:\nSaved passage.\nAfter.";
    f.w.document.body.append(duplicate);
    await f.settle(190);
    assert.equal(
      f.painted().length,
      0,
      "offset proximity and exact whitespace cannot break a context tie",
    );
    assert.match((await f.scroll(f.rows[0].id)).reason, /Multiple passages/);
    duplicate.remove();
    await f.settle(190);
    assert.equal(f.painted().length, 1);
    root.textContent = "Different: Saved passage. After.";
    await f.settle(190);
    assert.equal(f.painted().length, 0);
    assert.match((await f.scroll(f.rows[0].id)).reason, /surrounding text/);
    root.textContent = "Before: Saved  passage. After.";
    await f.settle(190);
    assert.equal(
      f.painted().length,
      0,
      "quote whitespace must still match exactly",
    );
    assert.match((await f.scroll(f.rows[0].id)).reason, /No matching passage/);
    root.textContent = "Before: Saved passage. After.";
    await f.settle(190);
    assert.equal(f.painted().length, 1);
  } finally {
    f.close();
  }
});

test("a returning original message takes precedence over a fallback and never borrows another message's text", async () => {
  const f = await fixture(
    '<div data-message-id="original">Before: Saved passage. After.</div>',
    "https://chatgpt.com/c/regression",
  );
  try {
    const original = f.w.document.querySelector("[data-message-id]");
    f.select(original, "Saved passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    const replacement = original.cloneNode(true);
    replacement.setAttribute("data-message-id", "replacement");
    original.replaceWith(replacement);
    await f.settle(190);
    assert.equal(f.painted()[0].startContainer.parentElement, replacement);
    original.textContent = "The original message has changed.";
    f.w.document.body.append(original);
    await f.settle(190);
    assert.equal(
      f.painted().length,
      0,
      "an available original ID must constrain the match",
    );
    await f.reload();
    assert.equal(f.painted().length, 0);
    original.textContent = "Before: Saved passage. After.";
    await f.settle(190);
    assert.equal(f.painted()[0].startContainer.parentElement, original);
    original.remove();
    await f.settle(190);
    assert.equal(f.painted()[0].startContainer.parentElement, replacement);
  } finally {
    f.close();
  }
});

test("ID-less highlights survive provider selector loss and clear across conversation navigation", async () => {
  const f = await fixture(
    "<model-response>Before: Saved passage. After.</model-response>",
  );
  try {
    const original = f.w.document.querySelector("model-response");
    f.select(original, "Saved passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    original.outerHTML =
      "<article>Before: <b>Saved passage</b>. After.</article>";
    await f.settle(190);
    assert.equal(f.painted()[0].toString(), "Saved passage");
    f.w.history.pushState({}, "", "/app/another-conversation");
    await f.reload();
    assert.equal(
      f.painted().length,
      0,
      "a matching quote in another conversation is insufficient",
    );
    f.w.history.pushState({}, "", "/app/regression");
    await f.reload();
    assert.equal(f.painted()[0].toString(), "Saved passage");
  } finally {
    f.close();
  }
});

const fileKey = (id = "file-message", name = "notes.md") =>
  `chatgpt-file:documents:${id}:2:${name}`;
const preview = (key = fileKey(), text = "Before. A quoted passage. After.") =>
  `<div role="tabpanel" data-tab-id="${key}"><p>${text}</p></div>`;

test("file highlights never move into copied messages or another file, and survive reopening", async () => {
  const f = await fixture(
    '<div data-chatgpt-search-message-ids="user"><p>Before. A quoted passage. After.</p></div>' +
      preview(),
    "https://chatgpt.com/c/documents",
  );
  try {
    const panel = f.w.document.querySelector('[role="tabpanel"]');
    f.select(panel.querySelector("p"), "A quoted passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows[0].scope, "document");
    assert.equal(f.rows[0].source.key, fileKey());
    const saved = JSON.stringify(f.rows);
    assert.equal(
      f.painted()[0].startContainer.parentElement.closest('[role="tabpanel"]'),
      panel,
    );
    panel.remove();
    await f.settle(200);
    assert.equal(
      f.painted().length,
      0,
      "identical quote AND surrounding text in user message must not be used",
    );
    assert.match((await f.scroll(f.rows[0].id)).reason, /original file/);
    f.w.document.body.insertAdjacentHTML(
      "beforeend",
      preview(fileKey("other-message")),
    );
    await f.settle(200);
    assert.equal(
      f.painted().length,
      0,
      "same filename and text from another message is a different source",
    );
    f.w.document.querySelector('[role="tabpanel"]').remove();
    f.w.document.body.append(panel);
    await f.settle(200);
    assert.equal(f.painted().length, 1);
    await f.reload();
    assert.equal(f.painted().length, 1);
    assert.equal(
      JSON.stringify(f.rows),
      saved,
      "restoration must not rewrite source or anchor",
    );
    panel.querySelector("p").textContent = "Changed. A quoted passage. After.";
    await f.settle(200);
    assert.equal(f.painted().length, 0, "changed source context is unresolved");
  } finally {
    f.close();
  }
});

test("file key changes invalidate same-node ranges and selections; duplicate previews fail closed", async () => {
  const f = await fixture(preview(), "https://chatgpt.com/c/documents");
  try {
    const panel = f.w.document.querySelector('[role="tabpanel"]');
    f.select(panel.querySelector("p"), "A quoted passage");
    panel.dataset.tabId = fileKey("other");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 0);
    assert.match(
      f.ui.querySelector(".status").textContent,
      /source document changed/,
    );
    panel.dataset.tabId = fileKey();
    f.select(panel.querySelector("p"), "A quoted passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    panel.dataset.tabId = fileKey("other");
    await f.settle(200);
    assert.equal(f.painted().length, 0);
    panel.dataset.tabId = fileKey();
    f.w.document.body.append(panel.cloneNode(true));
    await f.settle(200);
    assert.equal(
      f.painted().length,
      0,
      "duplicate matching source containers are ambiguous",
    );
    panel.nextElementSibling.remove();
    panel.hidden = true;
    await f.settle(200);
    assert.equal(f.painted().length, 0);
    panel.hidden = false;
    await f.settle(200);
    assert.equal(f.painted().length, 1);
  } finally {
    f.close();
  }
});

test("legacy ChatGPT page highlights await explicit source choice; current message IDs exclude previews", async () => {
  const f = await fixture(
    '<div data-chatgpt-selection-message-id="assistant"><p>Before. A quoted passage. After.</p></div>' +
      preview(),
    "https://chatgpt.com/c/documents",
  );
  try {
    const message = f.w.document.querySelector(
      "[data-chatgpt-selection-message-id]",
    );
    f.select(message.querySelector("p"), "A quoted passage");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows[0].messageId, "assistant");
    assert.equal(f.rows[0].scope, "message");
    message.remove();
    await f.settle(200);
    assert.equal(
      f.painted().length,
      0,
      "missing-message fallback cannot use matching document text",
    );
    f.rows[0].scope = "page";
    f.rows[0].messageId = null;
    await f.reload();
    assert.equal(f.painted().length, 0);
    assert.match((await f.scroll(f.rows[0].id)).reason, /no recorded source/);
    f.w.document.body.append(message);
    await f.settle(200);
    assert.equal(
      f.painted().length,
      0,
      "legacy record cannot guess conversation either",
    );
  } finally {
    f.close();
  }
});

test("unknown previews and selections crossing file boundaries cannot create page-scoped records", async () => {
  const f = await fixture(
    '<aside data-app-shell-focus-area="right-panel"><p>Unsupported text</p></aside>' +
      preview(),
    "https://chatgpt.com/c/documents",
  );
  try {
    f.select(f.w.document.querySelector("aside p"), "Unsupported text");
    assert.equal(f.ui.querySelector(".palette").hidden, true);
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 0);
    const a = f.w.document.querySelector("aside p").firstChild;
    const b = f.w.document.querySelector('[role="tabpanel"] p').firstChild;
    const r = f.w.document.createRange();
    r.setStart(a, 0);
    r.setEnd(b, 8);
    f.w.getSelection().removeAllRanges();
    f.w.getSelection().addRange(r);
    f.w.document.body.dispatchEvent(
      new f.w.MouseEvent("mouseup", { bubbles: true }),
    );
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 0);
  } finally {
    f.close();
  }
});

test("a ChatGPT side chat in the right panel is highlighted like the conversation", async () => {
  // Shape from a signed-in diagnostic: the side chat is a "sidechat" tabpanel
  // inside the right panel, its messages carry data-chatgpt-selection-message-id.
  const f = await fixture(
    '<main><div data-message-id="m1"><p>Main answer about the plan.</p></div></main>' +
      '<aside data-app-shell-focus-area="right-panel"><div role="presentation">' +
      '<div role="tabpanel" data-tab-id="sidechat:abc"><div role="region">' +
      '<div data-chatgpt-selection-message-id="s1"><p>Side chat reply with a passage worth keeping.</p></div>' +
      "</div></div>" +
      '<div role="tabpanel" data-tab-id="canvas:x"><p>Unknown viewer text.</p></div>' +
      "</div></aside>",
    "https://chatgpt.com/c/sidechat",
  );
  try {
    const reply = f.w.document.querySelector('[data-chatgpt-selection-message-id="s1"] p');
    f.select(reply, "passage worth keeping");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    assert.equal(f.rows[0].scope, "message");
    assert.equal(f.rows[0].messageId, "s1");
    assert.equal(f.rows[0].anchor.exact, "passage worth keeping");
    assert.equal(f.painted().length, 1);
    assert.equal(f.painted()[0].startContainer.parentElement, reply);
    await f.reload();
    assert.equal(f.painted().length, 1, "restored after reload");
    // Other content in the right panel stays an unknown preview.
    f.select(f.w.document.querySelector('[data-tab-id="canvas:x"] p'), "Unknown viewer");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
  } finally {
    f.close();
  }
});

test("a note is written and saved inside the toolbox, without opening a tab", async () => {
  const f = await fixture(
    "<div>A plain passage worth keeping for later.</div>",
    "https://example.com/article",
  );
  try {
    const paragraph = f.w.document.querySelector("div");
    f.select(paragraph, "passage worth keeping");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    // Selecting the saved passage again edits it.
    f.select(paragraph, "passage worth keeping");
    await f.settle();
    const button = f.ui.querySelector(".note-button");
    assert.equal(button.hidden, false);
    button.click();
    const field = f.ui.querySelector(".note-panel textarea");
    field.value = "Cite this in the essay";
    f.ui.querySelector(".note-save").click();
    await f.settle(60);
    const update = f.messages.find((m) => m.type === "update");
    assert.deepEqual(
      { id: update.id, note: update.note, color: update.color },
      { id: f.rows[0].id, note: "Cite this in the essay", color: undefined },
    );
    assert.equal(f.rows[0].note, "Cite this in the essay");
    assert.equal(f.rows[0].color, "yellow");
    assert.equal(
      f.messages.some((m) => m.type === "open-organiser"),
      false,
    );
    assert.equal(f.ui.querySelector(".note-panel").hidden, true);
  } finally {
    f.close();
  }
});

// Claude's side chat opens in a dialog that repeats a message from the
// conversation behind it, so the passage is on the page twice with the same
// surrounding words. The copy in the open dialog is drawn; the conversation's
// copy takes over when the dialog closes.
test("a passage repeated in an open side-chat dialog is drawn where it is read", async () => {
  const message = (tag) =>
    `<${tag}><p>Opening words of the reply.</p><p>The authority must approve every pre-registration request.</p><p>Closing words of the reply.</p></${tag}>`;
  const f = await fixture(
    `<main aria-hidden="true">${message('div class="font-claude-response"')}</main>` +
      `<div role="dialog" id="side">${message('div data-testid="assistant-message" id="row-1"')}</div>`,
    "https://claude.ai/chat/side-chat",
  );
  try {
    const doc = f.w.document;
    const quote = "must approve every pre-registration";
    const inDialog = () => doc.querySelector("#side p:nth-child(2)");
    const inMain = () => doc.querySelector("main p:nth-child(2)");
    f.select(inDialog().firstChild.parentElement, quote);
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    assert.equal(f.rows[0].scope, "page");
    assert.equal(f.rows[0].messageId, null);
    assert.equal(f.painted().length, 1);
    assert.equal(f.painted()[0].startContainer.parentElement, inDialog());
    // Closing the side chat: the conversation's copy is drawn.
    const dialog = doc.getElementById("side");
    dialog.remove();
    doc.querySelector("main").removeAttribute("aria-hidden");
    await f.settle(250);
    assert.equal(f.painted().length, 1);
    assert.equal(f.painted()[0].startContainer.parentElement, inMain());
    // Opening it again moves the highlight to the copy being read.
    doc.querySelector("main").setAttribute("aria-hidden", "true");
    doc.body.append(dialog);
    await f.settle(250);
    assert.equal(f.painted().length, 1);
    assert.equal(f.painted()[0].startContainer.parentElement, inDialog());
    // A highlight made in the conversation follows the same rule.
    dialog.remove();
    doc.querySelector("main").removeAttribute("aria-hidden");
    await f.settle(250);
    f.select(doc.querySelector("main p:first-child"), "Opening words");
    f.ui.querySelector('[data-color="blue"]').click();
    await f.settle();
    assert.equal(f.rows[1].scope, "message");
    assert.equal(f.painted("blue")[0].startContainer.parentElement.closest("main") !== null, true);
    doc.body.append(dialog);
    await f.settle(250);
    assert.equal(f.painted("blue").length, 1);
    assert.equal(f.painted("blue")[0].startContainer.parentElement.closest("#side"), dialog);
    // Saved anchors are never rewritten by any of this.
    assert.equal(f.rows[0].anchor.exact, quote);
  } finally {
    f.close();
  }
});

test("without an open dialog, identical passages stay ambiguous", async () => {
  // Over 64 characters on each side, so the saved context matches both copies.
  const lead = "These identical lead-in words are long enough to fill all the saved context. ";
  const tail = " These identical trailing words are long enough to fill all the saved context.";
  const block = `<p>${lead}Repeated passage text.${tail}</p>`;
  const f = await fixture(`<section>${block}</section><section>${block}</section>`, "https://example.com/twins");
  try {
    f.select(f.w.document.querySelector("section p"), "Repeated passage text");
    f.ui.querySelector('[data-color="yellow"]').click();
    await f.settle();
    assert.equal(f.rows.length, 1);
    assert.equal(f.painted().length, 0);
  } finally {
    f.close();
  }
});
