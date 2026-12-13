import { z } from "zod";
import { counter, digest, u64 } from "../primitives.js";
const alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58 = (bytes: number) => z.string().min(bytes).max(Math.ceil(bytes * 1.366))
  .regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/).refine(value => {
    if (value.length > Math.ceil(bytes * 1.366)) return false;
    let n=0n;
    for(const c of value) { const i=alphabet.indexOf(c); if(i<0)return false; n=n*58n+BigInt(i); }
    return (value.match(/^1*/)?.[0].length??0)+(n===0n?0:Math.ceil(n.toString(16).length/2))===bytes;
  });
export const selfTestFixtureInput = z.strictObject({
  network: z.literal("solana-devnet"), signature: base58(64), expected_signer: base58(32),
  expected_challenge: z.string().length(32).regex(/^[0-9a-f]{32}$/), fixture_digest: digest,
});
export const selfTestFixtureOutput = selfTestFixtureInput.extend({
  program_id: base58(32), slot: counter, fee_lamports: u64,
  fixture_match: z.literal(true), evidence_mode: z.literal("SYNTHETIC_RPC_FIXTURE"),
  fixture_commitment: z.literal("finalized"), agent_identity_verified: z.literal(false),
  simulated_rpc_calls: z.literal(2), external_rpc_calls: z.literal(0),
});
