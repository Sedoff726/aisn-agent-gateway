import { z } from "zod";
import { counter, digest, u64 } from "../primitives.js";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const address=z.string().min(32).max(44).regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/).refine(value=>{
  if(value.length>44)return false;
  let n=0n;for(const c of value){const i=alphabet.indexOf(c);if(i<0)return false;n=n*58n+BigInt(i);}
  return (value.match(/^1*/)?.[0].length??0)+(n===0n?0:Math.ceil(n.toString(16).length/2))===32;
});
export const tokenAccountFixtureInput=z.strictObject({
  network:z.literal("solana-devnet"),address,commitment:z.literal("confirmed"),fixture_digest:digest,
});
export const tokenAccountFixtureOutput=tokenAccountFixtureInput.extend({
  context_slot:counter, owner:z.literal("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
  account_type:z.literal("token_account"),token_program:z.literal("spl-token"),data_length:z.literal(165),
  executable:z.literal(false),lamports:u64,mint:address,token_owner:address,amount:u64,decimals:z.int().min(0).max(255),
  delegate:address.nullable(),close_authority:address.nullable(),state:z.enum(["uninitialized","initialized","frozen"]),
  evidence_mode:z.literal("SYNTHETIC_RPC_FIXTURE"),simulated_rpc_calls:z.literal(2),external_rpc_calls:z.literal(0),
});
