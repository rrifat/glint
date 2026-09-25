import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const id = process.argv
  .find((arg) => arg.startsWith("--chromium-id="))
  ?.split("=")[1];
if (id && !/^[a-p]{32}$/.test(id)) throw new Error("Invalid --chromium-id.");
execFileSync(
  resolve("build/native/Glint for Mac.app/Contents/MacOS/GlintSetup"),
  [
    "--install",
    ...(id ? [`--chromium-id=${id}`] : []),
    ...(process.argv.includes("--dry-run") ? ["--dry-run"] : []),
  ],
  { stdio: "inherit" },
);
