import { z } from "zod";
import { counter, identifier, u64 } from "../primitives.js";

// Scope: the two declared fixture profiles. No RPC, full Solana parser, or SDK import.
const base58Alphabet = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const address = z.string().min(32).max(44).regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/)
  .refine((value) => {
    if (value.length > 44) return false;
    let number = 0n;
    for (const char of value) {
      const digit = base58Alphabet.indexOf(char);
      if (digit < 0) return false;
      number = number * 58n + BigInt(digit);
    }
    const leadingZeroes = value.match(/^1*/)?.[0].length ?? 0;
    const otherBytes = number === 0n ? 0 : Math.ceil(number.toString(16).length / 2);
    return leadingZeroes + otherBytes === 32;
  });

export const solanaInput = z.strictObject({
  address,
  network: z.literal("solana-devnet"),
  commitment: z.literal("confirmed"),
});
export const solanaOutput = solanaInput.extend({
  context_slot: counter,
  lamports: u64,
  owner: z.literal("11111111111111111111111111111111"),
  executable: z.literal(false),
  account_type: z.literal("system_account"),
});
export const solanaGenesis = z.strictObject({
  genesis: z.literal("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG"),
});

export const fixtureInput = z.strictObject({ record_key: identifier });
export const fixtureOutput = fixtureInput.extend({ revision: u64, value: z.string().max(512) });
