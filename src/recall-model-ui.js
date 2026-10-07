import { browser } from "./browser.js";
import { element } from "./sidebar-ui.js";
import { nativeRecall } from "./recall-native.js";
import { requireBackgroundFeature } from "./background-features.js";
import { RECALL_MODEL_KEY, RECALL_MODELS } from "./recall-proposals.js";

export function makeRecallModelPicker({ onChange }) {
  const node = element("div", { className: "recall-model-picker" });
  const select = element("select", {
    attrs: { "aria-label": "Local recall model" },
  });
  const label = element("label", { text: "Model", className: "review-field" });
  label.append(select);
  const refresh = element("button", { text: "Refresh models" });
  const manage = element("a", {
    text: "Manage models in Glint for Mac",
    attrs: { href: "glint-local://models" },
  });
  const note = element("p", { className: "muted", attrs: { role: "status" } });
  node.append(
    label,
    element("div", { className: "recall-model-actions" }),
    note,
  );
  node.querySelector(".recall-model-actions").append(refresh);
  let preferred = "",
    rows = [],
    selected,
    loaded = false,
    version = 0,
    controller,
    disposed = false;
  const render = () => {
    select.replaceChildren(
      element("option", {
        text: selected
          ? `Mac default · ${RECALL_MODELS[selected]?.name || selected}`
          : "Use Mac default",
        attrs: { value: "" },
      }),
    );
    for (const [id, model] of Object.entries(RECALL_MODELS)) {
      const state = rows.find((row) => row.id === id);
      if (state?.ready || id === preferred) {
        const option = element("option", {
          text: model.name + (loaded && !state?.ready ? " · unavailable" : ""),
          attrs: { value: id },
        });
        option.disabled = loaded && !state?.ready;
        select.append(option);
      }
    }
    select.value = preferred;
  };
  render();
  const readPreference = async () => {
    const data = await browser.storage.local.get(RECALL_MODEL_KEY);
    if (disposed) return;
    const value = data[RECALL_MODEL_KEY];
    preferred = value && Object.hasOwn(RECALL_MODELS, value) ? value : "";
    render();
  };
  void readPreference().catch((error) => {
    if (!disposed) note.textContent = error.message;
  });
  const load = async () => {
    if (disposed || controller) return;
    const token = ++version;
    controller = new AbortController();
    refresh.disabled = true;
    note.textContent = "Checking installed models…";
    try {
      await requireBackgroundFeature("localRecall");
      await readPreference();
      if (token !== version || disposed) return;
      const result = await nativeRecall(
        browser,
        { type: "models" },
        { signal: controller.signal, timeout: 5000 },
      );
      if (token !== version || disposed) return;
      if (result.modelManager !== 1 || !Array.isArray(result.models))
        throw new Error(
          "Update Glint for Mac to manage models. Existing Qwen3 recall remains available.",
        );
      rows = result.models.filter((row) =>
        Object.hasOwn(RECALL_MODELS, row.id),
      );
      selected = result.selectedModel;
      loaded = true;
      render();
      note.textContent =
        preferred && !rows.some((row) => row.id === preferred && row.ready)
          ? "Your selected model is unavailable. Download or repair it in Glint for Mac, or choose another model."
          : rows.some((row) => row.ready)
            ? "Choose an installed model and an exercise. Mixed English/Bengali input needs the updated expression-learning helper; model quality must be checked."
            : "No model is ready. Open Glint for Mac → Manage models to download one.";
    } catch (error) {
      if (token === version && !disposed) note.textContent = error.message;
    } finally {
      if (token === version) {
        controller = null;
        refresh.disabled = false;
      }
    }
  };
  select.addEventListener("change", async () => {
    const value = select.value;
    onChange();
    select.disabled = true;
    try {
      await browser.storage.local.set({ [RECALL_MODEL_KEY]: value });
      preferred = value;
      note.textContent =
        "Model choice saved for this browser. Your review fields are unchanged.";
    } catch (error) {
      select.value = preferred;
      note.textContent = error.message;
    } finally {
      if (!disposed) select.disabled = false;
    }
  });
  refresh.addEventListener("click", () => {
    onChange();
    void load();
  });
  return {
    node,
    manage,
    load,
    async id() {
      await readPreference();
      if (
        loaded &&
        preferred &&
        !rows.some((row) => row.id === preferred && row.ready)
      )
        throw new Error(
          "Your selected model is unavailable. Download or repair it in Glint for Mac, then refresh models.",
        );
      return preferred;
    },
    stop() {
      ++version;
      controller?.abort();
      controller = null;
      refresh.disabled = false;
    },
    dispose() {
      disposed = true;
      this.stop();
    },
  };
}
