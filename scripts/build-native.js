import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
if (process.platform !== "darwin") {
  if (process.argv.includes("--if-supported")) process.exit(0);
  throw new Error("The local helper currently supports macOS only.");
}
await mkdir("build/native", { recursive: true });
const flags = [];
// Some upgraded Command Line Tools retain an obsolete duplicate module map.
// Hide only that identical obsolete file from the compiler's virtual view;
// never modify Apple's installation or require full Xcode.
const include = "/Library/Developer/CommandLineTools/usr/include/swift";
try {
  const [oldMap, newMap] = await Promise.all([
    readFile(`${include}/module.modulemap`, "utf8"),
    readFile(`${include}/bridging.modulemap`, "utf8"),
  ]);
  if (oldMap.replace(/\/\/[^\n]*/g, "") === newMap.replace(/\/\/[^\n]*/g, "")) {
    await writeFile("build/empty.modulemap", "");
    await writeFile(
      "build/swift-overlay.json",
      JSON.stringify({
        version: 0,
        roots: [
          {
            type: "file",
            name: `${include}/module.modulemap`,
            "external-contents": resolve("build/empty.modulemap"),
          },
        ],
      }),
    );
    flags.push("-vfsoverlay", resolve("build/swift-overlay.json"));
  }
} catch {
  /* A normal toolchain needs no overlay. */
}
execFileSync(
  "xcrun",
  [
    "swiftc",
    "-O",
    ...flags,
    "-module-cache-path",
    resolve("build/swift-cache"),
    "native/GlintSync.swift",
    "-o",
    "build/native/glint-sync",
  ],
  { stdio: "inherit" },
);
console.log(
  "Built build/native/glint-sync (uses macOS Swift and SQLite libraries).",
);
