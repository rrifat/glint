import { browser } from "./browser.js";

export const backgroundFeatures = {
  saveHighlight: 1,
  review: 1,
  learningSheet: 1,
  localRecall: 1,
  expressionRecall: 1,
  languageDiscovery: 1,
};
export const reloadInstruction =
  "Glint’s background needs an update. Reload the extension in your browser’s Extensions page, then reopen Glint. Your unsaved changes are kept on this device.";

export async function requireBackgroundFeature(feature) {
  let result;
  try {
    result = await browser.runtime.sendMessage({ type: "background-features" });
  } catch (error) {
    if (
      /receiving end does not exist|message port closed|could not establish connection/i.test(
        error.message || "",
      )
    )
      throw new Error(reloadInstruction);
    throw error;
  }
  if (!result?.ok)
    throw new Error(
      !result?.error || result.error.includes("Unknown collection operation")
        ? reloadInstruction
        : result.error,
    );
  if (result.capabilities?.[feature] !== backgroundFeatures[feature])
    throw new Error(reloadInstruction);
  return result;
}
