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

throw new Error("The local AI editor controls have been retired after failing usefulness checks. Use scripts/browser-smoke.js --editor for the supported UI, or a standalone native evaluator for model research.");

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
const modelSwitching = process.argv.includes("--models");
const expressionLearning = process.argv.includes("--expression");
const passage = expressionLearning ? "a piece of cake" : shortContext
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
if (expressionLearning) context.after = "This task is very easy to do. এই কাজটি খুব সহজ।";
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
  if (modelSwitching) {
    await promisify(execFile)(setup, ["--install-recall", "--model=qwen2.5-0.5b-q8", `--support-root=${support}`, `--assets-root=${assets}`, `--chromium-id=${extensionId}`]);
  }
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
    ...(expressionLearning ? { context } : {}),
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
    const state = await evaluate(panel, '({status:document.querySelector(".local-recall .recall-status").textContent, busy:document.querySelector(".local-recall button").disabled})');
    if (state.status.startsWith("Ready.")) return true;
    if (!state.busy && state.status) throw new Error(state.status);
  });
  if (shortContext && !expressionLearning) {
    await click("Generate recall draft");
    await until(() =>
      evaluate(
        panel,
        'document.querySelector(".local-recall .recall-status").textContent.includes("saved English before/after context")',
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
  if (expressionLearning) {
    await evaluate(panel, `(()=>{const select=document.querySelector('[aria-label="Exercise"]'); select.value='meaning';select.dispatchEvent(new Event('change',{bubbles:true}));})()`);
  }
  if (modelSwitching) {
    await click("Refresh models");
    await until(() => evaluate(panel, `!![...document.querySelector('[aria-label="Local recall model"]').options].find(o=>o.value==='qwen2.5-0.5b-q8')`));
    await evaluate(panel, `(()=>{ const select=document.querySelector('[aria-label="Local recall model"]');select.value='qwen2.5-0.5b-q8';select.dispatchEvent(new Event('change')); })()`);
    await until(() => evaluate(panel, `(async()=> (await chrome.storage.local.get('glint-local-recall-model-v1'))['glint-local-recall-model-v1']==='qwen2.5-0.5b-q8')()`));
  }
  let expectedModel = modelSwitching ? "Qwen2.5-0.5B-Instruct Q8_0 / source-gap-v2" : "Qwen3-0.6B Q8_0 / source-gap-v2";
  if (expressionLearning) expectedModel = expectedModel.replace('source-gap-v2','expression-v1');
  let secondModelRefused = false;
  const started = Date.now();
  await click("Generate recall draft");
  await until(async () => {
    const state = await evaluate(panel, '({ready: !document.querySelector(".recall-proposal").hidden, status: document.querySelector(".local-recall .recall-status").textContent})');
    if (state.ready) return true;
    const status = state.status;
    if (modelSwitching && status.includes("could not find a useful recall phrase")) { secondModelRefused = true; return true; }
    if (!status.startsWith("Generating")) throw new Error(status);
  });
  if (secondModelRefused) {
    assert.deepEqual(await evaluate(panel, '[...document.querySelectorAll(".review-editor > label textarea")].map(t=>t.value)'), ["Existing question", "Existing answer"]);
    await screenshots("qwen25-refusal");
    console.log("Qwen2.5 completed but declined this exercise; manual fields preserved. Testing the switch back to Qwen3.");
    await evaluate(panel, `(()=>{ const select=document.querySelector('[aria-label="Local recall model"]');select.value='qwen3-0.6b-q8';select.dispatchEvent(new Event('change')); })()`);
    await until(() => evaluate(panel, `(async()=> (await chrome.storage.local.get('glint-local-recall-model-v1'))['glint-local-recall-model-v1']==='qwen3-0.6b-q8')()`));
    await click("Generate recall draft");
    await until(() => evaluate(panel, '!document.querySelector(".recall-proposal").hidden'));
    expectedModel = "Qwen3-0.6B Q8_0 / source-gap-v2";
  }
  const duration = Date.now() - started;
  assert.deepEqual(
    await evaluate(
      panel,
      '[...document.querySelectorAll(".review-editor > label textarea")].map(t=>t.value)',
    ),
    ["Existing question", "Existing answer"],
  );
  if (!expressionLearning) assert.equal(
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
  if (!expressionLearning) assert.match(question, /\[blank\]/);
  if (expressionLearning) {
    assert.ok(question.trim());
    assert.match(await evaluate(panel, 'document.querySelector(".recall-expression-source").textContent'), /এই কাজটি/);
    assert.match(await evaluate(panel, 'document.querySelector(".recall-draft-answer").value'), /cake/);
    await evaluate(panel, 'document.querySelector(".recall-advanced").open=true;document.querySelector(".recall-expression-source").open=true');
    assert.equal(await evaluate(panel, '(()=>{const select=document.querySelector(".recall-task-settings select");return select.getBoundingClientRect().width>=select.parentElement.getBoundingClientRect().width-2;})()'), true);
  }
  if (shortContext && !expressionLearning) {
    assert.match(question, /He was trying to provoke me/);
    assert.doesNotMatch(question, /[\p{Script=Bengali}]/u);
  }
  await screenshots("preview");
  const expectedAnswer = expressionLearning ? await evaluate(panel, 'document.querySelector(".recall-draft-answer").value') : passage;
  await evaluate(
    panel,
    'document.querySelector(".recall-proposal textarea").value += "\\nTry recalling before revealing."',
  );
  await click("Accept draft");
  await until(() =>
    evaluate(
      panel,
      'document.querySelector(".local-recall .recall-status").textContent.startsWith("Accepted")',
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
  assert.equal(accepted.review.answer, expectedAnswer);
  assert.equal(accepted.review.enabled, false);
  assert.equal(
    accepted.review.question,
    question + "\nTry recalling before revealing.",
  );
  assert.match(accepted.review.generated.sourceRevision, /^[a-f0-9]{64}$/);
  if (modelSwitching || expressionLearning) assert.equal(accepted.review.generated.model, expectedModel);
  await until(() => evaluate(source, '!!CSS.highlights.get("ph-green")?.size'));
  // Check the new section in both themes and at a narrow popup width.
  await screenshots("saved");
  if (modelSwitching) {
    await evaluate(panel, `(()=>{ const select=document.querySelector('[aria-label="Local recall model"]');select.value='qwen3-0.6b-q8';select.dispatchEvent(new Event('change')); })()`);
    await until(() => evaluate(panel, `(async()=> (await chrome.storage.local.get('glint-local-recall-model-v1'))['glint-local-recall-model-v1']==='qwen3-0.6b-q8')()`));
    await click("Generate recall draft");
    await until(() => evaluate(panel, `!document.querySelector('.recall-proposal').hidden && document.querySelector('.recall-status').textContent.includes('Qwen3-0.6B')`));
    assert.equal((await saved()).review.generated.model, accepted.review.generated.model);
    await click("Discard draft");
    await promisify(execFile)(setup,["--delete-model","--model=qwen2.5-0.5b-q8",`--support-root=${support}`]);
    await click("Refresh models");
    await until(() => evaluate(panel, `![...document.querySelector('[aria-label="Local recall model"]').options].find(o=>o.value==='qwen2.5-0.5b-q8')`));
    assert.equal((await saved()).review.generated.model, accepted.review.generated.model);
    console.log("PASS: two actual models, switching, exact model provenance, deletion and saved-card preservation.");
  }
  await click("Disable local recall");
  assert.equal((await saved()).review.question, accepted.review.question);
  // Manual review still works after disabling the model.
  await evaluate(
    panel,
    'document.querySelector(".review-toggle input").click(); document.querySelector(".save-note").click()',
  );
  await until(async () => (await saved()).review.enabled);
  if (expressionLearning) {
    const pairedText = "What remains to be done?= আর কী কী করা বাকি?get a feature working=feature-টাকে কার্যকরভাবে চালু করাa lightweight model= কম resource ব্যবহার করা ছোট model";
    await evaluate(source, `(()=>{const p=document.createElement('p');p.textContent=${JSON.stringify(pairedText)};document.body.append(p)})()`);
    const pairedRow = {...row,id:"paired-recall-smoke",anchor:{...row.anchor,exact:pairedText,end:pairedText.length},
      context:{...context,heading:"Expression bank",before:"The main issues are grammar, sentence fragments, and lexical retrieval.",after:"manage to do something= শেষ পর্যন্ত কোনো কাজ করতে সক্ষম হওয়া"}};
    assert.equal((await send({type:"save",conversation:row.conversation,annotation:pairedRow})).ok,true);
    await until(()=>evaluate(panel,`(()=>{globalThis.pairCard=[...document.querySelectorAll('.highlight-card')].find(card=>card.querySelector('.quote').textContent===${JSON.stringify(pairedText)});return !!pairCard})()`));
    await evaluate(panel,"pairCard.querySelector('.editor').open=true");
    await until(()=>evaluate(panel,"!!pairCard.querySelector('.local-recall') && !pairCard.querySelector('.local-recall button').disabled"));
    const pairClick=text=>evaluate(panel,`[...pairCard.querySelectorAll('.local-recall button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`);
    await pairClick("Enable local recall");
    await until(()=>evaluate(panel,"pairCard.querySelector('.recall-status').textContent.startsWith('Ready.')"));
    await evaluate(panel,"(()=>{const select=pairCard.querySelector('[aria-label=\"Exercise\"]');select.value='expression';select.dispatchEvent(new Event('change',{bubbles:true}))})()");
    assert.deepEqual(await evaluate(panel,"[...pairCard.querySelector('[aria-label=\"Expression to practise\"]').options].map(option=>option.textContent)"),["What remains to be done?","get a feature working","a lightweight model"]);
    await evaluate(panel,"(()=>{const select=pairCard.querySelector('[aria-label=\"Expression to practise\"]');select.selectedIndex=1;select.dispatchEvent(new Event('change',{bubbles:true}))})()");
    await pairClick("Generate recall draft");
    await until(()=>evaluate(panel,"!pairCard.querySelector('.recall-proposal').hidden"));
    assert.match(await evaluate(panel,"pairCard.querySelector('[aria-label=\"Proposed recall question\"]').value"),/feature-টাকে কার্যকরভাবে চালু করা/);
    assert.equal(await evaluate(panel,"pairCard.querySelector('[aria-label=\"Proposed recall answer\"]').value"),"get a feature working");
    assert.match(await evaluate(panel,"pairCard.querySelector('.recall-status').textContent"),/No model used/);
    await pairClick("Accept draft");
    await until(()=>evaluate(panel,"pairCard.querySelector('.recall-status').textContent.startsWith('Accepted')"));
    await evaluate(panel,"pairCard.querySelector('.save-note').click()");
    const pairedSaved=()=>evaluate(panel,`(async()=> (await chrome.storage.local.get(${JSON.stringify(key)}))[${JSON.stringify(key)}].find(row=>row.id==='paired-recall-smoke'))()`);
    await until(async()=> (await pairedSaved()).review.answer==="get a feature working");
    assert.equal((await pairedSaved()).review.generated,undefined);
    assert.equal((await pairedSaved()).review.enabled,false);
    assert.equal((await pairedSaved()).anchor.exact,pairedText);
    await evaluate(panel,"pairCard.querySelector('.local-recall').open=true;pairCard.querySelector('[aria-label=\"Exercise\"]').value='expression';pairCard.querySelector('[aria-label=\"Exercise\"]').dispatchEvent(new Event('change',{bubbles:true}))");
    await until(()=>evaluate(panel,"!pairCard.querySelector('[aria-label=\"Expression to practise\"]').parentElement.parentElement.hidden"));
    await screenshots("paired-recall");
    console.log("PASS: complete paired-expression chooser, exact Bengali cue/English answer, source preservation and no AI provenance.");
    const studyClick = text => evaluate(panel, `[...pairCard.querySelectorAll('.learning-editor button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`);
    assert.equal(await evaluate(panel, "pairCard.querySelector('.learning-editor').open"), false);
    assert.equal(await evaluate(panel, "pairCard.querySelector('.review-editor').contains(pairCard.querySelector('.learning-editor'))"), false);
    await screenshots("general-highlight-editor");
    await evaluate(panel, "pairCard.querySelector('.learning-editor').open=true");
    await studyClick("Build study sheet");
    await until(()=>evaluate(panel,"pairCard.querySelectorAll('.learning-entry').length===3"));
    assert.deepEqual(await evaluate(panel,"[...pairCard.querySelectorAll('.learning-entry textarea[aria-label^=English][aria-label*=expression]')].map(input=>input.value)"),["What remains to be done?","get a feature working","a lightweight model"]);
    await evaluate(panel, `(()=>{const input=pairCard.querySelector('[aria-label="Usage notes 2"]');input.value='Keep this combined note';input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await studyClick("Enable selected cards for review");
    await studyClick("Save study sheet");
    await until(async()=> (await pairedSaved()).learningSheet?.entries.length===3);
    const sheetBefore=(await pairedSaved()).learningSheet;
    assert.equal(sheetBefore.entries.every(entry=>entry.card.enabled),true);
    assert.equal(new Set(sheetBefore.entries.map(entry=>entry.card.id)).size,3);
    await studyClick("Rebuild study sheet");
    await until(()=>evaluate(panel,"!![...pairCard.querySelectorAll('button')].find(button=>button.textContent==='Apply approved changes')"));
    await studyClick("Apply approved changes"); await studyClick("Save study sheet");
    await until(async()=> (await pairedSaved()).learningSheet.updatedAt>sheetBefore.updatedAt);
    assert.equal((await pairedSaved()).learningSheet.entries[1].notes,'Keep this combined note');
    assert.deepEqual((await pairedSaved()).learningSheet.entries.map(entry=>entry.card.id),sheetBefore.entries.map(entry=>entry.card.id));
    assert.match(await evaluate(panel, "pairCard.querySelector('.learning-summary-state').textContent"), /3 expressions/);
    await evaluate(panel,"pairCard.querySelector('.local-recall').open=false");
    await screenshots("study-sheet");
    await evaluate(panel,"[...document.querySelectorAll('button')].find(button=>button.textContent==='Review').click()");
    await until(()=>evaluate(panel,"![...document.querySelectorAll('button')].find(button=>button.textContent==='Review up to 5 due highlights').disabled"));
    await evaluate(panel,"[...document.querySelectorAll('button')].find(button=>button.textContent==='Review up to 5 due highlights').click()");
    await until(()=>evaluate(panel,"!!document.querySelector('.recall-question')"));
    if (!(await evaluate(panel,"document.querySelector('.recall-question').textContent")).includes('আর কী কী')) {
      await evaluate(panel,"[...document.querySelectorAll('button')].find(button=>button.textContent==='Skip').click()");
      await until(()=>evaluate(panel,"document.querySelector('.recall-question').textContent.includes('আর কী কী')"));
    }
    assert.match(await evaluate(panel,"document.querySelector('.recall-question').textContent"),/আর কী কী/);
    await evaluate(panel,"[...document.querySelectorAll('button')].find(button=>button.textContent==='Reveal passage and answer').click()");
    await until(()=>evaluate(panel,"document.querySelector('.review-session button').hidden"));
    assert.equal(await evaluate(panel,"!![...document.querySelectorAll('summary')].find(summary=>summary.textContent==='View combined study sheet')"),true);
    await evaluate(panel,"[...document.querySelectorAll('button')].find(button=>button.textContent==='Remembered').click()");
    await until(()=>evaluate(panel,"document.querySelector('.recall-question').textContent.includes('feature-টাকে')"));
    const reviewEvents = await evaluate(panel,"(async()=> (await chrome.storage.local.get('glint-review-events-v1'))['glint-review-events-v1'])()");
    assert.equal(reviewEvents.length,1); assert.equal(reviewEvents[0].cardId,sheetBefore.entries[0].card.id);
    const transfer = await page(`chrome-extension://${extensionId}/transfer.html`);
    assert.equal((await evaluate(transfer, "chrome.runtime.sendMessage({type:'export'})")).backup.version,6);
    console.log("PASS: combined sheet, three independent cards, saved edits/IDs preserved on rebuild, review reveal/event and format 6 export.");

  }
  if (process.argv.includes("--discovery")) {
    await evaluate(panel, "[...document.querySelectorAll('button')].find(button=>button.textContent==='Sources').click()");
    const discoveryText = "I'll pop round after work. If you're tied up, we can catch up tomorrow.";
    await evaluate(source, `(()=>{const p=document.createElement('p');p.textContent=${JSON.stringify(discoveryText)};document.body.append(p)})()`);
    const discoveryRow = { ...row, context: undefined, id: "language-discovery-smoke", note: "Preserved discovery note", anchor: { ...row.anchor, exact: discoveryText, end: discoveryText.length } };
    assert.equal((await send({ type: "save", conversation: row.conversation, annotation: discoveryRow })).ok, true);
    await until(()=>evaluate(panel, `(()=>{globalThis.discoveryCard=[...document.querySelectorAll('.highlight-card')].find(card=>card.querySelector('.quote').textContent===${JSON.stringify(discoveryText)});return !!discoveryCard})()`));
    await evaluate(panel, "discoveryCard.querySelector('.editor').open=true");
    await until(()=>evaluate(panel, "!!discoveryCard.querySelector('.learning-editor')"));
    await evaluate(panel, "discoveryCard.querySelector('.learning-editor').open=true");
    const discoveryClick = text => evaluate(panel, `[...discoveryCard.querySelectorAll('.learning-editor button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`);
    await discoveryClick("Add expression");
    await until(()=>evaluate(panel,"discoveryCard.querySelectorAll('.learning-entry').length===1"));
    await evaluate(panel, `(()=>{for(const [label,value] of [['English expression 1','pop round'],['Usage notes 1','Keep my edited usage note']]){const input=discoveryCard.querySelector('[aria-label="'+label+'"]');input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}))}})()`);
    await discoveryClick("Save study sheet");
    const savedDiscovery = () => evaluate(panel, `(async()=> (await chrome.storage.local.get(${JSON.stringify(key)}))[${JSON.stringify(key)}].find(row=>row.id==='language-discovery-smoke'))()`);
    await until(async()=> (await savedDiscovery()).learningSheet?.entries.length===1);
    const originalEntry=(await savedDiscovery()).learningSheet.entries[0];
    await discoveryClick("Model settings"); await discoveryClick("Enable local AI");
    await until(()=>evaluate(panel,"(async()=> (await chrome.storage.local.get('glint-local-recall-enabled-v1'))['glint-local-recall-enabled-v1']===true)()"));
    await evaluate(panel,"discoveryCard.querySelector('.learning-ai').open=false");
    const started=Date.now(); await discoveryClick("Find useful language");
    await until(()=>evaluate(panel,"discoveryCard.querySelectorAll('.discovery-candidate').length>=2"),40000);
    const suggestions=await evaluate(panel,"[...discoveryCard.querySelectorAll('.discovery-candidate label strong')].map(node=>node.textContent)");
    assert.equal((await savedDiscovery()).learningSheet.entries.length,1);
    assert.ok(suggestions.every(expression=>discoveryText.includes(expression)));
    await screenshots("language-discovery");
    await discoveryClick("Select all new suggestions"); await discoveryClick("Add selected to sheet");
    await until(()=>evaluate(panel,`discoveryCard.querySelectorAll('.learning-entry').length===${suggestions.length+1}`));
    await discoveryClick("Save study sheet");
    await until(async()=> (await savedDiscovery()).learningSheet.entries.length===suggestions.length+1);
    const discovered=await savedDiscovery();
    assert.deepEqual(discovered.learningSheet.entries[0],originalEntry);
    assert.equal(discovered.learningSheet.entries.slice(1).every(entry=>!entry.card.enabled && !entry.englishMeaning && !entry.example),true);
    assert.deepEqual(discovered.anchor,discoveryRow.anchor); assert.equal(discovered.note,discoveryRow.note);
    assert.deepEqual(discovered.review,discoveryRow.review);
    assert.equal(discovered.learningSheet.entries[1].provenance.expression.model,"Qwen3-0.6B Q8_0 / discovery-v1");
    await command("Page.reload",{},panel);
    await until(()=>evaluate(panel,`!![...document.querySelectorAll('.highlight-card')].find(card=>card.querySelector('.quote').textContent===${JSON.stringify(discoveryText)})`));
    assert.equal((await savedDiscovery()).learningSheet.entries.length,suggestions.length+1);
    console.log(JSON.stringify({ discoveryDurationMs:Date.now()-started,suggestions }));
    console.log("PASS: real language discovery from an ordinary passage, multi-select addition preserving edits/IDs, explicit save/reload and opt-in review.");
  }
  if (process.argv.includes("--external")) {
    // Manually authored fixture response: workflow acceptance, not model accuracy.
    await evaluate(panel, "[...document.querySelectorAll('button')].find(button=>button.textContent==='Sources').click()");
    const externalText = "I'm flat out, but I'll give it a go.";
    const externalRow = { ...row, id: "external-learning-smoke", context: undefined,
      note: "Preserved private note", anchor: { ...row.anchor, exact: externalText, end: externalText.length } };
    assert.equal((await send({ type: "save", conversation: row.conversation, annotation: externalRow })).ok, true);
    const findExternal = `(()=>{globalThis.externalCard=[...document.querySelectorAll('.highlight-card')].find(card=>card.querySelector('.quote').textContent===${JSON.stringify(externalText)});return !!externalCard})()`;
    const openExternal = async () => {
      await until(()=>evaluate(panel, findExternal));
      await evaluate(panel, "externalCard.querySelector('.editor').open=true");
      await until(()=>evaluate(panel, "!!externalCard.querySelector('.learning-exchange')"));
      await evaluate(panel, "externalCard.querySelector('.learning-editor').open=true;externalCard.querySelector('.learning-exchange').open=true");
    };
    const externalClick = text => evaluate(panel, `[...externalCard.querySelectorAll('.learning-editor button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`);
    const externalSaved = () => evaluate(panel, `(async()=> (await chrome.storage.local.get(${JSON.stringify(key)}))[${JSON.stringify(key)}].find(row=>row.id==='external-learning-smoke'))()`);
    await openExternal(); await externalClick("Prepare learning request");
    await until(()=>evaluate(panel, "externalCard.querySelector('[aria-label=\"Learning request to copy\"]').value.includes('SOURCE JSON:')"));
    const request = await evaluate(panel, "JSON.parse(externalCard.querySelector('[aria-label=\"Learning request to copy\"]').value.split('SOURCE JSON:\\n')[1])");
    const preparedText = await evaluate(panel, "externalCard.querySelector('[aria-label=\"Learning request to copy\"]').value");
    assert.equal(preparedText.includes(externalRow.note), false);
    await command("Page.bringToFront", {}, panel);
    await externalClick("Copy learning request");
    await until(()=>evaluate(panel,"externalCard.querySelector('.learning-exchange').textContent.includes('Learning request copied')"));
    const response = JSON.stringify({ version:1, requestId:request.requestId, sourceRevision:request.sourceRevision, sheetRevision:request.sheetRevision,
      entries: [{ entryId:"", expression:"flat out", occurrence:0, englishMeaning:"extremely busy", banglaMeaning:"খুব ব্যস্ত", example:"I've been flat out all morning.", notes:"" },
        { entryId:"", expression:"give it a go", occurrence:0, englishMeaning:"try something", banglaMeaning:"চেষ্টা করে দেখা", example:"I'll give it a go tomorrow.", notes:"" }] });
    await evaluate(panel, `(()=>{const input=externalCard.querySelector('[aria-label="AI assistant JSON response"]');input.value=${JSON.stringify(response)};input.dispatchEvent(new Event('input',{bubbles:true}))})()`);
    await until(()=>evaluate(panel, `(async()=> (await chrome.storage.local.get(${JSON.stringify(`glint-editor-draft:${JSON.stringify([row.conversation, externalRow.id])}`)}))[${JSON.stringify(`glint-editor-draft:${JSON.stringify([row.conversation, externalRow.id])}`)}]?.learningExchange?.response===${JSON.stringify(response)})()`));
    await command("Page.reload", {}, panel); await openExternal();
    await until(()=>evaluate(panel, `externalCard.querySelector('[aria-label="AI assistant JSON response"]').value===${JSON.stringify(response)}`));
    await externalClick("Preview assistant suggestions");
    await until(()=>evaluate(panel,"externalCard.querySelectorAll('.learning-proposal').length===2"));
    assert.equal(await evaluate(panel,"externalCard.querySelectorAll('.learning-proposal input:checked').length"),0);
    await evaluate(panel,"externalCard.querySelector('.learning-source').open=true;externalCard.querySelector('.learning-exchange .learning-source').open=true");
    await screenshots("external-learning");
    await evaluate(panel,"externalCard.querySelectorAll('.learning-proposal input').forEach(input=>{input.checked=true;input.dispatchEvent(new Event('change'))})");
    await externalClick("Apply approved changes");
    await until(()=>evaluate(panel,"externalCard.querySelectorAll('.learning-entry').length===2"));
    await externalClick("Save study sheet"); await until(async()=> (await externalSaved()).learningSheet?.entries.length===2);
    const savedExternal = await externalSaved();
    assert.equal(savedExternal.learningSheet.entries.every(entry=>!entry.card.enabled),true);
    assert.equal(savedExternal.learningSheet.entries[0].provenance.englishMeaning.model,"External AI (unverified)");
    assert.equal(savedExternal.learningSheet.entries[0].banglaMeaning,"খুব ব্যস্ত");
    assert.equal(savedExternal.note,externalRow.note); assert.deepEqual(savedExternal.anchor,externalRow.anchor);
    assert.deepEqual(savedExternal.review,externalRow.review);
    await command("Page.reload", {}, panel); await openExternal();
    await until(()=>evaluate(panel,"externalCard.querySelectorAll('.learning-entry').length===2"));
    console.log("PASS: external assistant request/response restoration, multiple bilingual proposals, explicit field approval, source/card preservation and save/reload. Fixture response was manually authored; no cloud inference claim.");
  }
  console.log(
    JSON.stringify(
      {
        durationMs: duration,
        ...(modelSwitching ? { secondModelRefused } : {}),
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
        ...(modelSwitching ? { secondModelRefused } : {}),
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
