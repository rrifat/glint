import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  stat,
  cp,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { extensionId, releaseConfig } from "../scripts/release-config.js";
const exec = promisify(execFile);
const app = resolve("build/native/Glint for Mac.app");
const binary = join(app, "Contents/MacOS/GlintSetup");
const id = "a".repeat(32),
  second = "b".repeat(32);
const browsers = JSON.parse(await readFile("native/browsers.json", "utf8"));
const read = async (path) => JSON.parse(await readFile(path, "utf8"));
const fixture = () => mkdtemp(join(tmpdir(), "glint-setup-test-"));
const install = (root, args = []) =>
  exec(binary, [
    "--install",
    `--support-root=${root}`,
    `--chromium-id=${id}`,
    ...args,
  ]);

test(
  "setup installs all standard browser locations, repairs registrations and preserves existing data and IDs",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture();
    await mkdir(join(root, "Glint"));
    const database = join(root, "custom.sqlite");
    const config = JSON.stringify({ database, retained: "user setting" });
    await writeFile(join(root, "Glint/config.json"), config);
    await writeFile(database, "existing database bytes");
    await install(root);
    for (const browser of browsers) {
      const path = join(
        root,
        browser.folder,
        "NativeMessagingHosts/com.glint.sync.json",
      );
      const host = await read(path);
      assert.equal(host.path, join(root, "Glint/glint-sync"));
      if (browser.engine === "chromium")
        assert.ok(host.allowed_origins.includes(`chrome-extension://${id}/`));
      else
        assert.ok(
          host.allowed_extensions.includes("persistent-highlighter@local"),
        );
      assert.equal((await stat(path)).mode & 0o777, 0o600);
    }
    await exec(binary, [
      "--install",
      `--support-root=${root}`,
      `--chromium-id=${second}`,
    ]);
    const vivaldi = await read(
      join(root, "Vivaldi/NativeMessagingHosts/com.glint.sync.json"),
    );
    assert.ok(vivaldi.allowed_origins.includes(`chrome-extension://${id}/`));
    assert.ok(
      vivaldi.allowed_origins.includes(`chrome-extension://${second}/`),
    );
    assert.equal(
      await readFile(join(root, "Glint/config.json"), "utf8"),
      config,
    );
    assert.equal(await readFile(database, "utf8"), "existing database bytes");
    assert.equal(
      (await stat(join(root, "Glint/glint-sync"))).mode & 0o777,
      0o700,
    );
    assert.deepEqual(
      await readFile(join(root, "Glint/glint-sync")),
      await readFile(join(app, "Contents/Resources/glint-sync")),
    );
  },
);

test(
  "setup dry run writes nothing and preflights foreign, malformed and symbolic-link registrations",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture();
    await install(root, ["--dry-run"]);
    await assert.rejects(stat(join(root, "Glint")), { code: "ENOENT" });
    const directory = join(root, "Vivaldi/NativeMessagingHosts");
    await mkdir(directory, { recursive: true });
    const path = join(directory, "com.glint.sync.json");
    const foreign = JSON.stringify({
      name: "com.glint.sync",
      path: "/another/helper",
      type: "stdio",
      allowed_origins: [],
    });
    await writeFile(path, foreign);
    await assert.rejects(install(root), /will not overwrite/);
    assert.equal(await readFile(path, "utf8"), foreign);
    await assert.rejects(stat(join(root, "Glint")), { code: "ENOENT" });
    await writeFile(path, "not json");
    await assert.rejects(install(root));
    await assert.rejects(stat(join(root, "Glint")), { code: "ENOENT" });
    const linked = await fixture();
    await symlink(root, join(linked, "Glint"));
    await assert.rejects(install(linked), /symbolic link/);
  },
);

test(
  "public app refuses extra extension IDs and setup preserves invalid config for review",
  { skip: process.platform !== "darwin" },
  async () => {
    const root = await fixture();
    await mkdir(join(root, "Glint"));
    await writeFile(
      join(root, "Glint/config.json"),
      '{"database":"relative.sqlite"}',
    );
    await assert.rejects(install(root), /configuration needs review/);
    assert.equal(
      await readFile(join(root, "Glint/config.json"), "utf8"),
      '{"database":"relative.sqlite"}',
    );
    const clone = join(await fixture(), "Glint for Mac.app");
    await cp(app, clone, { recursive: true });
    const configPath = join(clone, "Contents/Resources/release.json");
    await writeFile(
      configPath,
      JSON.stringify({ ...(await read(configPath)), channel: "public" }),
    );
    await assert.rejects(
      exec(join(clone, "Contents/MacOS/GlintSetup"), [
        "--install",
        `--support-root=${root}`,
        `--chromium-id=${id}`,
      ]),
      /only the published/,
    );
  },
);

test("release identities derive from the store key and public builds reject unfinished configuration", async () => {
  const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const key = publicKey
    .export({ type: "spki", format: "der" })
    .toString("base64");
  assert.match(extensionId(key), /^[a-p]{32}$/);
  assert.equal(extensionId(key), extensionId(key));
  assert.throws(() => extensionId("not a public key"));
  const source = JSON.parse(await readFile("config/release.json", "utf8"));
  if (!source.chromiumPublicKey || !source.macDownloadUrl)
    await assert.rejects(
      releaseConfig({ publicRelease: true }),
      /Public release requires/,
    );
});
