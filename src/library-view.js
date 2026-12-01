import { browser } from "./browser.js";
import { element, makeList } from "./sidebar-ui.js";
import { readConversation } from "./storage.js";
import { colorValue } from "./colors.js";
import { summaryCount, inScope, colourTitle } from "./colour-filter.js";

// Every saved highlight across sites, most recent pages first, in batches of
// 25. Counts come from the library index; only conversations that hold a
// matching highlight are read, and only until the batch is full.
export function makeLibrary({ handlers, labels, showError, onCounts }) {
  const node = element("section", { className: "library-view" });
  node.hidden = true;
  const heading = element("div", { className: "view-heading" });
  const site = element("p", { className: "view-site", text: "Every saved page" });
  const title = element("h2", { className: "view-title", text: "Library" });
  const count = element("p", { className: "view-count", attrs: { role: "status" } });
  const titles = element("div");
  titles.append(site, title);
  heading.append(titles, count);
  const empty = element("p", { className: "empty" });
  empty.hidden = true;
  const list = makeList({ ...handlers, externalPaging: true, showSource: true });
  const more = element("button", { className: "show-more", text: "Show 25 more" });
  more.hidden = true;
  node.append(heading, empty, list.node, more);
  let visible = false,
    token = 0,
    limit = 25,
    colour = "",
    archive = "active";

  async function refresh() {
    if (!visible) return;
    const current = ++token;
    try {
      const library = await browser.runtime.sendMessage({ type: "library" });
      if (!library?.ok)
        throw new Error(library?.error || "Could not read saved highlights.");
      if (current !== token) return;
      const summaries = library.summaries || [];
      const counts = new Map();
      let all = 0;
      for (const summary of summaries) {
        all += summaryCount(summary, archive);
        for (const value of Object.keys(summary.colourCounts || {}))
          counts.set(value, (counts.get(value) || 0) + summaryCount(summary, archive, value));
      }
      onCounts(counts, all);
      const total = colour ? counts.get(colour) || 0 : all;
      const matching = summaries
        .filter((summary) => summaryCount(summary, archive, colour) > 0)
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const rows = [];
      for (const summary of matching) {
        if (rows.length >= limit) break;
        const found = (await readConversation(summary.conversation)).filter((row) =>
          inScope(row, { archive, colour }),
        );
        if (current !== token) return;
        rows.push(...found);
      }
      list.update(rows.slice(0, limit));
      const shown = Math.min(rows.length, limit);
      const name = colour ? `${colourTitle(colour, labels())} · ` : "";
      count.textContent = `${name}${total} ${total === 1 ? "highlight" : "highlights"}`;
      title.textContent = archive === "archived" ? "Archived" : "Library";
      empty.hidden = total > 0;
      empty.textContent = colour
        ? "No highlights in this colour yet."
        : archive === "archived"
          ? "Nothing archived."
          : "Highlights you save on any page appear here.";
      more.hidden = shown >= total;
    } catch (error) {
      if (current === token) showError(error);
    }
  }
  more.addEventListener("click", () => {
    limit += 25;
    void refresh();
  });
  return {
    node,
    refresh,
    setArchive(value) {
      archive = value;
      limit = 25;
      void refresh();
    },
    setColour(value) {
      colour = value ? colorValue(value) : "";
      limit = 25;
      void refresh();
    },
    show(value) {
      visible = value;
      node.hidden = !value;
      if (value) void refresh();
      else {
        ++token;
        list.update([]);
      }
    },
  };
}
