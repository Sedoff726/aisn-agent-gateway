// Fixed expected target independent of supplied fixture bytes.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const PROGRAM_FIXTURE_PATH="packages/modules/program/canonical.synthetic.json";
export const PROGRAM_FIXTURE_ADDRESS="cGfHiC6Kgg3FpFZvgwGcswsCRtp4aBP2fzuXRQPizuN";
export const PROGRAMDATA_FIXTURE_ADDRESS="US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
export const programFixtureInput=bytes=>({network:"solana-devnet",address:PROGRAM_FIXTURE_ADDRESS,programdata_address:PROGRAMDATA_FIXTURE_ADDRESS,
  commitment:"confirmed",fixture_digest:fixtureSourceDigest(bytes)});
