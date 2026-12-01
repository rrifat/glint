import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { COLORS, isColor, colorValue } from "./colors.js";
import {
  COLOUR_LABELS_KEY,
  normaliseColourLabels,
  colourCaption,
} from "./colour-filter.js";

// Archive and colour filters shared by every view. Colour names are edited in
// the Colours view; this control only reads and displays them.
export function makeColourFilter({
  archiveSelect,
  onChange,
  onLabels,
  showError,
}) {
  const node = element("section", {
    className: "highlight-filters",
    attrs: { "aria-label": "Highlight filters" },
  });
  const fields = element("div", { className: "filter-fields" });
  const archiveLabel = element("label", { text: "Show" });
  archiveLabel.append(archiveSelect);
  const colourLabel = element("label", {
    text: "Colour",
    className: "colour-filter-field",
  });
  const select = element("select", {
    attrs: { "aria-label": "Filter highlights by colour" },
  });
  colourLabel.append(select);
  const reset = element("button", {
    text: "Clear colour filter",
    className: "clear-colour-filter",
  });
  reset.hidden = true;
  fields.append(archiveLabel, colourLabel);
  node.append(fields, reset);
  let labels = {},
    selected = "",
    loading = false,
    loaded = false;
  const known = new Set(COLORS.map(colorValue));
  let selectRevision = "";
  const choices = () => [
    ...COLORS.map(colorValue),
    ...[...known]
      .filter((colour) => !COLORS.some((name) => colorValue(name) === colour))
      .sort(),
  ];
  function renderSelect() {
    const revision = JSON.stringify(
      choices().map((colour) => [colour, colourCaption(colour, labels)]),
    );
    if (revision !== selectRevision) {
      selectRevision = revision;
      select.replaceChildren(
        element("option", { text: "All colours", attrs: { value: "" } }),
        ...choices().map((colour) =>
          element("option", {
            text: colourCaption(colour, labels),
            attrs: { value: colour },
          }),
        ),
      );
    }
    select.value = selected;
    reset.hidden = !selected;
  }
  function updateChoices(colours) {
    for (const colour of colours)
      if (isColor(colour)) known.add(colorValue(colour));
    renderSelect();
  }
  async function loadLibraryColours() {
    if (loading || loaded) return;
    loading = true;
    try {
      const result = await browser.runtime.sendMessage({ type: "library" });
      if (!result?.ok)
        throw new Error(result?.error || "Could not load saved colours.");
      updateChoices(
        (result.summaries || []).flatMap((summary) =>
          Object.keys(summary.colourCounts || {}),
        ),
      );
      loaded = true;
    } catch (error) {
      showError(error);
    } finally {
      loading = false;
    }
  }
  function choose(colour) {
    selected = colour ? colorValue(colour) : "";
    if (selected) known.add(selected);
    renderSelect();
    onChange(selected);
  }
  select.addEventListener("focus", () => void loadLibraryColours());
  select.addEventListener("change", () => choose(select.value));
  reset.addEventListener("click", () => {
    choose("");
    select.focus();
  });
  renderSelect();
  void browser.storage.local
    .get(COLOUR_LABELS_KEY)
    .then((data) => {
      labels = normaliseColourLabels(data[COLOUR_LABELS_KEY]);
      updateChoices(Object.keys(labels));
      onLabels();
    })
    .catch(showError);
  return {
    node,
    value: () => selected,
    labels: () => labels,
    set: choose,
    updateRows(rows) {
      updateChoices(rows.map((row) => row.color));
    },
    libraryChanged() {
      loaded = false;
      if (document.activeElement === select) void loadLibraryColours();
    },
    updateLabels(value) {
      labels = normaliseColourLabels(value);
      updateChoices(Object.keys(labels));
    },
  };
}
