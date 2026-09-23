import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const id = process.argv
  .find((arg) => arg.startsWith("--chromium-id="))
  ?.split("=")[1];
if (!id || !/^[a-p]{32}$/.test(id))
  throw new Error("Pass --chromium-id=ID_FROM_HELIUM_GLINT_SYNC_PAGE");
execFileSync(
  resolve("build/native/glint-sync"),
  [
    "--install",
    id,
    ...(process.argv.includes("--dry-run") ? ["--dry-run"] : []),
  ],
  { stdio: "inherit" },
);
