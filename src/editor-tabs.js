import { element } from "./sidebar-ui.js";

let nextId = 0;

// Keep every panel mounted so moving between workflows retains focusable fields
// and unsaved drafts. Only the active workflow participates in keyboard focus.
export function makeEditorTabs(sections, onSelect = () => {}) {
  const node = element("div", { className: "editor-workspace" });
  const navigation = element("div", {
    className: "editor-tabs",
    attrs: { role: "tablist", "aria-label": "Edit highlight sections" },
  });
  // A single section needs no tab strip.
  navigation.hidden = sections.length < 2;
  const prefix = `highlight-editor-${++nextId}`;
  const panels = [];
  const buttons = sections.map(({ key, label, content }, index) => {
    const button = element("button", {
      className: "editor-tab",
      text: label,
      attrs: {
        type: "button",
        role: "tab",
        id: `${prefix}-${key}-tab`,
        "aria-controls": `${prefix}-${key}-panel`,
        "aria-selected": String(index === 0),
        tabindex: index === 0 ? "0" : "-1",
        "data-section": key,
      },
    });
    const panel = element("section", {
      className: "editor-panel",
      attrs: {
        role: "tabpanel",
        id: `${prefix}-${key}-panel`,
        "aria-labelledby": button.id,
        "data-section": key,
      },
    });
    panel.hidden = index !== 0;
    panel.append(...content);
    panels.push(panel);
    button.addEventListener("click", () => select(key));
    button.addEventListener("keydown", (event) => {
      const target =
        event.key === "ArrowRight"
          ? (index + 1) % sections.length
          : event.key === "ArrowLeft"
            ? (index + sections.length - 1) % sections.length
            : event.key === "Home"
              ? 0
              : event.key === "End"
                ? sections.length - 1
                : null;
      if (target === null) return;
      event.preventDefault();
      select(sections[target].key);
      buttons[target].focus();
    });
    return button;
  });
  function select(key) {
    sections.forEach((section, index) => {
      const active = section.key === key;
      buttons[index].setAttribute("aria-selected", String(active));
      buttons[index].tabIndex = active ? 0 : -1;
      panels[index].hidden = !active;
    });
    onSelect(key);
  }
  navigation.append(...buttons);
  node.append(navigation, ...panels);
  return { node, select };
}
