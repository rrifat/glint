// Development cases only. Uses verified cached assets in a disposable support root.
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";
import {
  prepareDiscovery,
  discoveryCandidates,
} from "../src/language-discovery.js";
const assets = process.argv[2],
  output = process.argv[3] || "/private/tmp/glint-discovery-results.json";
if (!assets) throw new Error("Pass verified external native model assets.");
const support = await mkdtemp(join(tmpdir(), "glint-discovery-eval-"));
const chosen = process.argv.find((arg) => arg.startsWith("--model="))?.slice(8);
if (chosen && !["qwen3-0.6b-q8", "qwen2.5-0.5b-q8"].includes(chosen))
  throw new Error("Choose a catalogued model.");
const cases = JSON.parse(
  await readFile("tests/fixtures/language-discovery-evaluation.json", "utf8"),
);
const report = {
  at: new Date().toISOString(),
  platform: `${process.platform}/${process.arch}`,
  support,
  gate: "Every candidate must be source-exact. Each positive case must recover a complete useful chunk from every expected group, with no irrelevant/fractured/instruction chunks; both negatives must decline. Automatic coverage is diagnostic; manually judge every suggested chunk for completeness and daily conversation usefulness. These are development cases, not held-out validation or RAM measurements.",
  results: [],
};
await mkdir(dirname(resolve(output)), { recursive: true });
const save = () => writeFile(output, JSON.stringify(report, null, 2) + "\n");
for (const modelId of chosen
  ? [chosen]
  : ["qwen3-0.6b-q8", "qwen2.5-0.5b-q8"]) {
  await promisify(execFile)(
    resolve("build/native/Glint for Mac.app/Contents/MacOS/GlintSetup"),
    [
      "--install-recall",
      `--model=${modelId}`,
      `--support-root=${support}`,
      `--assets-root=${assets}`,
    ],
  );
  for (const item of cases) {
    let prepared;
    try {
      prepared = prepareDiscovery({
        anchor: { exact: item.quote },
        context: { before: item.before, after: item.after },
      });
    } catch (error) {
      report.results.push({ modelId, case: item, sourceError: error.message });
      await save();
      continue;
    }
    const child = spawn(join(support, "GlintRecall/glint-recall"), [], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    const payload = Buffer.from(
        JSON.stringify({ type: "generate", id: item.id, modelId, ...prepared }),
      ),
      header = Buffer.alloc(4);
    header.writeUInt32LE(payload.length);
    let buffer = Buffer.alloc(0);
    const started = Date.now();
    try {
      const response = await new Promise((resolveReply, reject) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          reject(new Error("Evaluation timed out"));
        }, 40000);
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("exit", (code) => {
          clearTimeout(timer);
          if (buffer.length < 4 || buffer.length < 4 + buffer.readUInt32LE(0))
            reject(new Error(`Host exited ${code}`));
        });
        child.stdout.on("data", (chunk) => {
          buffer = Buffer.concat([buffer, chunk]);
          if (
            buffer.length >= 4 &&
            buffer.length >= 4 + buffer.readUInt32LE(0)
          ) {
            clearTimeout(timer);
            try {
              resolveReply(
                JSON.parse(buffer.subarray(4, 4 + buffer.readUInt32LE(0))),
              );
            } catch (error) {
              reject(error);
            }
          }
        });
        child.stdin.write(Buffer.concat([header, payload]));
      });
      let candidates, validationError;
      if (response.ok)
        try {
          candidates = discoveryCandidates(prepared, response.discoveries);
        } catch (error) {
          validationError = error.message;
        }
      const chunks = response.discoveries?.chunks || [];
      const coverage = item.expected.map((alternatives) =>
        alternatives.some((expected) => chunks.includes(expected)),
      );
      report.results.push({
        modelId,
        case: item,
        durationMs: Date.now() - started,
        response,
        candidates,
        validationError,
        expectedGroupsFound: coverage.filter(Boolean).length,
        expectedGroupsTotal: coverage.length,
      });
      console.log(
        JSON.stringify({
          modelId,
          case: item.id,
          chunks,
          validationError,
          error: response.error,
        }),
      );
    } catch (error) {
      report.results.push({
        modelId,
        case: item,
        durationMs: Date.now() - started,
        error: error.message,
      });
    } finally {
      child.stdin.end();
    }
    await save();
  }
}
await save();
console.log(`Saved ${output}`);
