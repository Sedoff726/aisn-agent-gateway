// Fixed expected target independent of supplied fixture bytes.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const TOKEN_ACCOUNT_FIXTURE_PATH="packages/modules/token-account/canonical.synthetic.json";
export const TOKEN_ACCOUNT_FIXTURE_ADDRESS="cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
export const tokenAccountFixtureInput=bytes=>({network:"solana-devnet",address:TOKEN_ACCOUNT_FIXTURE_ADDRESS,
  commitment:"confirmed",fixture_digest:fixtureSourceDigest(bytes)});
