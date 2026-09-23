import {
  mkdtemp,
  mkdir,
  copyFile,
  writeFile,
  readFile,
  chmod,
  rename,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { tmpdir, arch } from "node:os";
import { join, resolve } from "node:path";
const { version } = JSON.parse(await readFile("package.json", "utf8"));
const work = await mkdtemp(join(tmpdir(), "glint-native-package-"));
const folder = `glint-${version}-macos-${arch()}`;
const directory = join(work, folder);
await mkdir(directory);
await copyFile("build/native/glint-sync", join(directory, "glint-sync"));
await copyFile("docs/local-sync.md", join(directory, "README.md"));
await writeFile(
  join(directory, "install.command"),
  '#!/bin/bash\nset -eu\ncd -- "$(dirname -- "$0")"\nprintf "Paste Glint extension ID from Helium (Glint > Sync on this Mac): "\nIFS= read -r glint_extension_id\n./glint-sync --install "$glint_extension_id"\nprintf "Press Enter to close."\nIFS= read -r glint_done\n',
);
await chmod(join(directory, "install.command"), 0o700);
const archive = join(work, `${folder}.zip`);
execFileSync("zip", ["-q", "-r", archive, folder], { cwd: work });
execFileSync("unzip", ["-t", archive]);
await rename(archive, resolve(`${folder}.zip`));
console.log(`Created ${folder}.zip (unsigned local build).`);
