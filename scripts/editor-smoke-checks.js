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
    "(()=>{[...document.querySelectorAll('.view-navigation button')].find(button=>button.textContent.startsWith('This page')).click();document.querySelector('.search-clear').click();const chips=[...document.querySelectorAll('.colour-chips .chip')];chips.find(c=>c.classList.contains('chip-all')).click();const archived=chips.find(c=>c.classList.contains('chip-archived'));if(archived.getAttribute('aria-pressed')==='true')archived.click()})()",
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
  // The editor opens from the card's menu: one note-and-colour section.
  await evaluate(
    `(()=>{${card}.querySelector('.menu-button').click();[...${card}.querySelectorAll('.menu-item')].find(b=>b.textContent==='Edit note and colour').click()})()`,
  );
  await until(() => evaluate(`!!${card}.querySelector('[aria-label="Highlight note"]')`));
  assert.equal(
    await evaluate(`${card}.querySelector('[role=tablist]').hidden`),
    true,
  );
  assert.equal(
    await evaluate(
      `${card}.querySelector('[data-section=review],.review-editor,[data-section=english],.learning-editor,.local-recall,.learning-ai,.language-discovery')===null`,
    ),
    true,
  );
  await capture("note", card);
  await edit("Highlight note", "Keep my unsaved note");
  await click("Save changes");
  await until(
    async () => (await saved(bank.id)).note === "Keep my unsaved note",
  );
  const common = await saved(bank.id);
  assert.deepEqual(common.review, bank.review, "saved review settings are kept");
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
  // Colour chips are found by their colour, not their (possibly named) text.
  const chipFor = (colour) =>
    `[...document.querySelectorAll('.colour-chips .chip')].find(c=>c.querySelector('.chip-swatch')?.style.getPropertyValue('--swatch')===${JSON.stringify(colour)})`;
  // Counts follow the view, so wait for the chip before choosing it.
  const chip = async (colour) => {
    await until(() => evaluate(`!!${chipFor(colour)}`));
    await evaluate(`${chipFor(colour)}.click()`);
  };
  const special = (kind) =>
    evaluate(`document.querySelector('.colour-chips .chip-${kind}').click()`);
  await until(() =>
    evaluate(`!![...document.querySelectorAll('.colour-chips .chip-swatch')].find(s=>s.style.getPropertyValue('--swatch')==='#20cf55')`),
  );
  await chip("#20cf55");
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
  await special("archived");
  await until(() =>
    evaluate(
      "document.querySelector('.current .quote')?.textContent==='Colour lookup fixture archived'",
    ),
  );
  await special("archived");
  await special("all");
  await chip("#123456");
  await until(() =>
    evaluate(
      "document.querySelector('.current .quote')?.textContent==='Colour lookup fixture custom'",
    ),
  );
  await chip("#20cf55");
  await until(() =>
    evaluate(
      "document.querySelectorAll('.current .highlight-card').length===2",
    ),
  );
  const beforeLabels = await evaluate(
    `(async()=> (await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}])()`,
  );
  // Name green from the Colour names panel; the name then labels every view.
  await evaluate(
    "(()=>{document.querySelector('.app-header .menu-button').click();[...document.querySelectorAll('.app-header .menu-item')].find(b=>b.textContent==='Colour names').click()})()",
  );
  await until(() =>
    evaluate("!!document.querySelector('.colours-view [aria-label=\"Name Green\"]')"),
  );
  await evaluate(
    "(()=>{document.querySelector('.colours-view [aria-label=\"Name Green\"]').click();const input=document.querySelector('[aria-label=\"Name for Green\"]');input.value='Ideas';input.closest('form').requestSubmit()})()",
  );
  await until(() =>
    evaluate("!!document.querySelector('.colours-view [aria-label=\"Rename Ideas\"]')"),
  );
  await capture("colours", null);
  await evaluate(
    "[...document.querySelectorAll('.colours-view button')].find(b=>b.textContent==='Done').click()",
  );
  await until(() =>
    evaluate(
      "document.querySelectorAll('.current .highlight-card').length===2 && [...document.querySelectorAll('.current .card-colour-name')].every(tag=>tag.textContent==='Ideas')",
    ),
  );
  const afterLabels = await evaluate(
    `(async()=> (await (globalThis.browser??globalThis.chrome).storage.local.get(${JSON.stringify(`annotations:${row.conversation}`)}))[${JSON.stringify(`annotations:${row.conversation}`)}])()`,
  );
  assert.deepEqual(afterLabels, beforeLabels);
  await capture("colour-filter", null);
  await special("all");
  console.log(
    "PASS: installed card-menu editor, note save/discard keeping review data, colour chips with search and archive, and non-destructive colour names from their panel.",
  );
}
