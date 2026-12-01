import assert from "node:assert/strict";

// Shared installed-browser acceptance for the highlight editor and filters.
export async function runEditorSmoke({
  evaluate,
  row,
  capture = async () => {},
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
    "(()=>{[...document.querySelectorAll('.view-navigation button')].find(button=>button.textContent==='Sources').click();document.querySelector('.search-clear').click();const colour=document.querySelector('.clear-colour-filter');if(!colour.hidden)colour.click();const archive=document.querySelector('[aria-label=\"Archive filter\"]');archive.value='active';archive.dispatchEvent(new Event('change'))})()",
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
    evaluate(`${card}.querySelectorAll('[role=tab]').length===2`),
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
      `${card}.querySelector('[data-section=english],.learning-editor,.local-recall,.learning-ai,.language-discovery')===null`,
    ),
    true,
  );
  await capture("note", card);
  await edit("Highlight note", "Keep my unsaved note across tabs");
  await tab("review");
  await edit("Recall question", "What should I keep from this passage?");
  await edit("Recall answer", "My own useful takeaway.");
  await capture("review", card);
  await evaluate(
    `${card}.querySelector('[role=tab][data-section=review]').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true}))`,
  );
  assert.equal(
    await evaluate("document.activeElement.dataset.section"),
    "note",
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
  // Discard restores the saved note without touching other saved fields.
  await edit("Highlight note", "Discard only this general note");
  await click("Discard changes");
  await evaluate(`${card}.querySelector('.editor').open=true`);
  assert.equal(
    await evaluate(
      `${card}.querySelector('[aria-label="Highlight note"]').value`,
    ),
    common.note,
  );
  assert.deepEqual((await saved(bank.id)).review, common.review);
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
  // Name green from the Colours view; the name then labels every view.
  await evaluate(
    "[...document.querySelectorAll('.view-navigation button')].find(button=>button.textContent==='Colours').click()",
  );
  await until(() =>
    evaluate("!!document.querySelector('.colours-view [aria-label=\"Name Green\"]')"),
  );
  await evaluate(
    "(()=>{document.querySelector('.colours-view [aria-label=\"Name Green\"]').click();const input=document.querySelector('[aria-label=\"Name for Green\"]');input.value='Ideas';input.closest('form').requestSubmit()})()",
  );
  await until(() =>
    evaluate(
      "document.querySelector('[aria-label=\"Filter highlights by colour\"]').selectedOptions[0].textContent==='Green · Ideas'",
    ),
  );
  await until(() =>
    evaluate(
      "document.querySelectorAll('.colours-view .highlight-card').length>=2 && [...document.querySelectorAll('.colours-view .card-colour-name')].every(tag=>tag.textContent==='Ideas')",
    ),
  );
  await capture("colours", null);
  await evaluate(
    "[...document.querySelectorAll('.view-navigation button')].find(button=>button.textContent==='Sources').click()",
  );
  const afterLabels = await evaluate(
    `(async()=> (await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}])()`,
  );
  assert.deepEqual(afterLabels, beforeLabels);
  await capture("colour-filter", null);
  await evaluate("document.querySelector('.clear-colour-filter').click()");
  await until(() =>
    evaluate(
      "document.querySelector('[aria-label=\"Filter highlights by colour\"]').value===''",
    ),
  );
  console.log(
    "PASS: installed editor tabs, keyboard navigation, draft preservation, save/discard, canonical colour/search/archive filters and non-destructive colour names in the Colours view.",
  );
}
