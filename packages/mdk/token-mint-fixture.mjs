// Fixed expected target independent of supplied fixture bytes.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const TOKEN_MINT_FIXTURE_PATH="packages/modules/token-mint/canonical.synthetic.json";
export const TOKEN_MINT_FIXTURE_ADDRESS="US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
export const tokenMintFixtureInput=bytes=>({network:"solana-devnet",address:TOKEN_MINT_FIXTURE_ADDRESS,
  commitment:"confirmed",fixture_digest:fixtureSourceDigest(bytes)});
