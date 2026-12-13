// Fixed synthetic capability, not a real submission key. Only the trusted reference runner imports it.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const CONTRIBUTION_STATUS_FIXTURE_PATH="packages/modules/contribution-status/canonical.synthetic.json";
export const CONTRIBUTION_STATUS_FIXTURE_RECEIPT="11111111-2222-4333-8444-555555555555";
export const CONTRIBUTION_STATUS_FIXTURE_KEY="cd".repeat(32);
export const contributionStatusInput=bytes=>({receipt_id:CONTRIBUTION_STATUS_FIXTURE_RECEIPT,fixture_digest:fixtureSourceDigest(bytes)});
