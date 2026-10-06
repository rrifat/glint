import test from "node:test";
import assert from "node:assert/strict";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  copyFile,
  writeFile,
  mkdir,
  chmod,
  readFile,
  stat,
  utimes,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { prepareRecall } from "../src/recall-proposals.js";
const exec = promisify(execFile),
  binary = resolve("build/native/glint-recall"),
  setup = resolve("build/native/Glint for Mac.app/Contents/MacOS/GlintSetup");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function fixture(delay = 0) {
  const root = await mkdtemp(join(tmpdir(), "glint-recall-host-"));
  await mkdir(join(root, "assets/llama-b11429"), { recursive: true });
  await copyFile(binary, join(root, "glint-recall"));
  await copyFile("config/recall-task.json", join(root, "recall-task.json"));
  const descriptor = JSON.parse(
    await readFile("config/recall-model.json", "utf8"),
  );
  descriptor.modelBytes = 5;
  await writeFile(join(root, "recall-model.json"), JSON.stringify(descriptor));
  await writeFile(join(root, "assets/model.gguf"), "model");
  await utimes(join(root, "assets/model.gguf"), 1700000000, 1700000000);
  await writeFile(
    join(root, "receipt.json"),
    JSON.stringify({
      protocol: 1,
      revision: descriptor.revision,
      modelSha256: descriptor.modelSha256,
      modelModified: 1700000000,
    }),
  );
  const engine = join(root, "assets/llama-b11429/llama-completion");
  await writeFile(
    engine,
    `#!${process.execPath}\nconst fs = require('node:fs'); fs.writeFileSync(${JSON.stringify(join(root, "engine.pid"))},String(process.pid)); let input=''; process.stdin.on('data',b=>input+=b); process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(join(root, "prompt.txt"))},input); setTimeout(()=>process.stdout.write('0\\n'),${delay});});\n`,
  );
  await chmod(engine, 0o700);
  return root;
}
function host(root) {
  const child = spawn(join(root, "glint-recall"), [], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  let buffer = Buffer.alloc(0),
    error = "";
  const pending = new Map();
  child.stderr.on("data", (b) => (error += b));
  child.stdout.on("data", (b) => {
    buffer = Buffer.concat([buffer, b]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE(0)) {
      const size = buffer.readUInt32LE(0),
        message = JSON.parse(buffer.subarray(4, 4 + size));
      buffer = buffer.subarray(4 + size);
      const target = pending.get(message.id);
      if (target) {
        clearTimeout(target.timer);
        pending.delete(message.id);
        target.resolve(message);
      }
    }
  });
  const exited = new Promise((resolve) =>
    child.on("exit", (code, signal) => resolve({ code, signal, error })),
  );
  const send = (message) => {
    const data = Buffer.from(JSON.stringify(message)),
      frame = Buffer.alloc(data.length + 4);
    frame.writeUInt32LE(data.length);
    data.copy(frame, 4);
    child.stdin.write(frame);
  };
  const request = (message, timeout = 5000) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(message.id);
        reject(new Error("Native test timed out"));
      }, timeout);
      pending.set(message.id, { resolve, timer });
      send(message);
    });
  return {
    child,
    send,
    request,
    exited,
    async close() {
      child.stdin.end();
      for (const p of pending.values()) clearTimeout(p.timer);
      await exited;
    },
  };
}
const prepared = prepareRecall(
  "The train leaves at seven in the morning. Passengers must arrive at least ten minutes before departure.",
);
test(
  "native recall uses fixed offline commands, validates source spans and emits only a selected index",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture(),
      h = host(root);
    try {
      assert.equal(
        (await h.request({ type: "status", id: "status" })).ok,
        true,
      );
      await assert.rejects(stat(join(root, "engine.pid")), { code: "ENOENT" });
      const invalid = await h.request({
        type: "generate",
        id: "bad",
        ...prepared,
        candidates: [{ start: 0, end: 5, text: "wrong" }],
      });
      assert.equal(invalid.ok, false);
      await assert.rejects(stat(join(root, "engine.pid")), { code: "ENOENT" });
      const result = await h.request({
        type: "generate",
        id: "valid",
        ...prepared,
        path: "/usr/bin/false",
        threads: 99,
      });
      assert.equal(result.ok, true);
      assert.equal(result.choice, 0);
      const prompt = await readFile(join(root, "prompt.txt"), "utf8");
      assert.match(prompt, /CANDIDATES:/);
      assert.match(prompt, /<think>\s*<\/think>/);
      assert.equal(
        (await h.request({ type: "download", id: "unknown" })).ok,
        false,
      );
    } finally {
      await h.close();
    }
  },
);
test(
  "native cancellation and browser EOF kill the inference child; another browser cannot load a concurrent model",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture(4000),
      first = host(root),
      second = host(root);
    try {
      const pending = first.request({
        type: "generate",
        id: "running",
        ...prepared,
      });
      let pid;
      for (let i = 0; i < 50; i++) {
        try {
          pid = Number(await readFile(join(root, "engine.pid"), "utf8"));
          break;
        } catch {
          await wait(20);
        }
      }
      assert.ok(pid);
      const busy = await second.request({
        type: "generate",
        id: "busy",
        ...prepared,
      });
      assert.equal(busy.ok, false);
      assert.match(busy.error, /another window or browser/);
      first.send({ type: "cancel", id: "running" });
      assert.equal((await pending).ok, false);
      await wait(30);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      first.send({ type: "generate", id: "eof", ...prepared });
      let next;
      for (let i = 0; i < 50; i++) {
        next = Number(await readFile(join(root, "engine.pid"), "utf8"));
        if (next !== pid) break;
        await wait(20);
      }
      assert.notEqual(next, pid);
      await first.close();
      await wait(30);
      assert.throws(() => process.kill(next, 0), { code: "ESRCH" });
    } finally {
      await first.close();
      await second.close();
    }
  },
);
test(
  "native recall timeout stops an unresponsive engine and keeps the host responsive",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture(60000),
      h = host(root);
    try {
      const result = await h.request(
        { type: "generate", id: "timeout", ...prepared },
        35000,
      );
      assert.equal(result.ok, false);
      assert.match(result.error, /took too long/);
      const pid = Number(await readFile(join(root, "engine.pid"), "utf8"));
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
      assert.equal(
        (await h.request({ type: "status", id: "after-timeout" })).ok,
        true,
      );
    } finally {
      await h.close();
    }
  },
);
test(
  "optional recall setup preflights registrations, leaves sync/data untouched, and rejects damaged assets",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "glint-recall-setup-"));
    const invoke = (args) =>
      exec(setup, ["--install-recall", `--support-root=${root}`, ...args]);
    await invoke(["--dry-run"]);
    await assert.rejects(stat(join(root, "GlintRecall")), { code: "ENOENT" });
    const hosts = join(root, "Vivaldi/NativeMessagingHosts");
    await mkdir(hosts, { recursive: true });
    const foreign = join(hosts, "com.glint.recall.json");
    await writeFile(foreign, '{"name":"someone.else"}');
    await assert.rejects(invoke(["--dry-run"]), /unrelated registration/);
    assert.equal(await readFile(foreign, "utf8"), '{"name":"someone.else"}');
    const clean = await mkdtemp(join(tmpdir(), "glint-recall-bad-assets-"));
    const assets = await mkdtemp(join(tmpdir(), "glint-recall-input-"));
    await writeFile(join(assets, "Qwen3-0.6B-Q8_0.gguf"), "bad");
    await writeFile(
      join(
        assets,
        `llama-b11429-bin-macos-${process.arch === "arm64" ? "arm64" : "x86_64"}.tar.gz`,
      ),
      "bad",
    );
    await assert.rejects(
      exec(setup, [
        "--install-recall",
        `--support-root=${clean}`,
        `--assets-root=${assets}`,
      ]),
      /incomplete/,
    );
    await assert.rejects(stat(join(clean, "Glint")), { code: "ENOENT" });
    await assert.rejects(
      stat(join(clean, "Vivaldi/NativeMessagingHosts/com.glint.recall.json")),
      { code: "ENOENT" },
    );
  },
);
