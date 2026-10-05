import { colorValue } from "./colors.js";
import { element, website } from "./sidebar-ui.js";
import { LIBRARY_KEY, readConversation } from "./storage.js";
import { searchHighlights } from "./highlight-search.js";

export function makeSearch({
  browser,
  jump,
  onActive,
  selection,
  filterRows = async () => (row) => !row.archived,
}) {
  const node = element("section", { className: "search" });
  const label = element("label", {
    className: "search-label",
    text: "Search saved highlights",
  });
  const field = element("div", { className: "search-field" });
  const input = element("input", {
    attrs: {
      type: "search",
      placeholder: "Find a quote, note, or page",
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
  results.append(status, list, more);
  node.append(label, field, results);

  let timer;
  let version = 0;
  let cursor = null;
  let count = 0;
  let busy = false;
  let summaries = null;

  function reset() {
    clearTimeout(timer);
    ++version;
    cursor = null;
    count = 0;
    busy = false;
    summaries = null;
    list.replaceChildren();
    more.hidden = true;
    results.hidden = !input.value.trim();
    clear.hidden = !input.value;
    onActive(!results.hidden);
    if (!results.hidden) status.textContent = "Searching…";
  }

  function resultNode(row) {
    const item = element("li", { className: "search-result" });
    item.style.setProperty("--accent", colorValue(row.color));
    const source = element("span", {
      className: "search-result-source",
      text: row.sourceName
        ? `${website(row.url)} · ${row.sourceName}`
        : website(row.url),
    });
    const title = element("span", {
      className: "search-result-title",
      text: row.title || row.url || "Saved page",
    });
    const quote = element("span", {
      className: "search-result-quote",
      text: row.quote,
    });
    const button = element("button", {
      className: "search-result-button",
      attrs: { type: "button" },
      on: { click: () => void jump(row) },
    });
    button.append(source, title, quote);
    if (selection) item.append(selection.checkbox(row));
    item.append(button);
    if (row.note)
      item.append(
        element("p", { className: "search-result-note", text: row.note }),
      );
    if (row.closeMatch)
      item.append(
        element("p", {
          className: "search-result-match",
          text: "Close spelling match",
        }),
      );
    return item;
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
      const response = await searchHighlights(
        summaries,
        readConversation,
        query,
        position,
        () => token !== version,
        include,
      );
      if (token !== version) return;
      const batch = response.results || [];
      list.append(...batch.map(resultNode));
      count += batch.length;
      cursor = response.next;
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

  function schedule() {
    reset();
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
    active: () => !results.hidden,
    refresh() {
      if (input.value.trim()) schedule();
    },
  };
}
