import { browser } from "./browser.js";
const copy = (value) => JSON.parse(JSON.stringify(value));
const memory = new Map(),
  queues = new Map();
const keyFor = (row) =>
  `glint-editor-draft:${JSON.stringify([row.conversation, row.id])}`;
// Local drafts survive an extension reload; they are excluded from exports/sync
// and removed after Save changes or Discard changes.
const draftStorage = () =>
  browser.storage?.local?.set && browser.storage.local.remove
    ? browser.storage.local
    : browser.storage?.session;
export async function readDraft(row) {
  const key = keyFor(row);
  if (memory.has(key)) return copy(memory.get(key));
  const area = draftStorage();
  let saved = area ? (await area.get(key))[key] : null;
  if (!saved && area === browser.storage?.local && browser.storage?.session) {
    saved = (await browser.storage.session.get(key))[key];
    if (saved) await area.set({ [key]: saved });
  }
  if (!memory.has(key)) memory.set(key, saved || {});
  return copy(memory.get(key));
}
export function writeDraft(row, field, value) {
  const key = keyFor(row),
    previous = queues.get(key) || Promise.resolve();
  const task = previous
    .catch(() => {})
    .then(async () => {
      const draft = await readDraft(row);
      if (value === undefined) delete draft[field];
      else draft[field] = value;
      memory.set(key, draft);
      const area = draftStorage();
      if (area) {
        if (Object.keys(draft).length) await area.set({ [key]: draft });
        else await area.remove(key);
        if (area !== browser.storage?.session && browser.storage?.session)
          await browser.storage.session.remove(key);
      }
      if (!Object.keys(draft).length) memory.delete(key);
    });
  queues.set(key, task);
  void task
    .finally(() => {
      if (queues.get(key) === task) queues.delete(key);
    })
    .catch(() => {});
  return task;
}
