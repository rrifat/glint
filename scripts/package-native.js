import {
  mkdtemp,
  mkdir,
  copyFile,
  cp,
  writeFile,
  rename,
  readFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { releaseConfig } from "./release-config.js";

const publicRelease = process.argv.includes("--public");
const release = await releaseConfig({ publicRelease });
const signing = process.env.GLINT_SIGNING_IDENTITY;
const notary = process.env.GLINT_NOTARY_PROFILE;
if (publicRelease && (!signing || !notary))
  throw new Error(
    "Public packaging requires GLINT_SIGNING_IDENTITY and GLINT_NOTARY_PROFILE (a Keychain profile, never a password).",
  );
if (notary && !signing)
  throw new Error("Notarization requires a Developer ID signing identity.");
const work = await mkdtemp(join(tmpdir(), "glint-mac-package-"));
const app = join(work, "Glint for Mac.app");
// Explicit inputs prevent stale build files or local metadata entering the release.
for (const file of [
  "Contents/Info.plist",
  "Contents/MacOS/GlintSetup",
  "Contents/Resources/glint-sync",
  "Contents/Resources/glint-recall",
  "Contents/Resources/recall-model.json",
  "Contents/Resources/recall-models.json",
  "Contents/Resources/recall-task.json",
  "Contents/Resources/browsers.json",
  "Contents/Resources/release.json",
]) {
  await mkdir(join(app, dirname(file)), { recursive: true });
  await copyFile(join("build/native/Glint for Mac.app", file), join(app, file));
}
const bundled = JSON.parse(
  await readFile(join(app, "Contents/Resources/release.json"), "utf8"),
);
if (JSON.stringify(bundled) !== JSON.stringify(release))
  throw new Error(
    "Rebuild the native app with matching public/preview settings before packaging.",
  );
for (const file of [
  "Contents/MacOS/GlintSetup",
  "Contents/Resources/glint-sync",
  "Contents/Resources/glint-recall",
])
  execFileSync("xcrun", [
    "lipo",
    join(app, file),
    "-verify_arch",
    "arm64",
    "x86_64",
  ]);
if (signing) {
  for (const file of [
    join(app, "Contents/Resources/glint-sync"),
    join(app, "Contents/Resources/glint-recall"),
    app,
  ])
    execFileSync(
      "codesign",
      [
        "--force",
        "--options",
        "runtime",
        "--timestamp",
        "--sign",
        signing,
        file,
      ],
      { stdio: "inherit" },
    );
  execFileSync("codesign", ["--verify", "--deep", "--strict", app], {
    stdio: "inherit",
  });
}
if (notary) {
  const upload = join(work, "notarize.zip");
  execFileSync("ditto", ["-c", "-k", "--keepParent", app, upload]);
  execFileSync(
    "xcrun",
    ["notarytool", "submit", upload, "--keychain-profile", notary, "--wait"],
    { stdio: "inherit" },
  );
  execFileSync("xcrun", ["stapler", "staple", app], { stdio: "inherit" });
  execFileSync("xcrun", ["stapler", "validate", app], { stdio: "inherit" });
  execFileSync("spctl", ["--assess", "--type", "execute", "--verbose", app], {
    stdio: "inherit",
  });
}
const folder = join(work, `glint-${release.version}-macos-universal`);
await cp(app, join(folder, "Glint for Mac.app"), { recursive: true });
await writeFile(
  join(folder, "Start here.txt"),
  `Glint for Mac ${release.version}\n\n1. Move Glint for Mac.app to Applications and open it.\n2. Click Set up browsers.\n3. In each browser, open Glint > Sync on this Mac > Connect this browser.\n\nOptional English recall (macOS 13.3+): Click Set up English recall in the app to download about 651 MB of model/runtime assets. In Glint, open Edit highlight > Experimental local drafts, enable it, then Generate recall draft. Check the preview, Accept draft and Save changes. This feature creates fill-in-the-blank exercises; it does not generate summaries. Downloads happen only during explicit setup; generation stays on this Mac and exits after each request.\n\nExperimental expression learning: In Experimental local drafts choose Recall the expression, Explain the meaning or Practise usage. Mixed English/Bengali input preserves saved clues; output is English. Adjust answer detail and Response settings. Meanings/examples may be wrong: edit the preview, Accept draft and Save changes only after checking. Updating an existing setup requires Repair in Manage models; cached weights are reused.\n\nManage models: Open Manage models in the app to download, repair, choose a Mac default or delete a model. In Glint Experimental local drafts, refresh models and choose an installed model or the Mac default. Qwen3 and Qwen2.5 are available for the existing English recall task; switching does not enable translation. Model files use disk space; only one model runs at a time. Deleting a model preserves your highlights and saved recall cards.\n\nCombined study sheets: In Edit highlight > Learn English, Build study sheet collects explicit English = meaning pairs, including English/Bangla entries, into one editable sheet with independent optional review cards. Save study sheet keeps them together. Source-based sheets need no model. AI batch meanings/examples are experimental and require field approval; the tiny-model usefulness gate remains failed. Sheets/card history use backup format 6. Update this Mac sync helper with Set up browsers and all connected extensions before sharing sheets; weights need no new download.\n\nExperimental language discovery: In Edit highlight > Learn English, choose Model settings and enable local AI, then Find useful language. It proposes source-exact chunks from ordinary passages, using saved neighbouring context. Inspect source sentences, select multiple suggestions, Add selected to sheet, then Save study sheet. Meanings/examples stay unfilled and new review cards stay off. Repair a model in this updated app to install task 3 with cached weights. Tiny Qwen models failed the discovery usefulness gate; this is an experimental prototype. Existing saved entries, formats and schedules are preserved.\n\nOpen the app again to repair connections or install an updated helper.\nSetup preserves existing highlights and the shared database. No Terminal commands or extension IDs are needed for the configured Glint release.\n\n${notary ? "Signed and notarized." : "PREVIEW: This download has not been notarized for public distribution."}\n`,
);
const name = `glint-${release.version}-macos-universal${publicRelease ? "" : "-preview"}.zip`;
const archive = join(work, name);
execFileSync("ditto", ["-c", "-k", "--keepParent", folder, archive]);
execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
await rename(archive, resolve(name));
console.log(
  `Created ${name}${notary ? " (signed and notarized)" : " (not notarized; preview only)"}.`,
);
