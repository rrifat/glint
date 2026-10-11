import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { COLORS, isColor, colorValue } from "./colors.js";
import {
  COLOUR_LABELS_KEY,
  normaliseColourLabels,
  colourCaption,
} from "./colour-filter.js";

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
  const colourLabel = element("label", { text: "Colour" });
  const select = element("select", {
    attrs: { "aria-label": "Filter highlights by colour" },
  });
  colourLabel.append(select);
  const reset = element("button", {
    text: "Clear colour filter",
    className: "clear-colour-filter",
  });
  reset.hidden = true;
  const legend = element("details", { className: "colour-labels" });
  legend.append(element("summary", { text: "Give colours a purpose" }));
  const labelsBody = element("div", { className: "colour-labels-body" });
  const description = element("p", {
    className: "muted",
    text: "Choose your own labels, such as Ideas, To try or Vocabulary. Labels apply to existing colours in this browser; highlights keep their original colours.",
  });
  const labelFields = element("div", { className: "colour-label-fields" });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const save = element("button", {
    text: "Save colour labels",
    className: "primary",
  });
  const discard = element("button", { text: "Discard label changes" });
  const actions = element("div", { className: "colour-label-actions" });
  actions.append(save, discard);
  labelsBody.append(description, labelFields, actions, status);
  legend.append(labelsBody);
  fields.append(archiveLabel, colourLabel);
  node.append(fields, reset, legend);
  let labels = {},
    selected = "",
    dirty = false,
    loading = false,
    loaded = false,
    preferencesReady = false;
  const known = new Set(COLORS.map(colorValue));
  const inputs = new Map(),
    originalInputs = new Map();
  let selectRevision = "";
  const nameOf = (colour) => colourCaption(colour);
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
    if (revision === selectRevision) return;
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
    select.value = selected;
    reset.hidden = !selected;
  }
  function renderLabels() {
    if (!legend.open || dirty || labelFields.contains(document.activeElement))
      return;
    inputs.clear();
    originalInputs.clear();
    labelFields.replaceChildren(
      ...choices().map((colour) => {
        const label = element("label", { className: "colour-label-row" });
        const swatch = element("span", {
          className: "filter-swatch",
          attrs: { "aria-hidden": "true" },
        });
        swatch.style.backgroundColor = colour;
        const name = element("span", { text: nameOf(colour) });
        const input = element("input", {
          attrs: {
            type: "text",
            "aria-label": `${nameOf(colour)} purpose`,
            maxlength: "64",
            placeholder: "Optional purpose",
          },
        });
        input.value = labels[colour] || "";
        originalInputs.set(colour, input.value);
        input.addEventListener("input", () => {
          dirty = true;
          status.textContent = "Unsaved colour labels";
        });
        inputs.set(colour, input);
        label.append(swatch, name, input);
        return label;
      }),
    );
    save.disabled = !preferencesReady;
  }
  function updateChoices(colours) {
    for (const colour of colours)
      if (isColor(colour)) known.add(colorValue(colour));
    renderSelect();
    renderLabels();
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
  select.addEventListener("focus", () => void loadLibraryColours());
  select.addEventListener("change", () => {
    selected = select.value;
    reset.hidden = !selected;
    onChange(selected);
  });
  reset.addEventListener("click", () => {
    selected = select.value = "";
    reset.hidden = true;
    onChange("");
    select.focus();
  });
  legend.addEventListener("toggle", () => {
    if (legend.open) {
      renderLabels();
      void loadLibraryColours();
    }
  });
  save.addEventListener("click", async () => {
    save.disabled = true;
    try {
      const fresh = normaliseColourLabels(
        (await browser.storage.local.get(COLOUR_LABELS_KEY))[COLOUR_LABELS_KEY],
      );
      const submitted = new Map(
        [...inputs].map(([colour, input]) => [colour, input.value]),
      );
      for (const [colour, value] of submitted) {
        if (value === originalInputs.get(colour)) continue;
        if (value.trim()) fresh[colour] = value.trim().slice(0, 64);
        else delete fresh[colour];
      }
      if (Object.keys(fresh).length > 128)
        throw new Error(
          "Up to 128 colours can have purpose labels. Remove an unused label before adding another.",
        );
      await browser.storage.local.set({ [COLOUR_LABELS_KEY]: fresh });
      labels = fresh;
      dirty = [...inputs].some(
        ([colour, input]) => submitted.get(colour) !== input.value,
      );
      for (const [colour, value] of submitted)
        originalInputs.set(colour, value);
      renderSelect();
      renderLabels();
      status.textContent = dirty
        ? "Saved labels · New edits remain unsaved"
        : "Colour labels saved in this browser.";
      onLabels();
    } catch (error) {
      status.textContent = `Not saved: ${error.message}`;
    } finally {
      save.disabled = false;
    }
  });
  discard.addEventListener("click", () => {
    dirty = false;
    renderLabels();
    status.textContent = "Label changes discarded.";
  });
  renderSelect();
  void browser.storage.local
    .get(COLOUR_LABELS_KEY)
    .then((data) => {
      labels = normaliseColourLabels(data[COLOUR_LABELS_KEY]);
      preferencesReady = true;
      updateChoices(Object.keys(labels));
      onLabels();
    })
    .catch((error) => {
      status.textContent = error.message;
      showError(error);
    });
  return {
    node,
    value: () => selected,
    labels: () => labels,
    updateRows(rows) {
      updateChoices(rows.map((row) => row.color));
    },
    libraryChanged() {
      loaded = false;
      if (legend.open || document.activeElement === select)
        void loadLibraryColours();
    },
    updateLabels(value) {
      labels = normaliseColourLabels(value);
      preferencesReady = true;
      updateChoices(Object.keys(labels));
      if (dirty)
        status.textContent =
          "Colour labels changed elsewhere. Your edits are preserved; save or discard them.";
    },
  };
}
