// Fixed expectations independent of the selected response bytes. No network or adapter import.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const SELF_TEST_FIXTURE_PATH="packages/modules/verify-self-test/canonical.synthetic.json";
export const selfTestFixtureInput = bytes => ({
  network:"solana-devnet",
  signature:"2AXDGYSE4f2sz7tvMMzyHvUfcoJmxudvdhBcmiUSo6ijwfYmfZYsKRxboQMPh3R4kUhXRVdtSXFXMheka4Rc4P2",
  expected_signer:"US517G5965aydkZ46HS38QLi7UQiSojurfbQfKCELFx",expected_challenge:"ab".repeat(16),
  fixture_digest:fixtureSourceDigest(bytes),
});
