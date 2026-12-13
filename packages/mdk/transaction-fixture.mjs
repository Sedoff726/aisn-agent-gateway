// Fixed expected signature independent of supplied fixture bytes.
import { fixtureSourceDigest } from "./local-fixture.mjs";
export const TRANSACTION_FIXTURE_PATH="packages/modules/transaction/canonical.synthetic.json";
export const TRANSACTION_FIXTURE_SIGNATURE="2AXDGYSE4f2sz7tvMMzyHvUfcoJmxudvdhBcmiUSo6ijwfYmfZYsKRxboQMPh3R4kUhXRVdtSXFXMheka4Rc4P2";
export const transactionFixtureInput=bytes=>({network:"solana-devnet",signature:TRANSACTION_FIXTURE_SIGNATURE,
  commitment:"confirmed",fixture_digest:fixtureSourceDigest(bytes)});
