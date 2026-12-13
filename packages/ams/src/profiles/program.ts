import { z } from "zod";
import { counter, digest, u64 } from "../primitives.js";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const address=z.string().min(32).max(44).regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/).refine(value=>{
  if(value.length>44)return false;
  let n=0n;for(const c of value){const i=alphabet.indexOf(c);if(i<0)return false;n=n*58n+BigInt(i);}
  return (value.match(/^1*/)?.[0].length??0)+(n===0n?0:Math.ceil(n.toString(16).length/2))===32;
});
export const programFixtureInput=z.strictObject({
  network:z.literal("solana-devnet"),address,programdata_address:address,commitment:z.literal("confirmed"),fixture_digest:digest,
});
export const programFixtureOutput=programFixtureInput.extend({
  program_context_slot:counter,programdata_context_slot:counter,
  owner:z.literal("BPFLoaderUpgradeab1e11111111111111111111111"),
  account_type:z.literal("program"),loader:z.literal("loader-v3"),data_length:z.literal(36),
  executable:z.literal(true),lamports:u64,deployment_slot:u64,
  upgrade_authority:address.nullable(),upgrade_authority_status:z.enum(["present","revoked"]),
  idl_status:z.literal("unavailable"),legacy_status:z.literal("partial"),
  observation_atomicity:z.literal("NOT_ESTABLISHED"),
  evidence_mode:z.literal("SYNTHETIC_RPC_FIXTURE"),simulated_rpc_calls:z.literal(3),external_rpc_calls:z.literal(0),
}).refine(v=>(v.upgrade_authority_status==="present")===(v.upgrade_authority!==null))
  .refine(v=>/^\d{1,20}$/.test(v.deployment_slot)&&Number.isSafeInteger(v.programdata_context_slot)&&BigInt(v.deployment_slot)<=BigInt(v.programdata_context_slot));
