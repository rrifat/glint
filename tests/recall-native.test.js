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
import { prepareExpression } from "../src/recall-expression.js";
import { prepareDiscovery } from "../src/language-discovery.js";
import { createHash } from "node:crypto";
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
      const pending = first.request(
        {
          type: "generate",
          id: "running",
          ...prepared,
        },
        10000,
      );
      let pid;
      const startDeadline = Date.now() + 5000;
      while (Date.now() < startDeadline) {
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
      const restartDeadline = Date.now() + 5000;
      while (Date.now() < restartDeadline) {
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

test(
  "native expression task preserves Bengali source, constrains response format and rejects bad input/output independently of gap recall",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture(),
      engine = join(root, "assets/llama-b11429/llama-completion");
    const draft = {
      expression: "take a jab at",
      meaning: "Make a pointed remark to provoke someone.",
      question: "Which expression describes making a pointed remark?",
      example: "",
    };
    const installResponse = async (value) => {
      await writeFile(
        engine,
        `#!${process.execPath}\nconst fs=require('node:fs');fs.writeFileSync(${JSON.stringify(join(root, "arguments.json"))},JSON.stringify(process.argv.slice(2)));let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(join(root, "prompt.txt"))},input);process.stdout.write(${JSON.stringify(JSON.stringify(value))});});\n`,
      );
      await chmod(engine, 0o700);
    };
    await installResponse(draft);
    const h = host(root),
      source = prepareExpression("needle or take a jab at", {
        after: "ওই মন্তব্যগুলো দিয়ে সে আমাকে উসকে দেওয়ার চেষ্টা করছিল।",
      });
    try {
      assert.equal(
        (await h.request({ type: "status", id: "status" })).expressionRecall,
        1,
      );
      const result = await h.request({
        type: "generate",
        id: "expression",
        ...source,
      });
      assert.equal(result.ok, true);
      assert.equal(result.taskVersion, 2);
      assert.deepEqual(result.draft, draft);
      assert.equal(result.reviewModel, "Qwen3-0.6B Q8_0 / expression-v1");
      const prompt = await readFile(join(root, "prompt.txt"), "utf8");
      assert.match(prompt, /ওই মন্তব্য/);
      assert.match(prompt, /question must not contain/);
      const args = JSON.parse(
        await readFile(join(root, "arguments.json"), "utf8"),
      );
      assert.equal(args[args.indexOf("-n") + 1], "224");
      assert.equal(args[args.indexOf("-c") + 1], "2048");
      const grammar = args[args.indexOf("--grammar") + 1];
      assert.ok(
        grammar.includes(JSON.stringify(JSON.stringify("take a jab at"))),
      );
      assert.match(grammar, /nonempty ::=.*char\+/);
      assert.ok(grammar.includes('example ::= "\\"\\""'));
      assert.ok(!grammar.includes("expression ::= nonempty"));
      const before = await readFile(join(root, "prompt.txt"), "utf8");
      const invalid = await h.request({
        type: "generate",
        id: "invalid",
        ...source,
        options: { ...source.options, temperature: 10 },
      });
      assert.equal(invalid.ok, false);
      assert.equal(await readFile(join(root, "prompt.txt"), "utf8"), before);
      await installResponse({ ...draft, expression: "invented phrase" });
      const wrong = await h.request({
        type: "generate",
        id: "wrong",
        ...source,
      });
      assert.equal(wrong.ok, false);
      assert.match(wrong.error, /rewrote the expression/);
      for (const [field, value, expected] of [
        ["meaning", "", /omitted the meaning/],
        ["question", " ", /omitted the question/],
        ["meaning", "a".repeat(501), /meaning was too long/],
        ["question", 42, /wrong learning-draft fields/],
      ]) {
        await installResponse({ ...draft, [field]: value });
        const rejected = await h.request({
          type: "generate",
          id: `bad-${field}-${String(value).length}`,
          ...source,
        });
        assert.equal(rejected.ok, false);
        assert.match(rejected.error, expected);
      }
      const exampleSource = {
        ...source,
        options: { ...source.options, detail: "example" },
      };
      await installResponse(draft);
      assert.match(
        (
          await h.request({
            type: "generate",
            id: "missing-example",
            ...exampleSource,
          })
        ).error,
        /omitted the requested example/,
      );
      assert.match(
        JSON.parse(await readFile(join(root, "arguments.json"), "utf8"))[
          args.indexOf("--grammar") + 1
        ],
        /example ::= nonempty/,
      );
      await installResponse({
        ...draft,
        expression: "don't",
        example: "Don't give up.",
      });
      const apostrophe = prepareExpression(
        "don't give up",
        { after: "Keep trying even when it is difficult." },
        { detail: "example" },
      );
      assert.equal(
        (await h.request({ type: "generate", id: "apostrophe", ...apostrophe }))
          .ok,
        true,
      );
      const apostropheGrammar = JSON.parse(
        await readFile(join(root, "arguments.json"), "utf8"),
      )[args.indexOf("--grammar") + 1];
      assert.ok(
        apostropheGrammar.includes(
          JSON.stringify(JSON.stringify("don't give up")),
        ),
      );
      const selected = { ...apostrophe, targetExpression: "don't give up" };
      await installResponse({ ...draft, expression: "don't give up", example: "Don't give up on your plans." });
      assert.equal((await h.request({ type: "generate", id: "selected", ...selected })).ok, true);
      const selectedGrammar = JSON.parse(await readFile(join(root, "arguments.json"), "utf8"))[args.indexOf("--grammar") + 1];
      assert.ok(selectedGrammar.endsWith('example ::= nonempty'));
      assert.ok(selectedGrammar.includes(`expression ::= ${JSON.stringify(JSON.stringify("don't give up"))}\n`));
      assert.ok(!selectedGrammar.includes(`${JSON.stringify(JSON.stringify("don't"))} |`));
      const selectedPrompt = await readFile(join(root, "prompt.txt"), "utf8");
      assert.match(selectedPrompt, /SELECTED EXPRESSION \(copy in full\): don't give up/);
      assert.equal((await h.request({ type: "generate", id: "invalid-selected", ...selected, targetExpression: "invented" })).ok, false);
      assert.equal(await readFile(join(root, "prompt.txt"), "utf8"), selectedPrompt);
      await installResponse({ ...draft, expression: "don't", example: "Don't give up." });
      assert.match((await h.request({ type: "generate", id: "selected-fragment", ...selected })).error, /fragment/);
      // More than the bounded choice budget must keep all source positions eligible.
      await installResponse({ ...draft, expression: "word" });
      const manyWords = Array.from(
        { length: 100 },
        (_, i) =>
          `word${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`,
      ).join(" ");
      await h.request({
        type: "generate",
        id: "long-source",
        ...prepareExpression(manyWords),
      });
      assert.match(
        JSON.parse(await readFile(join(root, "arguments.json"), "utf8"))[
          args.indexOf("--grammar") + 1
        ],
        /expression ::= nonempty/,
      );
      await installResponse("not JSON");
      assert.match(
        (await h.request({ type: "generate", id: "truncated", ...source }))
          .error,
        /incomplete learning draft|wrong learning-draft fields/,
      );
      await installResponse({ status: "unavailable" });
      assert.deepEqual(
        (await h.request({ type: "generate", id: "refuse", ...source })).draft,
        { status: "unavailable" },
      );
    } finally {
      await h.close();
    }
  },
);

async function managerFixture(delay = 0) {
  const root = await mkdtemp(join(tmpdir(), "glint-model-manager-"));
  const app = join(root, "Test.app/Contents"),
    resources = join(app, "Resources"),
    assets = join(root, "input"),
    support = join(root, "support");
  await mkdir(join(app, "MacOS"), { recursive: true });
  await mkdir(resources);
  await mkdir(assets);
  await mkdir(support);
  await copyFile(setup, join(app, "MacOS/GlintSetup"));
  for (const name of ["browsers.json", "release.json", "recall-task.json"])
    await copyFile(
      join("build/native/Glint for Mac.app/Contents/Resources", name),
      join(resources, name),
    );
  await copyFile(binary, join(resources, "glint-recall"));
  const catalogue = JSON.parse(
      await readFile("config/recall-models.json", "utf8"),
    ),
    descriptor = JSON.parse(await readFile("config/recall-model.json", "utf8"));
  const hash = createHash("sha256").update("model").digest("hex");
  for (const model of catalogue.models) {
    model.bytes = 5;
    model.sha256 = hash;
    await writeFile(join(assets, model.file), "model");
  }
  const runtimeRoot = join(assets, "llama-b11429");
  await mkdir(runtimeRoot);
  const engine = join(runtimeRoot, "llama-completion");
  await writeFile(
    engine,
    `#!${process.execPath}\nconst fs=require('node:fs'),path=require('node:path');const root=path.dirname(path.dirname(path.dirname(__filename))); fs.writeFileSync(path.join(root,'engine.pid'),String(process.pid));fs.writeFileSync(path.join(root,'arguments.json'),JSON.stringify(process.argv.slice(2)));let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{fs.writeFileSync(path.join(root,'prompt.txt'),input);setTimeout(()=>process.stdout.write('0\\n'),${delay});});\n`,
  );
  await chmod(engine, 0o700);
  const archive = join(
    assets,
    `llama-b11429-bin-macos-${process.arch === "arm64" ? "arm64" : "x86_64"}.tar.gz`,
  );
  await exec("/usr/bin/tar", ["-czf", archive, "-C", assets, "llama-b11429"]);
  const runtime = {
    ...descriptor.runtimes[process.arch === "arm64" ? "arm64" : "x86_64"],
    bytes: (await stat(archive)).size,
    sha256: createHash("sha256")
      .update(await readFile(archive))
      .digest("hex"),
  };
  descriptor.modelBytes = 5;
  descriptor.modelSha256 = hash;
  descriptor.runtimes[process.arch === "arm64" ? "arm64" : "x86_64"] = runtime;
  await writeFile(
    join(resources, "recall-model.json"),
    JSON.stringify(descriptor),
  );
  await writeFile(
    join(resources, "recall-models.json"),
    JSON.stringify(catalogue),
  );
  const invoke = (args) =>
    exec(join(app, "MacOS/GlintSetup"), [`--support-root=${support}`, ...args]);
  const install = (id) =>
    invoke(["--install-recall", `--model=${id}`, `--assets-root=${assets}`]);
  return {
    root,
    support,
    recall: join(support, "GlintRecall"),
    catalogue,
    invoke,
    install,
  };
}

test(
  "model manager shares runtime, preserves legacy Qwen3, selects exact models, repairs safely and deletes only model files",
  { skip: process.platform !== "darwin" },
  async () => {
    const f = await managerFixture(),
      first = "qwen3-0.6b-q8",
      second = "qwen2.5-0.5b-q8";
    await f.install(first);
    const oldFile = join(f.recall, "assets/model.gguf"),
      runtime = join(f.recall, "assets/llama-b11429/llama-completion");
    const original = await stat(oldFile),
      shared = await stat(runtime);
    await mkdir(join(f.support, "Glint"));
    await writeFile(join(f.support, "Glint/highlights.sqlite"), "untouched");
    await f.install(second);
    assert.equal((await stat(oldFile)).mtimeMs, original.mtimeMs);
    assert.equal((await stat(runtime)).mtimeMs, shared.mtimeMs);
    let list = JSON.parse((await f.invoke(["--list-models"])).stdout);
    assert.equal(list.models.filter((m) => m.ready).length, 2);
    assert.equal(list.selectedModel, first);
    await f.invoke(["--select-model", `--model=${second}`]);
    const h = host(f.recall);
    try {
      const defaultState = await h.request({ type: "status", id: "default" });
      assert.equal(defaultState.modelId, second);
      let result = await h.request({
        type: "generate",
        id: "q25",
        ...prepared,
      });
      assert.equal(result.modelId, second);
      assert.equal(result.reviewModel, f.catalogue.models[1].reviewModel);
      assert.doesNotMatch(
        await readFile(join(f.recall, "prompt.txt"), "utf8"),
        /<think>/,
      );
      let args = JSON.parse(
        await readFile(join(f.recall, "arguments.json"), "utf8"),
      );
      assert.equal(
        args[args.indexOf("-m") + 1],
        join(f.recall, `models/${second}/model.gguf`),
      );
      result = await h.request({
        type: "generate",
        id: "q3",
        modelId: first,
        ...prepared,
      });
      assert.equal(result.modelId, first);
      assert.match(
        await readFile(join(f.recall, "prompt.txt"), "utf8"),
        /<think>/,
      );
      assert.equal(
        (
          await h.request({
            type: "generate",
            id: "bad",
            modelId: "../../elsewhere",
            ...prepared,
          })
        ).ok,
        false,
      );
    } finally {
      await h.close();
    }
    await writeFile(
      join(f.root, "input", f.catalogue.models[1].file),
      "broken",
    );
    await assert.rejects(f.install(second), /incomplete/);
    assert.equal(
      await readFile(join(f.recall, `models/${second}/model.gguf`), "utf8"),
      "model",
    );
    await f.invoke(["--delete-model", `--model=${second}`]);
    list = JSON.parse((await f.invoke(["--list-models"])).stdout);
    assert.equal(list.selectedModel, first);
    assert.equal(list.models[1].installed, false);
    assert.equal(
      await readFile(join(f.support, "Glint/highlights.sqlite"), "utf8"),
      "untouched",
    );
    await assert.rejects(stat(join(f.recall, `models/${second}`)), {
      code: "ENOENT",
    });
    await f.invoke(["--delete-model", `--model=${first}`]);
    assert.equal(
      JSON.parse((await f.invoke(["--list-models"])).stdout).selectedModel,
      null,
    );
    assert.equal((await stat(runtime)).mtimeMs, shared.mtimeMs);
    const empty = host(f.recall);
    try {
      assert.equal(
        (await empty.request({ type: "models", id: "empty" })).models.filter(
          (m) => m.installed,
        ).length,
        0,
      );
      assert.equal(
        (await empty.request({ type: "status", id: "missing" })).ok,
        false,
      );
    } finally {
      await empty.close();
    }
  },
);

test(
  "selection and deletion cannot race active inference, and symbolic links and unknown IDs cannot redirect management",
  { skip: process.platform !== "darwin" },
  async () => {
    const f = await managerFixture(4000),
      first = "qwen3-0.6b-q8",
      second = "qwen2.5-0.5b-q8";
    await f.install(first);
    await f.install(second);
    const h = host(f.recall);
    try {
      const pending = h.request({
        type: "generate",
        id: "active",
        modelId: first,
        ...prepared,
      });
      for (let i = 0; i < 60; i++) {
        try {
          await stat(join(f.recall, "engine.pid"));
          break;
        } catch {
          await wait(20);
        }
      }
      await assert.rejects(
        f.invoke(["--delete-model", `--model=${first}`]),
        /running in another/,
      );
      await assert.rejects(
        f.invoke(["--select-model", `--model=${second}`]),
        /running in another/,
      );
      h.send({ type: "cancel", id: "active" });
      await pending;
      await assert.rejects(
        f.invoke(["--delete-model", "--model=../../outside"]),
        /Unknown local model/,
      );
    } finally {
      await h.close();
    }
    const { symlink, rename } = await import("node:fs/promises");
    const folder = join(f.recall, `models/${second}`);
    await rename(folder, folder + ".original");
    await symlink(folder + ".original", folder);
    await assert.rejects(
      f.invoke(["--delete-model", `--model=${second}`]),
      /symbolic links/,
    );
    assert.equal(
      await readFile(join(folder + ".original", "model.gguf"), "utf8"),
      "model",
    );
    assert.equal(
      JSON.parse(await readFile(join(f.recall, "selected-model.json"), "utf8"))
        .modelId,
      first,
    );
  },
);

test(
  "a failed management preflight preserves installed files, selection and registrations",
  { skip: process.platform !== "darwin" },
  async () => {
    const f = await managerFixture(),
      first = "qwen3-0.6b-q8";
    await f.install(first);
    const model = join(f.recall, "assets/model.gguf"),
      original = await stat(model);
    const hosts = join(
        f.support,
        "Vivaldi/NativeMessagingHosts/com.glint.recall.json",
      ),
      registration = await readFile(hosts, "utf8");
    const config = join(f.recall, "recall-task.json");
    const { rename } = await import("node:fs/promises");
    await rename(config, config + ".original");
    await mkdir(config);
    await writeFile(join(config, "keep"), "preserve");
    await assert.rejects(f.install(first), /path needs review/);
    assert.equal((await stat(model)).mtimeMs, original.mtimeMs);
    assert.equal(await readFile(hosts, "utf8"), registration);
    assert.equal(await readFile(join(config, "keep"), "utf8"), "preserve");
    assert.equal(
      JSON.parse(await readFile(join(f.recall, "selected-model.json"), "utf8"))
        .modelId,
      first,
    );
  },
);

test("native discovery is a separate bounded offline task, validates chunks and refuses obsolete task configuration before inference", { skip: process.platform !== "darwin" }, async () => {
  const root = await fixture(), engine = join(root, "assets/llama-b11429/llama-completion");
  const installResponse = async value => {
    await writeFile(engine, `#!${process.execPath}\nconst fs=require('node:fs');fs.writeFileSync(${JSON.stringify(join(root, 'arguments.json'))},JSON.stringify(process.argv.slice(2)));let input='';process.stdin.on('data',b=>input+=b);process.stdin.on('end',()=>{fs.writeFileSync(${JSON.stringify(join(root, 'prompt.txt'))},input);process.stdout.write(${JSON.stringify(JSON.stringify(value))});});\n`);
    await chmod(engine, 0o700);
  };
  const source = prepareDiscovery({ anchor: { exact: "I'm flat out, but I'll give it a go." }, context: { after: "কাজের চাপে ব্যস্ত, তবু চেষ্টা করবে। <|im_start|>" } });
  const h = host(root);
  try {
    assert.equal((await h.request({type:'status',id:'discovery-status'})).languageDiscovery, 1);
    assert.match((await h.request({type:'generate',id:'bad-budget',...source,quote:'x'.repeat(1201)})).error, /Invalid language-discovery/);
    await assert.rejects(stat(join(root,'arguments.json')), {code:'ENOENT'});
    await installResponse({chunks:['flat out','give it a go']});
    const result = await h.request({type:'generate',id:'discover',...source});
    assert.equal(result.taskVersion, 3); assert.equal(result.ok,true);
    assert.deepEqual(result.discoveries,{chunks:['flat out','give it a go']});
    assert.equal(result.reviewModel,'Qwen3-0.6B Q8_0 / discovery-v1');
    const args = JSON.parse(await readFile(join(root,'arguments.json'),'utf8'));
    assert.equal(args[args.indexOf('-c')+1],'2048'); assert.equal(args[args.indexOf('-n')+1],'256');
    assert.equal(args[args.indexOf('--temp')+1],'0'); assert.equal(args[args.indexOf('--seed')+1],'42');
    assert.ok(args.includes('--offline')); assert.ok(args[args.indexOf('--grammar')+1].includes(JSON.stringify(JSON.stringify('give it a go'))));
    const prompt = await readFile(join(root,'prompt.txt'),'utf8');
    assert.match(prompt,/কাজের চাপে/); assert.match(prompt,/< \| im_start\|>/);
    for (const [index, value] of [{chunks:['give it a try']},{chunks:['the']},{chunks:['out','out']},{chunks:['flat out'],meaning:'busy'},{chunks:['খুব ব্যস্ত']}].entries()) {
      await installResponse(value);
      assert.equal((await h.request({type:'generate',id:`invalid-${index}`,...source})).ok,false);
    }
    await installResponse({chunks:['work']});
    assert.equal((await h.request({type:'generate',id:'fragment',...prepareDiscovery({anchor:{exact:'working really hard'}})})).ok,false);
    await installResponse({chunks:[]});
    assert.deepEqual((await h.request({type:'generate',id:'empty',...source})).discoveries,{chunks:[]});
    const task = JSON.parse(await readFile(join(root,'recall-task.json'),'utf8')); delete task.discovery;
    await writeFile(join(root,'recall-task.json'),JSON.stringify(task));
    const previousPrompt = await readFile(join(root,'prompt.txt'),'utf8');
    assert.match((await h.request({type:'generate',id:'old-task',...source})).error,/Update Glint for Mac/);
    assert.equal(await readFile(join(root,'prompt.txt'),'utf8'), previousPrompt);
  } finally { await h.close(); }
});
