import { browser } from "./browser.js";
import { COLOUR_LABELS_KEY, normaliseColourLabels } from "./colour-filter.js";
export const SAVED_COLORS_KEY = "saved-custom-colors-v1";
export function customColors(values) {
  return [
    ...new Set(
      values
        .filter(
          (value) => typeof value === "string" && /^#[\da-f]{6}$/i.test(value),
        )
        .map((value) => value.toLowerCase()),
    ),
  ];
}
export async function loadSavedColors() {
  const result = await browser.runtime.sendMessage({ type: "saved-colors" });
  if (!result?.ok)
    throw new Error(result?.error || "Could not load saved colours.");
  return result.colors;
}
export async function deleteSavedColor(color) {
  const result = await browser.runtime.sendMessage({
    type: "delete-saved-color",
    color,
  });
  if (!result?.ok)
    throw new Error(result?.error || "Could not delete saved colour.");
}
export async function readSavedColors(storage) {
  const stored = (await storage.get(SAVED_COLORS_KEY))[SAVED_COLORS_KEY];
  if (Array.isArray(stored)) return customColors(stored);
  // One-time discovery includes custom colours saved by earlier versions.
  const data = await storage.get(null);
  return customColors(
    Object.entries(data)
      .filter(
        ([key, rows]) => key.startsWith("annotations:") && Array.isArray(rows),
      )
      .flatMap(([, rows]) => rows.map((row) => row.color)),
  );
}

// Toolbar pins are a profile-local preference: excluded from backups and sync.
export const PINNED_COLORS_KEY = "glint-toolbar-pins-v1";
export const MAX_PINNED_COLORS = 3;
const localStorageArea = () => browser?.storage?.local;
// null means the user has never chosen, so the toolbar uses the first saved
// colours; an explicit empty list keeps only yellow and the presets.
export async function loadPinnedColors() {
  const storage = localStorageArea();
  if (!storage?.get) return null;
  const stored = (await storage.get(PINNED_COLORS_KEY))?.[PINNED_COLORS_KEY];
  return Array.isArray(stored)
    ? customColors(stored).slice(0, MAX_PINNED_COLORS)
    : null;
}
export async function savePinnedColors(colors) {
  const storage = localStorageArea();
  if (!storage?.set) throw new Error("Could not save toolbar colours.");
  await storage.set({
    [PINNED_COLORS_KEY]: customColors(colors).slice(0, MAX_PINNED_COLORS),
  });
}
// Direct read for an immediate toolbar; null until the background has created
// the saved-colour key (older profiles), so callers keep their fallback.
export async function peekSavedColors() {
  const storage = localStorageArea();
  if (!storage?.get) return null;
  const stored = (await storage.get(SAVED_COLORS_KEY))?.[SAVED_COLORS_KEY];
  return Array.isArray(stored) ? customColors(stored) : null;
}

// Colour names sync like saved colours. Reading is direct for an immediate
// toolbox; writing goes through the background so sync records the change.
export async function loadColourLabels() {
  const storage = localStorageArea();
  if (!storage?.get) return {};
  return normaliseColourLabels(
    (await storage.get(COLOUR_LABELS_KEY))?.[COLOUR_LABELS_KEY],
  );
}
export async function saveColourLabel(color, label) {
  const result = await browser.runtime.sendMessage({
    type: "colour-labels",
    labels: { [color]: label },
  });
  if (!result?.ok)
    throw new Error(result?.error || "Could not save the colour name.");
  return result.labels;
}
