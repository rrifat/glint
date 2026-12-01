import { browser } from "./browser.js";
import { element, reconcile } from "./sidebar-ui.js";
import { COLORS, colorValue, colorName } from "./colors.js";
import { SAVED_COLORS_KEY, customColors } from "./saved-colors.js";
import { summaryCount } from "./colour-filter.js";

// The Colour names panel: every colour the user works with, its name and
// count. Choosing a colour filters by it; Name/Rename saves a name that syncs.
export function makeColourNames({ labels, onSelect, onClose, showError }) {
  const node = element("section", {
    className: "colours-view",
    attrs: { "aria-label": "Colour names" },
  });
  node.hidden = true;
  const rowsNode = element("ul", {
    className: "colour-list",
    attrs: { "aria-label": "Your colours" },
  });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const done = element("button", {
    className: "primary",
    text: "Done",
    on: { click: () => onClose() },
  });
  const top = element("div", { className: "panel-head" });
  top.append(element("h2", { text: "Colour names" }), done);
  node.append(
    top,
    element("p", {
      className: "view-description",
      text: "Let each colour stand for something. Name a colour once and the name follows you to your other browsers.",
    }),
    rowsNode,
    status,
  );
  const views = new Map();
  let visible = false,
    token = 0,
    archive = "active";

  function rowView(value) {
    const item = element("li", { className: "colour-row" });
    item.style.setProperty("--row-colour", value);
    const choose = element("button", { className: "colour-choice" });
    const swatch = element("span", {
      className: "colour-row-swatch",
      attrs: { "aria-hidden": "true" },
    });
    const text = element("span", { className: "colour-row-text" });
    const name = element("strong");
    const meta = element("small", { className: "muted" });
    text.append(name, meta);
    choose.append(swatch, text);
    const rename = element("button", { className: "rename-colour" });
    const form = element("form", { className: "colour-rename" });
    form.hidden = true;
    const input = element("input", {
      attrs: { type: "text", maxlength: "64", placeholder: "e.g. Ideas" },
    });
    const save = element("button", {
      className: "primary",
      text: "Save",
      attrs: { type: "submit" },
    });
    const cancel = element("button", {
      text: "Cancel",
      attrs: { type: "button" },
    });
    const message = element("p", {
      className: "muted",
      attrs: { role: "status" },
    });
    form.append(input, save, cancel, message);
    item.append(choose, rename, form);
    let current = { count: 0, label: "" };
    choose.addEventListener("click", () => onSelect(value));
    rename.addEventListener("click", () => {
      form.hidden = false;
      rename.hidden = true;
      input.value = current.label;
      message.textContent = "";
      input.focus();
    });
    const close = () => {
      form.hidden = true;
      rename.hidden = false;
      rename.focus();
    };
    cancel.addEventListener("click", close);
    form.addEventListener("keydown", (event) => {
      if (event.key === "Escape") close();
    });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const result = await browser.runtime.sendMessage({
          type: "colour-labels",
          labels: { [value]: input.value },
        });
        if (!result?.ok)
          throw new Error(result?.error || "Could not save the colour name.");
        current.label = result.labels?.[value] || "";
        update(current);
        close();
      } catch (error) {
        message.textContent = `Not saved: ${error.message}`;
      } finally {
        save.disabled = false;
      }
    });
    function update(next) {
      current = next;
      const plain = colorName(
        COLORS.find((preset) => colorValue(preset) === value) || value,
      );
      name.textContent = next.label || plain;
      meta.textContent = `${next.label ? `${plain} · ` : ""}${next.count} ${next.count === 1 ? "highlight" : "highlights"}`;

      rename.textContent = next.label ? "Rename" : "Name";
      rename.setAttribute(
        "aria-label",
        `${next.label ? "Rename" : "Name"} ${next.label || plain}`,
      );
      input.setAttribute("aria-label", `Name for ${plain}`);
    }
    return { node: item, update };
  }

  async function refresh() {
    if (!visible) return;
    const current = ++token;
    try {
      const [library, stored] = await Promise.all([
        browser.runtime.sendMessage({ type: "library" }),
        browser.storage.local.get(SAVED_COLORS_KEY),
      ]);
      if (!library?.ok)
        throw new Error(library?.error || "Could not read saved highlights.");
      if (current !== token) return;
      const summaries = library.summaries || [];
      const named = labels();
      const counts = new Map();
      for (const summary of summaries)
        for (const value of Object.keys(summary.colourCounts || {}))
          counts.set(
            value,
            (counts.get(value) || 0) + summaryCount(summary, archive, value),
          );
      const order = [
        ...COLORS.map(colorValue),
        ...customColors(stored[SAVED_COLORS_KEY] || []),
      ];
      const rank = (value) =>
        order.includes(value) ? order.indexOf(value) : order.length;
      const colours = [
        ...new Set([
          ...[...counts].filter(([, n]) => n > 0).map(([value]) => value),
          ...Object.keys(named),
          ...customColors(stored[SAVED_COLORS_KEY] || []),
        ]),
      ].sort(
        (a, b) =>
          (counts.get(b) || 0) - (counts.get(a) || 0) ||
          rank(a) - rank(b) ||
          a.localeCompare(b),
      );
      for (const value of views.keys())
        if (!colours.includes(value)) views.delete(value);
      reconcile(
        rowsNode,
        colours.map((value) => {
          if (!views.has(value)) views.set(value, rowView(value));
          const view = views.get(value);
          view.update({ count: counts.get(value) || 0, label: named[value] || "" });
          return view.node;
        }),
      );
      status.textContent = colours.length
        ? ""
        : "Highlight a passage and its colour will appear here.";
    } catch (error) {
      if (current === token) {
        status.textContent = error.message;
        showError(error);
      }
    }
  }
  return {
    node,
    refresh,
    setArchive(value) {
      archive = value;
      void refresh();
    },
    show(value) {
      visible = value;
      node.hidden = !value;
      if (value) void refresh();
      else ++token;
    },
  };
}
