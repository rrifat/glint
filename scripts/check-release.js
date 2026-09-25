import { releaseConfig } from "./release-config.js";
const release = await releaseConfig({ publicRelease: true });
if (!process.env.GLINT_SIGNING_IDENTITY || !process.env.GLINT_NOTARY_PROFILE)
  throw new Error(
    "Set GLINT_SIGNING_IDENTITY and GLINT_NOTARY_PROFILE for the signed Mac release.",
  );
console.log(
  `Public release configuration ready for ${release.version}. Store review, signed Firefox distribution and browser acceptance are still required.`,
);
