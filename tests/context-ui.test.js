import test from "node:test";
import assert from "node:assert/strict";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
const code = (
  await build({
    stdin: {
      contents:
        'import { makeCard } from "./src/sidebar-ui.js"; globalThis.makeCard=makeCard;',
      resolveDir: process.cwd(),
    },
    bundle: true,
    write: false,
    format: "iife",
  })
).outputFiles[0].text;
test("context disclosure renders safe saved snapshots and updates without replacing note drafts", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  const w = dom.window;
  w.browser = {
    runtime: { sendMessage: async () => ({ ok: true, colors: [] }) },
  };
  try {
    w.eval(code);
    const row = {
      id: "one",
      provider: "web",
      color: "yellow",
      note: "saved note",
      anchor: { exact: "Quote" },
      context: {
        capturedAt: 1,
        method: "generic",
        status: "partial",
        before: "<img src=x onerror=alert(1)>",
        truncated: ["before"],
      },
    };
    const card = w.makeCard(row, {
      drafts: new Map(),
      change: async () => true,
      jump() {},
    });
    w.document.body.append(card.node);
    const context = card.node.querySelector(".saved-context");
    assert.equal(context.querySelector(".context-body").children.length, 0);
    context.open = true;
    context.dispatchEvent(new w.Event("toggle"));
    assert.match(context.textContent, /Some text shortened/);
    assert.equal(context.querySelector("img"), null);
    const editor = card.node.querySelector(".editor");
    editor.open = true;
    editor.dispatchEvent(new w.Event("toggle"));
    const note = card.node.querySelector("textarea");
    note.value = "unsaved";
    note.dispatchEvent(new w.Event("input"));
    card.update({
      ...row,
      context: { ...row.context, before: "Updated snapshot" },
    });
    assert.match(context.textContent, /Updated snapshot/);
    assert.equal(note.value, "unsaved");
    card.update({ ...row, context: undefined });
    assert.match(context.textContent, /No context was captured/);
  } finally {
    w.close();
  }
});

test("saved custom colour resolves after palette loading and stays consistent on unchanged saves", async () => {
  const dom = new JSDOM("<body></body>", { runScripts: "outside-only" });
  const w = dom.window;
  let resolveColours;
  let colours = ["#b2e6bf"];
  let first = true;
  w.browser = { runtime: { sendMessage: async () => {
    if (first) { first = false; return new Promise(resolve => { resolveColours = resolve; }); }
    return {ok:true, colors:colours};
  } } };
  try {
    w.eval(code);
    const row = {id:"saved", conversation:"web:test", color:"#b2e6bf", note:"", anchor:{exact:"Quote"}};
    const card = w.makeCard(row, {drafts:new Map(), change:async()=>true, jump(){}});
    w.document.body.append(card.node);
    const editor = card.node.querySelector('.editor');
    editor.open = true; editor.dispatchEvent(new w.Event('toggle'));
    const select = card.node.querySelector('select');
    const picker = card.node.querySelector('input[type=color]');
    resolveColours({ok:true, colors:colours});
    await new Promise(resolve => setTimeout(resolve,0));
    assert.equal(select.value, '#b2e6bf');
    assert.equal(select.selectedOptions[0].textContent, 'Saved #b2e6bf');
    assert.equal(picker.hidden,true);
    card.update({...row});
    assert.equal(select.value, '#b2e6bf');
    assert.equal(picker.hidden,true);
    select.value='custom'; select.dispatchEvent(new w.Event('change'));
    select.dispatchEvent(new w.Event('focus'));
    await new Promise(resolve => setTimeout(resolve,0));
    card.update({...row});
    assert.equal(select.value,'custom');
    assert.equal(picker.hidden,false);
    select.value='#b2e6bf';select.dispatchEvent(new w.Event('change'));
    colours=[];select.dispatchEvent(new w.Event('focus'));
    await new Promise(resolve => setTimeout(resolve,0));
    assert.equal(select.value,'custom');assert.equal(picker.value,'#b2e6bf');
  } finally { w.close(); }
});
