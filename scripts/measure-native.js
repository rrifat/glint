// Reproducible helper-only measurements; not an extension RAM attribution.
import { execFile } from "node:child_process";
import { mkdtemp, copyFile, writeFile, stat } from "node:fs/promises";
import { tmpdir, release, arch } from "node:os";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
const directory = await mkdtemp(join(tmpdir(), "glint-memory-"));
const binary = join(directory, "glint-sync");
await copyFile("build/native/glint-sync", binary);
await writeFile(
  join(directory, "config.json"),
  JSON.stringify({ database: join(directory, "highlights.sqlite") }),
);
async function exchange(request, measured = false) {
  const payload = Buffer.from(
    JSON.stringify({ protocol: 1, client: "measurement", ...request }),
  );
  const header = Buffer.alloc(4);
  header.writeUInt32LE(payload.length);
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const child = execFile(
      measured ? "/usr/bin/time" : binary,
      measured ? ["-l", binary] : [],
      { encoding: "buffer", timeout: 18000 },
      (error, stdout, stderr) => {
        if (error) return reject(error);
        try {
          const response = JSON.parse(stdout.subarray(4));
          assert.ok(response.ok, response.error);
          const rss = Number(
            stderr.toString().match(/(\d+)\s+maximum resident set size/)?.[1] ||
              0,
          );
          resolve({
            response,
            elapsedMs: performance.now() - start,
            peakRSSBytes: rss,
          });
        } catch (error) {
          reject(error);
        }
      },
    );
    child.stdin.end(Buffer.concat([header, payload]));
  });
}
const quote = "A reproducible passage. ".repeat(20),
  note = "Saved note. ".repeat(20);
for (let start = 0; start < 1000; start += 25) {
  await exchange({
    cursor: 0,
    operations: Array.from({ length: 25 }, (_, n) => {
      const id = String(start + n);
      return {
        op: `seed-${id}`,
        kind: "seed",
        base: 0,
        row: {
          id,
          conversation: `web:https://example.com/${Math.floor((start + n) / 100)}`,
          url: `https://example.com/${Math.floor((start + n) / 100)}`,
          provider: "web",
          scope: "page",
          messageId: null,
          title: "Memory fixture",
          createdAt: 1,
          color: "yellow",
          note,
          anchor: {
            exact: quote,
            prefix: "",
            suffix: "",
            start: 0,
            end: quote.length,
          },
        },
      };
    }),
  });
}
const samples = [];
for (let i = 0; i < 20; i++) {
  const result = await exchange(
    { cursor: i < 10 ? 1000 : 0, operations: [] },
    true,
  );
  samples.push({
    kind: i < 10 ? "caught-up" : "receive-five",
    elapsedMs: Math.round(result.elapsedMs * 100) / 100,
    peakRSSBytes: result.peakRSSBytes,
  });
}
const report = {
  measuredAt: new Date().toISOString(),
  os: `Darwin ${release()}`,
  arch: arch(),
  records: 1000,
  conversations: 10,
  quoteCharacters: quote.length,
  noteCharacters: note.length,
  executableBytes: (await stat(binary)).size,
  databaseBytes: (await stat(join(directory, "highlights.sqlite"))).size,
  methodology:
    "20 independent helper launches via /usr/bin/time -l; each process exited before next sample. Wall time includes launch and measurement wrapper. RSS is helper process peak, not incremental browser RAM. No idle helper or polling. OS caches not flushed.",
  samples,
};
await writeFile(
  "build/native-measurements.json",
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report, null, 2));
