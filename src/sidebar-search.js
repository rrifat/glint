import { element, makeCard, reconcile } from "./sidebar-ui.js";
import { LIBRARY_KEY, readConversation } from "./storage.js";
import { searchHighlights } from "./highlight-search.js";

export function makeSearch({
  browser,
  handlers,
  onActive,
  selection,
  filterRows = async () => (row) => !row.archived,
}) {
  const node = element("section", { className: "search" });
  const label = element("label", {
    className: "search-label visually-hidden",
    text: "Search saved highlights",
  });
  const field = element("div", { className: "search-field" });
  const input = element("input", {
    attrs: {
      type: "search",
      placeholder: "Search quotes, notes and pages",
      autocomplete: "off",
      maxlength: "160",
    },
  });
  label.htmlFor = input.id = "highlight-search";
  const clear = element("button", {
    className: "search-clear",
    text: "Clear",
    attrs: { type: "button", "aria-label": "Clear search" },
  });
  clear.hidden = true;
  field.append(input, clear);
  const results = element("div", { className: "search-results" });
  results.hidden = true;
  const status = element("p", {
    className: "search-status",
    attrs: { role: "status", "aria-live": "polite" },
  });
  const list = element("ol", { className: "search-list" });
  const more = element("button", {
    className: "show-more",
    text: "Show 25 more results",
  });
  more.hidden = true;
  const selectShown = element("button", {
    text: "Select shown results",
    className: "select-search-results",
    on: { click: () => selection.select(loadedRows) },
  });
  selectShown.hidden = !selection?.select;
  results.append(status, selectShown, list, more);
  // The field sits in the header; results replace the main view while active.
  const box = element("div", { className: "search-box" });
  box.append(label, field);
  node.append(results);

  let timer;
  let version = 0;
  let cursor = null;
  let count = 0;
  let busy = false;
  let summaries = null;
  let loadedRows = [];
  const cards = new Map();
  let refreshCount = 25;

  function reset(preserve = false) {
    refreshCount = preserve ? Math.max(refreshCount, count) : 25;
    clearTimeout(timer);
    ++version;
    cursor = null;
    count = 0;
    busy = false;
    summaries = null;
    loadedRows = [];
    selectShown.disabled = true;
    if (!preserve) {
      for (const entry of cards.values()) entry.card.dispose();
      cards.clear();
      list.replaceChildren();
    }
    more.hidden = true;
    results.hidden = !input.value.trim();
    clear.hidden = !input.value;
    onActive(!results.hidden);
    if (!results.hidden) status.textContent = "Searching…";
  }

  function renderRows() {
    const keys = new Set();
    const children = loadedRows.map((row) => {
      const key = JSON.stringify([row.conversation, row.id]);
      keys.add(key);
      let entry = cards.get(key);
      if (!entry) {
        const card = makeCard(row.annotation, {
          ...handlers,
          selection,
          showSource: true,
        });
        const item = element("li", { className: "search-result" });
        const match = element("p", {
          className: "search-result-match",
          text: "Close spelling match",
        });
        card.node.append(match);
        item.append(card.node);
        entry = { item, card, match };
        cards.set(key, entry);
      }
      entry.card.update(row.annotation);
      entry.match.hidden = !row.closeMatch;
      return entry.item;
    });
    for (const key of cards.keys())
      if (!keys.has(key)) {
        cards.get(key).card.dispose();
        cards.delete(key);
      }
    reconcile(list, children);
    selection?.refresh();
  }

  async function loadSummaries() {
    const stored = (await browser.storage.local.get(LIBRARY_KEY))[LIBRARY_KEY];
    if (Array.isArray(stored)) return stored;
    const response = await browser.runtime.sendMessage({ type: "library" });
    if (!response?.ok || !Array.isArray(response.summaries))
      throw new Error(
        "Could not read saved highlights. Reload Glint and try again.",
      );
    return response.summaries;
  }

  async function load() {
    if (busy || !input.value.trim()) return;
    busy = true;
    more.disabled = true;
    const token = version;
    const query = input.value.trim();
    const position = cursor;
    status.textContent = count
      ? `Showing ${count} results · loading more…`
      : "Searching…";
    results.setAttribute("aria-busy", "true");
    try {
      const loaded = summaries || (await loadSummaries());
      if (token !== version) return;
      summaries = loaded;
      const include = await filterRows();
      if (token !== version) return;
      let next = position;
      const batch = [];
      do {
        const response = await searchHighlights(
          summaries,
          readConversation,
          query,
          next,
          () => token !== version,
          include,
          true,
        );
        if (token !== version) return;
        batch.push(...response.results);
        next = response.next;
      } while (next && !position && batch.length < refreshCount);
      loadedRows.push(...batch);
      selectShown.disabled = !loadedRows.length;
      renderRows();
      count = loadedRows.length;
      cursor = next;
      status.textContent = count
        ? `Showing ${count}${cursor ? " or more" : ""} ${count === 1 ? "result" : "results"}`
        : "No saved highlights match this search.";
      more.hidden = !cursor;
    } catch (error) {
      if (token === version) {
        status.textContent = error.message || String(error);
        more.hidden = true;
      }
    } finally {
      if (token === version) {
        busy = false;
        more.disabled = false;
        results.removeAttribute("aria-busy");
      }
    }
  }

  function schedule(preserve = false) {
    reset(preserve === true);
    if (results.hidden || input.isComposing) return;
    timer = setTimeout(() => void load(), 180);
  }
  input.addEventListener("input", schedule);
  input.addEventListener("compositionend", schedule);
  clear.addEventListener("click", () => {
    input.value = "";
    reset();
    input.focus();
  });
  more.addEventListener("click", () => void load());
  return {
    node,
    field: box,
    active: () => !results.hidden,
    refresh() {
      if (input.value.trim()) schedule(true);
    },
  };
}
