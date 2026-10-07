import { element } from "./sidebar-ui.js";

export function makeRecallSettings(onChange) {
  const node = element("div", { className: "recall-task-settings" });
  const field = (label, values) => {
    const select = element("select", { attrs: { "aria-label": label } });
    for (const [value, text] of values)
      select.append(element("option", { text, attrs: { value } }));
    const wrapper = element("label", {
      className: "review-field",
      text: label,
    });
    wrapper.append(select);
    node.append(wrapper);
    return select;
  };
  const exercise = field("Exercise", [
    ["gap", "Fill in the blank · English"],
    ["expression", "Recall the expression"],
    ["meaning", "Explain the meaning"],
    ["usage", "Practise usage"],
  ]);
  const expression = element("div", {
    className: "recall-expression-settings",
  });
  node.append(expression);
  const input = field("Source language", [
    ["mixed", "English + Bengali context"],
    ["english", "English only"],
  ]);
  const detail = field("Answer detail", [
    ["brief", "Brief answer"],
    ["example", "Include a usage example"],
  ]);
  expression.append(input.parentElement, detail.parentElement);
  const advanced = element("details", { className: "recall-advanced" });
  advanced.append(element("summary", { text: "Response settings" }));
  const variation = field("Response variation", [
    ["0.4", "Balanced"],
    ["0", "Repeatable"],
    ["0.7", "More varied"],
  ]);
  const instructions = element("textarea", {
    attrs: {
      "aria-label": "Style instructions",
      maxlength: "400",
      rows: "2",
      placeholder: "For example: use brief, everyday English.",
    },
  });
  const instructionLabel = element("label", {
    className: "review-field",
    text: "Style instructions · optional",
  });
  instructionLabel.append(instructions);
  const reset = element("button", { text: "Reset response settings" });
  advanced.append(variation.parentElement, instructionLabel, reset);
  expression.append(
    element("p", {
      className: "muted",
      text: "Experimental: these small models may give incorrect meanings or decline. AI meanings/examples are English; recall can use a saved Bengali meaning as its cue. Check every AI meaning and example before saving.",
    }),
    advanced,
  );
  const render = () => {
    expression.hidden = exercise.value === "gap";
  };
  node.addEventListener("change", () => {
    render();
    onChange();
  });
  instructions.addEventListener("input", onChange);
  reset.addEventListener("click", () => {
    input.value = "mixed";
    detail.value = "brief";
    variation.value = "0.4";
    instructions.value = "";
    onChange();
  });
  render();
  return {
    node,
    read: () =>
      exercise.value === "gap"
        ? { mode: "gap" }
        : {
            mode: "expression",
            options: {
              exercise: exercise.value,
              input: input.value,
              detail: detail.value,
              temperature: Number(variation.value),
              instructions: instructions.value,
            },
          },
  };
}
