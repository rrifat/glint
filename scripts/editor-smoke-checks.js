import assert from "node:assert/strict";

// Shared installed-browser acceptance. Responses below are authored fixtures;
// this verifies editing/transport, not any assistant's teaching quality.
export async function runEditorSmoke({
  evaluate,
  row,
  capture = async () => {},
  copyRequest,
}) {
  const call = (message) =>
    evaluate(
      `(globalThis.browser??globalThis.chrome).runtime.sendMessage(${JSON.stringify(message)})`,
    );
  const until = async (check) => {
    for (let i = 0; i < 100; i++) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error("Editor acceptance did not complete");
  };
  let card;
  const tab = (key) =>
    evaluate(
      `${card}.querySelector('[role=tab][data-section=${key}]').click()`,
    );
  const click = (text) =>
    evaluate(
      `[...${card}.querySelectorAll('button')].find(button=>button.textContent===${JSON.stringify(text)}).click()`,
    );
  const edit = (label, value) =>
    evaluate(
      `(()=>{const input=${card}.querySelector('[aria-label='+${JSON.stringify(JSON.stringify(label))}+']');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}))})()`,
    );
  const choose = (label, value) =>
    evaluate(
      `(()=>{const select=document.querySelector('[aria-label='+${JSON.stringify(JSON.stringify(label))}+']');select.value=${JSON.stringify(value)};select.dispatchEvent(new Event('change',{bubbles:true}))})()`,
    );
  const saved = async (id) =>
    evaluate(
      `(async()=>((await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}]||[]).find(row=>row.id===${JSON.stringify(id)}))()`,
    );
  await evaluate(
    "(()=>{[...document.querySelectorAll('.view-navigation button')].find(button=>button.textContent==='Sources').click();document.querySelector('.search-clear').click()})()",
  );
  const bankText =
    "What remains to be done? = আর কী কী করা বাকি?\nget a feature working = feature-টাকে কার্যকরভাবে চালু করা\na lightweight model = কম resource ব্যবহার করা ছোট model";
  card = `([...document.querySelectorAll('.current .highlight-card')].find(card=>card.querySelector('.quote').textContent===${JSON.stringify(bankText)}))`;
  const bank = {
    ...row,
    id: "editor-workflow-bank",
    color: "green",
    note: "Keep the general note",
    createdAt: Date.now(),
    anchor: { ...row.anchor, exact: bankText, start: 0, end: bankText.length },
    review: {
      enabled: false,
      enabledAt: 1,
      updatedAt: 1,
      question: "General saved question",
      answer: "General saved answer",
    },
  };
  delete bank.learningSheet;
  assert.equal(
    (
      await call({
        type: "save",
        conversation: bank.conversation,
        annotation: bank,
      })
    ).ok,
    true,
  );
  await until(() => evaluate(`!!${card}`));
  await evaluate(`${card}.querySelector('.editor').open=true`);
  await until(() =>
    evaluate(`${card}.querySelectorAll('[role=tab]').length===4`),
  );
  assert.equal(
    await evaluate(
      `${card}.querySelectorAll('[role=tabpanel]:not([hidden])').length`,
    ),
    1,
  );
  assert.equal(
    await evaluate(
      `${card}.querySelector('[role=tab][aria-selected=true]').dataset.section`,
    ),
    "note",
  );
  assert.equal(
    await evaluate(
      `${card}.querySelector('.local-recall,.learning-ai,.language-discovery')===null`,
    ),
    true,
  );
  await capture("note", card);
  await edit("Highlight note", "Keep my unsaved note across tabs");
  await tab("topics");
  await edit("New topic name", "Useful browsing");
  await click("Create topic");
  await until(() =>
    evaluate(
      `${card}.querySelector('.collection-options input:checked')!==null`,
    ),
  );
  await capture("topics", card);
  await tab("review");
  await edit("Recall question", "What should I keep from this passage?");
  await edit("Recall answer", "My own useful takeaway.");
  await capture("review", card);
  await evaluate(
    `${card}.querySelector('[role=tab][data-section=review]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))`,
  );
  assert.equal(
    await evaluate("document.activeElement.dataset.section"),
    "topics",
  );
  await tab("note");
  assert.equal(
    await evaluate(
      `${card}.querySelector('[aria-label="Highlight note"]').value`,
    ),
    "Keep my unsaved note across tabs",
  );
  await click("Save changes");
  await until(
    async () =>
      (await saved(bank.id)).note === "Keep my unsaved note across tabs",
  );
  const common = await saved(bank.id);
  assert.equal(common.review.question, "What should I keep from this passage?");
  assert.equal(common.review.enabled, false);
  await tab("english");
  assert.equal(
    await evaluate(`${card}.querySelector('.editor-footer').hidden`),
    true,
  );
  await click("Build study sheet");
  await until(() =>
    evaluate(`${card}.querySelectorAll('.learning-entry').length===3`),
  );
  await edit("Usage notes 2", "Preserve this study edit");
  await tab("note");
  await edit("Highlight note", "Discard only this general note");
  await click("Discard changes");
  await evaluate(`${card}.querySelector('.editor').open=true`);
  await tab("english");
  assert.equal(
    await evaluate(
      `${card}.querySelector('[aria-label="Usage notes 2"]').value`,
    ),
    "Preserve this study edit",
  );
  await click("Enable selected cards for review");
  await click("Save study sheet");
  await until(
    async () => (await saved(bank.id)).learningSheet?.entries.length === 3,
  );
  const sheet = (await saved(bank.id)).learningSheet;
  assert.equal(
    sheet.entries.every((entry) => entry.card.enabled),
    true,
  );
  assert.equal((await saved(bank.id)).note, common.note);
  assert.deepEqual((await saved(bank.id)).review, common.review);
  await capture("english", card);
  await evaluate(`${card}.querySelector('.learning-exchange').open=true`);
  await capture("assistant-copy", card);
  if (copyRequest) await copyRequest(card);
  else await click("Copy request");
  await until(() =>
    evaluate(
      `${card}.querySelector('[aria-label="Learning request to copy"]').value.includes('SOURCE JSON:')`,
    ),
  );
  await until(() =>
    evaluate(
      `${card}.querySelector('.exchange-step:not([hidden])').dataset.step==='2'||!${card}.querySelector('.exchange-request').hidden&&!${card}.querySelector('.exchange-request').nextElementSibling.hidden`,
    ),
  );
  if (
    await evaluate(
      `${card}.querySelector('.exchange-step:not([hidden])').dataset.step==='1'`,
    )
  ) {
    console.log(
      "Clipboard unavailable to browser automation; exercising the explicit manual-copy continuation.",
    );
    await click("I've copied the request");
  } else
    console.log(
      "PASS: Copy request advances to Paste with the request on the clipboard.",
    );
  await until(() =>
    evaluate(
      `${card}.querySelector('.exchange-step:not([hidden])').dataset.step==='2'`,
    ),
  );
  await capture("assistant-paste", card);
  const copiedRequest = await evaluate(
    `${card}.querySelector('[aria-label="Learning request to copy"]').value`,
  );
  await edit("Assistant reply", copiedRequest);
  await click("Review suggestions");
  await until(() =>
    evaluate(
      `${card}.querySelector('.exchange-status').textContent.includes("This is Glint's request")`,
    ),
  );
  assert.equal(
    await evaluate(
      `${card}.querySelector('.exchange-step:not([hidden])').dataset.step`,
    ),
    "2",
  );
  assert.equal(
    await evaluate(`${card}.querySelectorAll('.learning-proposal').length`),
    0,
  );
  assert.deepEqual((await saved(bank.id)).learningSheet, sheet);
  const request = await evaluate(
    `JSON.parse(${card}.querySelector('[aria-label="Learning request to copy"]').value.split('SOURCE JSON:\\n')[1])`,
  );
  const envelope = {
    version: 1,
    requestId: request.requestId,
    sourceRevision: request.sourceRevision,
    sheetRevision: request.sheetRevision,
  };
  const response =
    "Here are the suggestions for your three expressions.\n\n" +
    request.existingEntries
      .map(
        (entry, index) =>
          "```json\n" +
          JSON.stringify({
            ...envelope,
            entries: [
              {
                entryId: entry.entryId,
                expression: entry.expression,
                occurrence: 0,
                englishMeaning: [
                  "What tasks are still unfinished",
                  "Make a feature function correctly",
                  "A small model that uses few resources",
                ][index],
                banglaMeaning: "",
                example: "",
                notes: "",
              },
            ],
          }) +
          "\n```",
      )
      .join("\n\nNext expression:\n\n") +
    "\n\nReview these suggestions before saving them.";
  await edit("Assistant reply", response);
  await click("Review suggestions");
  await until(() =>
    evaluate(`${card}.querySelectorAll('.learning-proposal').length===3`),
  );
  assert.equal(
    await evaluate(
      `${card}.querySelector('.exchange-step:not([hidden])').dataset.step`,
    ),
    "3",
  );
  assert.equal(
    await evaluate(
      `${card}.querySelectorAll('.exchange-suggestions .learning-proposal').length`,
    ),
    3,
  );
  await capture("assistant-review", card);
  assert.equal(
    await evaluate(
      `${card}.querySelectorAll('.learning-proposal input:checked').length`,
    ),
    0,
  );
  await evaluate(
    `${card}.querySelectorAll('.learning-proposal input').forEach(input=>{input.checked=true;input.dispatchEvent(new Event('change'))})`,
  );
  await click("Add approved suggestions to sheet");
  await until(() =>
    evaluate(
      `${card}.querySelector('[aria-label="English meaning 2"]').value==='Make a feature function correctly'`,
    ),
  );
  assert.equal(
    await evaluate(`${card}.querySelector('.learning-exchange').open`),
    false,
  );
  assert.equal(
    await evaluate("document.activeElement.textContent"),
    "Save study sheet",
  );
  await click("Save study sheet");
  await until(
    async () =>
      (await saved(bank.id)).learningSheet.entries[1].englishMeaning ===
      "Make a feature function correctly",
  );
  const enriched = (await saved(bank.id)).learningSheet;
  assert.deepEqual(
    enriched.entries.map((entry) => entry.card.id),
    sheet.entries.map((entry) => entry.card.id),
  );
  assert.equal(enriched.entries[1].notes, "Preserve this study edit");
  assert.equal(enriched.entries[1].provenance.banglaMeaning.kind, "source");
  await evaluate(`${card}.querySelector('.learning-exchange').open=false`);
  await tab("note");
  const extras = [
    {
      ...row,
      id: "editor-green-hex",
      color: "#20CF55",
      anchor: { ...row.anchor, exact: "Colour lookup fixture green" },
    },
    {
      ...row,
      id: "editor-blue",
      color: "blue",
      anchor: { ...row.anchor, exact: "Colour lookup fixture blue" },
    },
    {
      ...row,
      id: "editor-custom",
      color: "#123456",
      anchor: { ...row.anchor, exact: "Colour lookup fixture custom" },
    },
    {
      ...row,
      id: "editor-archived",
      color: "green",
      archived: true,
      anchor: { ...row.anchor, exact: "Colour lookup fixture archived" },
    },
  ];
  for (const annotation of extras) {
    annotation.anchor.start = 0;
    annotation.anchor.end = annotation.anchor.exact.length;
    assert.equal(
      (await call({ type: "save", conversation: row.conversation, annotation }))
        .ok,
      true,
    );
  }
  await choose("Filter highlights by colour", "#20cf55");
  await until(() =>
    evaluate(
      `document.querySelectorAll('.current .highlight-card').length===2`,
    ),
  );
  await evaluate(
    "(()=>{const input=document.querySelector('#highlight-search');input.value='Colour lookup fixture';input.dispatchEvent(new Event('input',{bubbles:true}))})()",
  );
  await until(() =>
    evaluate(
      "document.querySelectorAll('.search-list .highlight-card').length===1",
    ),
  );
  assert.equal(
    await evaluate("document.querySelector('.search-list .quote').textContent"),
    "Colour lookup fixture green",
  );
  await evaluate("document.querySelector('.search-clear').click()");
  await choose("Archive filter", "archived");
  await until(() =>
    evaluate(
      "document.querySelector('.current .quote')?.textContent==='Colour lookup fixture archived'",
    ),
  );
  await choose("Archive filter", "active");
  await choose("Filter highlights by colour", "#123456");
  await until(() =>
    evaluate(
      "document.querySelector('.current .quote')?.textContent==='Colour lookup fixture custom'",
    ),
  );
  await choose("Filter highlights by colour", "#20cf55");
  await until(() =>
    evaluate(
      "document.querySelectorAll('.current .highlight-card').length===2",
    ),
  );
  const beforeLabels = await evaluate(
    `(async()=> (await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}])()`,
  );
  await evaluate("document.querySelector('.colour-labels').open=true");
  await until(() =>
    evaluate("!!document.querySelector('[aria-label=\"Green purpose\"]')"),
  );
  await evaluate(
    "(()=>{const input=document.querySelector('[aria-label=\"Green purpose\"]');input.value='Ideas';input.dispatchEvent(new Event('input',{bubbles:true}));[...document.querySelectorAll('button')].find(button=>button.textContent==='Save colour labels').click()})()",
  );
  await until(() =>
    evaluate(
      "document.querySelector('[aria-label=\"Filter highlights by colour\"]').selectedOptions[0].textContent==='Green · Ideas'",
    ),
  );
  const afterLabels = await evaluate(
    `(async()=> (await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}])()`,
  );
  assert.deepEqual(afterLabels, beforeLabels);
  await evaluate("document.querySelector('.colour-labels').open=false");
  await capture("colour-filter", null);
  await evaluate("document.querySelector('.clear-colour-filter').click()");
  await until(() =>
    evaluate(
      "document.querySelector('[aria-label=\"Filter highlights by colour\"]').value===''",
    ),
  );
  console.log(
    "PASS: installed editor tabs, keyboard navigation, draft preservation, independent saves, combined sheet/review, copied-request error, approved multipart assistant import, canonical colour/search/archive filters and non-destructive colour purposes. Authored response; no inference.",
  );
}
