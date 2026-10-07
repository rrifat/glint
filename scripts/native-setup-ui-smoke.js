import { execFileSync } from "node:child_process";
import { cp, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { existsSync } from "node:fs";

if (process.platform !== "darwin")
  throw new Error("The AppKit smoke check requires macOS.");
const bundle = resolve("build/native/Glint Setup UI Smoke.app");
await cp("build/native/Glint for Mac.app", bundle, { recursive: true });
const executable = `${bundle}/Contents/MacOS/GlintSetup`;
const staged = `${executable}.staged-${process.pid}`;
execFileSync(
  "xcrun",
  [
    "swiftc",
    "-O",
    "-DGLINT_SETUP_UI_TEST",
    ...(existsSync("build/swift-overlay.json")
      ? ["-vfsoverlay", resolve("build/swift-overlay.json")]
      : []),
    "-module-cache-path",
    resolve("build/swift-cache"),
    "native/SetupCore.swift",
    "native/RecallModels.swift",
    "native/RecallSetup.swift",
    "native/ModelManager.swift",
    "native/GlintSetup.swift",
    "scripts/native-setup-ui-smoke.swift",
    "-o",
    staged,
  ],
  { stdio: "inherit" },
);
await rename(staged, executable);
if (process.argv.includes("--build-only")) console.log(executable);
else execFileSync(executable, [], { stdio: "inherit", timeout: 20000 });
