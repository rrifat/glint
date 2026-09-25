import { createHash, createPublicKey } from "node:crypto";
import { readFile } from "node:fs/promises";

export function extensionId(key) {
  const der = Buffer.from(key, "base64");
  const publicKey = createPublicKey({ key: der, format: "der", type: "spki" });
  if (publicKey.asymmetricKeyType !== "rsa")
    throw new Error("The Chromium public key must be an RSA store public key.");
  return [...createHash("sha256").update(der).digest().subarray(0, 16)]
    .map((byte) => String.fromCharCode(97 + (byte >> 4), 97 + (byte & 15)))
    .join("");
}

export async function releaseConfig({ publicRelease = false } = {}) {
  const source = JSON.parse(await readFile("config/release.json", "utf8"));
  const { version } = JSON.parse(await readFile("package.json", "utf8"));
  const manifest = JSON.parse(await readFile("public/manifest.json", "utf8"));
  const ids = [...source.additionalChromiumIds];
  if (source.chromiumPublicKey) ids.push(extensionId(source.chromiumPublicKey));
  if (!publicRelease) ids.push(...source.developmentChromiumIds);
  if (ids.some((id) => !/^[a-p]{32}$/.test(id)))
    throw new Error("Invalid Chromium extension ID in config/release.json.");
  if (source.macDownloadUrl) {
    const url = new URL(source.macDownloadUrl);
    if (url.protocol !== "https:" || url.username || url.password)
      throw new Error(
        "The Mac download URL must use HTTPS without credentials.",
      );
  }
  if (publicRelease && (!source.chromiumPublicKey || !source.macDownloadUrl))
    throw new Error(
      "Public release requires the Chrome Web Store public key and a real Mac download URL in config/release.json.",
    );
  if (manifest.version !== version)
    throw new Error("Release versions do not match.");
  return {
    version,
    channel: publicRelease ? "public" : "preview",
    chromiumIds: [...new Set(ids)],
    firefoxIds: [manifest.browser_specific_settings.gecko.id],
    chromiumPublicKey: source.chromiumPublicKey,
    macDownloadUrl: source.macDownloadUrl,
  };
}
