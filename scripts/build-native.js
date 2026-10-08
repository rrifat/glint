import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile, copyFile, rename } from "node:fs/promises";
import { resolve } from "node:path";
import { releaseConfig } from "./release-config.js";
if (process.platform !== "darwin") {
  if (process.argv.includes("--if-supported")) process.exit(0);
  throw new Error("The local helper currently supports macOS only.");
}
await mkdir("build/native", { recursive: true });
const release = await releaseConfig({
  publicRelease: process.argv.includes("--public"),
});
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
const app = "build/native/Glint for Mac.app/Contents";
await mkdir(`${app}/MacOS`, { recursive: true });
await mkdir(`${app}/Resources`, { recursive: true });
const architectures = process.argv.includes("--universal")
  ? ["arm64", "x86_64"]
  : [process.arch === "arm64" ? "arm64" : "x86_64"];
const compilationCommands = [];
async function replaceExecutable(source, destination) {
  // Replace the inode atomically: macOS can retain the old code-signing cache
  // when an already executed Mach-O is overwritten in place.
  const staged = `${destination}.staged-${process.pid}`;
  await copyFile(source, staged);
  await rename(staged, destination);
}
const swiftCompiler = execFileSync("xcrun", ["-f", "swiftc"], {
  encoding: "utf8",
}).trim();
const sdk = execFileSync("xcrun", ["--show-sdk-path"], {
  encoding: "utf8",
}).trim();
const hostArchitecture = process.arch === "arm64" ? "arm64" : "x86_64";
for (const [name, inputs] of [
  ["glint-sync", ["native/GlintSync.swift"]],
  ["glint-recall", ["native/RecallModels.swift", "native/ExpressionRecall.swift", "native/LanguageDiscovery.swift", "native/RecallHost.swift"]],
  [
    "GlintSetup",
    [
      "native/SetupCore.swift",
      "native/RecallModels.swift",
      "native/RecallSetup.swift",
      "native/ModelManager.swift",
      "native/GlintSetup.swift",
    ],
  ],
]) {
  const targetFlags = [
    ...flags,
    ...(name === "glint-recall" ? ["-parse-as-library"] : []),
  ];
  const outputs = [];
  for (const arch of architectures) {
    const output = `build/native/${name}-${arch}`;
    execFileSync(
      "xcrun",
      [
        "swiftc",
        "-O",
        ...targetFlags,
        "-target",
        `${arch}-apple-macosx11.0`,
        "-module-cache-path",
        resolve("build/swift-cache"),
        ...inputs,
        "-o",
        output,
      ],
      { stdio: "inherit" },
    );
    outputs.push(output);
  }
  const output =
    name !== "GlintSetup" ? `build/native/${name}` : `${app}/MacOS/GlintSetup`;
  if (outputs.length === 1) await replaceExecutable(outputs[0], output);
  else {
    const staged = `${output}.staged-${process.pid}`;
    execFileSync("xcrun", ["lipo", "-create", ...outputs, "-output", staged]);
    await rename(staged, output);
  }
  // SourceKit needs the complete target's source list, not single-file fallback flags.
  const argumentsForEditor = [
    swiftCompiler,
    "-O",
    ...targetFlags,
    "-target",
    `${hostArchitecture}-apple-macosx11.0`,
    "-sdk",
    sdk,
    "-module-cache-path",
    resolve("build/swift-cache"),
    ...inputs.map((input) => resolve(input)),
    "-o",
    resolve(output),
  ];
  for (const input of inputs)
    compilationCommands.push({
      directory: process.cwd(),
      file: resolve(input),
      arguments: argumentsForEditor,
    });
}
await replaceExecutable(
  "build/native/glint-sync",
  `${app}/Resources/glint-sync`,
);
await replaceExecutable(
  "build/native/glint-recall",
  `${app}/Resources/glint-recall`,
);
await copyFile(
  "config/recall-model.json",
  `${app}/Resources/recall-model.json`,
);
await copyFile("config/recall-task.json", `${app}/Resources/recall-task.json`);
await copyFile("config/recall-models.json", `${app}/Resources/recall-models.json`);
await copyFile("native/browsers.json", `${app}/Resources/browsers.json`);
await writeFile(
  `${app}/Resources/release.json`,
  JSON.stringify(release, null, 2),
);
await writeFile(
  `${app}/Info.plist`,
  `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>GlintSetup</string>
<key>CFBundleIdentifier</key><string>com.glint.setup</string>
<key>CFBundleName</key><string>Glint for Mac</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>${release.version}</string>
<key>CFBundleVersion</key><string>${release.version}</string>
<key>LSMinimumSystemVersion</key><string>11.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>CFBundleURLTypes</key><array><dict>
<key>CFBundleURLName</key><string>Glint setup</string>
<key>CFBundleURLSchemes</key><array><string>glint-local</string></array>
</dict></array>
</dict></plist>\n`,
);
await writeFile(
  "compile_commands.json",
  JSON.stringify(compilationCommands, null, 2) + "\n",
);
console.log(
  `Built Glint helper and Glint for Mac (${architectures.join(" + ")}, ${release.channel}).`,
);
