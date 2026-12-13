// Synthetic IDs only; no real wallet state or request journal.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const SPONSOR_STATUS_FIXTURE_PATH="packages/modules/sponsor-status/canonical.synthetic.json";
export const SPONSOR_STATUS_FIXTURE_WALLET="US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx";
export const SPONSOR_STATUS_FIXTURE_REQUEST_ID="ab".repeat(32);
export const sponsorStatusInput=bytes=>({network:"solana-devnet",wallet:SPONSOR_STATUS_FIXTURE_WALLET,request_id:SPONSOR_STATUS_FIXTURE_REQUEST_ID,
  fixture_digest:fixtureSourceDigest(bytes)});
