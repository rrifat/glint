import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { COLORS, colorValue } from "./colors.js";
import {
  COLOUR_LABELS_KEY,
  normaliseColourLabels,
  colourTitle,
} from "./colour-filter.js";

// A row of colour chips with counts for the current view, plus an
// "Archived" toggle. Colour names are edited in the Colour names panel; this
// row only reads them.
export function makeColourFilter({ onChange, onArchive, onLabels, showError }) {
  const node = element("div", {
    className: "colour-chips",
    attrs: { role: "group", "aria-label": "Filter by colour" },
  });
  let labels = {},
    selected = "",
    archived = false,
    counts = new Map(),
    total = 0,
    revision = "";
  const order = COLORS.map(colorValue);
  function chip({ text, count, swatch, pressed, onClick, className = "" }) {
    const button = element("button", {
      className: `chip${className ? ` ${className}` : ""}`,
      attrs: { type: "button", "aria-pressed": String(pressed) },
      on: { click: onClick },
    });
    if (swatch) {
      const dot = element("span", {
        className: "chip-swatch",
        attrs: { "aria-hidden": "true" },
      });
      dot.style.setProperty("--swatch", swatch);
      button.append(dot);
    }
    button.append(element("span", { className: "chip-name", text }));
    if (count !== undefined)
      button.append(element("span", { className: "chip-count", text: String(count) }));
    return button;
  }
  function render() {
    const colours = [...counts]
      .filter(([, n]) => n > 0)
      .sort(
        ([a, n], [b, m]) =>
          m - n ||
          (order.indexOf(a) + 1 || 99) - (order.indexOf(b) + 1 || 99) ||
          a.localeCompare(b),
      )
      .map(([colour]) => colour);
    if (selected && !colours.includes(selected)) colours.push(selected);
    const next = JSON.stringify([labels, selected, archived, total, colours, [...counts]]);
    if (next === revision) return;
    revision = next;
    node.replaceChildren(
      chip({
        text: "All",
        count: total,
        pressed: !selected,
        onClick: () => choose(""),
        className: "chip-all",
      }),
      ...colours.map((colour) =>
        chip({
          text: colourTitle(colour, labels),
          count: counts.get(colour) || 0,
          swatch: colour,
          pressed: colour === selected,
          onClick: () => choose(colour === selected ? "" : colour),
        }),
      ),
      chip({
        text: "Archived",
        pressed: archived,
        className: "chip-archived",
        onClick: () => {
          archived = !archived;
          render();
          onArchive(archived ? "archived" : "active");
        },
      }),
    );
  }
  function choose(colour) {
    selected = colour ? colorValue(colour) : "";
    render();
    onChange(selected);
  }
  render();
  void browser.storage.local
    .get(COLOUR_LABELS_KEY)
    .then((data) => {
      labels = normaliseColourLabels(data[COLOUR_LABELS_KEY]);
      render();
      onLabels();
    })
    .catch(showError);
  return {
    node,
    value: () => selected,
    archive: () => (archived ? "archived" : "active"),
    labels: () => labels,
    set: choose,
    setCounts(next, sum) {
      counts = next;
      total = sum;
      render();
    },
    updateLabels(value) {
      labels = normaliseColourLabels(value);
      render();
    },
  };
}
