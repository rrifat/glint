import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import { releaseConfig } from "./release-config.js";

const release = await releaseConfig({
  publicRelease: process.argv.includes("--public"),
});

const firefox = JSON.parse(await readFile("public/manifest.json", "utf8"));
const chromium = structuredClone(firefox);
delete chromium.browser_specific_settings;
delete chromium.sidebar_action;
chromium.minimum_chrome_version = "116";
chromium.background = { service_worker: "background.js" };
chromium.permissions.push("sidePanel");
// Chromium exposes native messaging from the extension's declared permissions.
// Keep Firefox's optional, click-time grant in its own manifest.
chromium.permissions.push("nativeMessaging");
chromium.optional_permissions = chromium.optional_permissions.filter(
  (permission) => permission !== "nativeMessaging",
);
if (!chromium.optional_permissions.length) delete chromium.optional_permissions;
chromium.side_panel = { default_path: "sidebar.html" };
// Preserve preview installations' IDs until an actual store key is configured.
if (release.chromiumPublicKey) chromium.key = release.chromiumPublicKey;

for (const [outdir, manifest, target] of [
  ["dist", firefox, "firefox140"],
  ["dist-chromium", chromium, "chrome116"],
]) {
  await mkdir(outdir, { recursive: true });
  await writeFile(
    `${outdir}/manifest.json`,
    JSON.stringify(manifest, null, 2) + "\n",
  );
  await Promise.all([
    ...["highlights.css", "sidebar.css", "transfer.css", "sync.css"].map(
      (file) => cp(`public/${file}`, `${outdir}/${file}`),
    ),
    ...["sidebar.html", "transfer.html", "sync.html"].map((file) =>
      cp(file, `${outdir}/${file}`),
    ),
  ]);
  await build({
    entryPoints: [
      "src/content.js",
      "src/background.js",
      "src/sidebar.js",
      "src/transfer-page.js",
      "src/sync-page.js",
    ],
    bundle: true,
    outdir,
    format: "iife",
    target,
    minify: true,
    define: { GLINT_MAC_DOWNLOAD_URL: JSON.stringify(release.macDownloadUrl) },
  });
}
