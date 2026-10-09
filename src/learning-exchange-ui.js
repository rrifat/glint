import { element } from "./sidebar-ui.js";
import { readDraft, writeDraft } from "./editor-drafts.js";
import { readConversation } from "./storage.js";
import { discoveryState } from "./language-discovery.js";
import {
  prepareLearningExchange,
  readLearningResponse,
  checkExchangeState,
  EXTERNAL_RESPONSE_LIMIT,
} from "./learning-exchange.js";

export function makeLearningExchange({ row, sheet, expectedSheet, stage }) {
  const node = element("details", { className: "learning-exchange" });
  const status = element("p", {
    className: "muted",
    attrs: { role: "status" },
  });
  const instructions = element("textarea", {
    attrs: {
      "aria-label": "AI assistant learning preferences",
      rows: "2",
      maxlength: "400",
      placeholder:
        "Optional: British / Australian daily conversation, for example",
    },
  });
  const prepare = element("button", {
    text: "Prepare learning request",
    className: "primary",
  });
  const requestArea = element("details", { className: "learning-source" });
  const request = element("textarea", {
    attrs: {
      "aria-label": "Learning request to copy",
      readonly: "",
      rows: "6",
    },
  });
  requestArea.hidden = true;
  const copy = element("button", { text: "Copy learning request" });
  const label = element("input", {
    attrs: {
      "aria-label": "AI assistant or model used",
      maxlength: "120",
      placeholder: "Optional model name — recorded as unverified",
    },
  });
  const response = element("textarea", {
    attrs: {
      "aria-label": "AI assistant JSON response",
      rows: "6",
      maxlength: String(EXTERNAL_RESPONSE_LIMIT),
      placeholder: "Paste the assistant's JSON response here",
    },
  });
  const preview = element("button", { text: "Preview assistant suggestions" });
  const forget = element("button", {
    text: "Clear assistant request and response",
  });
  preview.disabled = true;
  let receipt,
    disposed = false,
    sequence = 0,
    restored = false,
    edited = false;
  const error = (e) => {
    if (!disposed) status.textContent = e.message;
  };
  const persist = async () => {
    if (
      new TextEncoder().encode(response.value).length > EXTERNAL_RESPONSE_LIMIT
    )
      throw new Error(
        "The response exceeds 128 KiB. Shorten it before previewing or keeping a draft.",
      );
    await writeDraft(
      row(),
      "learningExchange",
      receipt || response.value || label.value || instructions.value
        ? {
            receipt,
            response: response.value,
            label: label.value,
            instructions: instructions.value,
          }
        : undefined,
    );
  };
  const stateGuard = async (capturedReceipt) => {
    const capturedRow = row(),
      capturedSheet = discoveryState(sheet());
    await checkExchangeState(capturedReceipt, capturedRow, sheet());
    const fresh = (await readConversation(capturedRow.conversation)).find(
      (item) => item.id === capturedRow.id,
    );
    if (!fresh)
      throw new Error("This highlight was deleted. Nothing was applied.");
    if (
      discoveryState(JSON.parse(expectedSheet())) !==
      discoveryState(fresh.learningSheet)
    )
      throw new Error(
        "The saved sheet changed elsewhere. Reconcile or discard the older draft before preparing a request; your work is preserved.",
      );
    await checkExchangeState(capturedReceipt, fresh, sheet());
    if (
      disposed ||
      capturedSheet !== discoveryState(sheet()) ||
      receipt?.requestId !== capturedReceipt.requestId
    )
      throw new Error(
        "Your request or sheet changed. Preview the current response again.",
      );
  };
  const restore = async () => {
    if (restored) return;
    restored = true;
    const token = sequence;
    try {
      const saved = (await readDraft(row())).learningExchange;
      if (!saved || disposed || edited || token !== sequence) return;
      // Validate locally stored text too; never turn stored markup into DOM.
      if (
        typeof saved.response !== "string" ||
        typeof saved.label !== "string" ||
        typeof saved.instructions !== "string" ||
        saved.label.length > 120 ||
        saved.instructions.length > 400 ||
        new TextEncoder().encode(saved.response).length >
          EXTERNAL_RESPONSE_LIMIT
      )
        throw new Error(
          "The saved assistant draft is invalid. Clear it and prepare a new request.",
        );
      response.value = saved.response;
      label.value = saved.label;
      instructions.value = saved.instructions;
      if (saved.receipt) {
        const prepared = await prepareLearningExchange(
          row(),
          sheet(),
          "",
          saved.receipt,
        );
        if (disposed || edited || token !== sequence) return;
        receipt = prepared.receipt;
        request.value = prepared.prompt;
        requestArea.hidden = false;
        preview.disabled = false;
        status.textContent =
          "Learning request restored. Paste or preview its response; saved entries are unchanged.";
      }
    } catch (e) {
      error(e);
    }
  };
  node.addEventListener("toggle", () => {
    if (node.open) void restore();
  });
  for (const input of [instructions, label, response])
    input.addEventListener("input", () => {
      edited = true;
      void persist().catch(error);
    });
  prepare.addEventListener("click", async () => {
    prepare.disabled = true;
    const token = ++sequence,
      currentRow = row(),
      currentSheet = discoveryState(sheet());
    edited = true;
    try {
      const next = await prepareLearningExchange(
        currentRow,
        sheet(),
        instructions.value,
      );
      if (disposed || token !== sequence) return;
      if (currentSheet !== discoveryState(sheet()))
        throw new Error("Your sheet changed. Prepare the request again.");
      const previous = receipt;
      receipt = next.receipt;
      try {
        await stateGuard(receipt);
      } catch (e) {
        receipt = previous;
        throw e;
      }
      if (disposed || token !== sequence) return;
      // Keep a prior response until the new receipt has been durably saved.
      const oldResponse = response.value;
      response.value = "";
      try {
        await persist();
      } catch (e) {
        receipt = previous;
        response.value = oldResponse;
        throw e;
      }
      if (disposed || token !== sequence) return;
      request.value = next.prompt;
      requestArea.hidden = false;
      preview.disabled = false;
      status.textContent =
        "Request ready. Copy it into your chosen assistant, then paste its JSON response here. Your request survives reopening Glint.";
    } catch (e) {
      error(e);
    } finally {
      if (!disposed && token === sequence) prepare.disabled = false;
    }
  });
  copy.addEventListener("click", async () => {
    try {
      await stateGuard(receipt);
      if (disposed) return;
      await navigator.clipboard.writeText(request.value);
      status.textContent =
        "Learning request copied. Glint sent nothing to an AI service. Paste the request into the assistant you choose.";
    } catch (e) {
      error(e);
    }
  });
  preview.addEventListener("click", async () => {
    preview.disabled = true;
    const capturedReceipt = receipt,
      token = sequence,
      capturedResponse = response.value,
      capturedLabel = label.value;
    try {
      await stateGuard(capturedReceipt);
      if (disposed || token !== sequence) return;
      const pending = readLearningResponse(
        capturedResponse,
        capturedReceipt,
        row(),
        sheet(),
        capturedLabel,
      );
      await persist();
      if (
        disposed ||
        token !== sequence ||
        response.value !== capturedResponse ||
        label.value !== capturedLabel
      )
        return;
      stage(pending, capturedReceipt.sourceRevision, () =>
        stateGuard(capturedReceipt),
      );
      status.textContent = pending.length
        ? `${pending.length} proposals ready. Source links checked; meanings and examples are unverified. Approve fields, then save the sheet.`
        : "The assistant returned no suggestions. Your existing work is unchanged.";
    } catch (e) {
      error(e);
    } finally {
      if (!disposed) preview.disabled = !receipt;
    }
  });
  forget.addEventListener("click", async () => {
    ++sequence;
    edited = true;
    receipt = undefined;
    request.value = response.value = label.value = instructions.value = "";
    requestArea.hidden = true;
    preview.disabled = true;
    prepare.disabled = false;
    try {
      await persist();
      status.textContent =
        "Assistant request and response cleared on this device. Study entries are unchanged.";
    } catch (e) {
      error(e);
    }
  });
  requestArea.append(
    element("summary", { text: "Inspect the exact learning request" }),
    request,
    copy,
  );
  node.append(
    element("summary", { text: "Use your AI assistant" }),
    element("p", {
      className: "muted",
      text: "Use a stronger assistant of your choice for several expressions together. Glint prepares a request and previews the JSON you bring back. This uses copy and paste; there is no API connection or automatic upload.",
    }),
    element("p", {
      className: "muted",
      text: "The request includes this saved passage, heading, before/after context and existing expressions, meanings and examples. Inspect it before sharing; your chosen service's privacy and usage terms apply. Page URLs, general notes and other highlights are excluded.",
    }),
    element("label", { className: "review-field", text: "Style preferences" }),
    instructions,
    prepare,
    requestArea,
    element("label", {
      className: "review-field",
      text: "Assistant / model label (optional)",
    }),
    label,
    element("label", { className: "review-field", text: "Assistant response" }),
    response,
    preview,
    forget,
    status,
  );
  return {
    node,
    dispose() {
      disposed = true;
      ++sequence;
    },
  };
}
