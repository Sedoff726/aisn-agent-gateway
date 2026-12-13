import { z } from "zod";
import { counter, digest, u64 } from "../primitives.js";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58=(bytes:number)=>z.string().min(bytes).max(Math.ceil(bytes*1.366))
  .regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/).refine(value=>{
    if(value.length>Math.ceil(bytes*1.366))return false;
    let n=0n;for(const c of value){const i=alphabet.indexOf(c);if(i<0)return false;n=n*58n+BigInt(i);}
    return (value.match(/^1*/)?.[0].length??0)+(n===0n?0:Math.ceil(n.toString(16).length/2))===bytes;
  });
const address=base58(32);
const delta=z.string().regex(/^(?:0|-?[1-9][0-9]{0,19})(?![\s\S])/)
  .refine(v=>{const n=v.startsWith("-")?v.slice(1):v;return n.length<20||n.length===20&&n<="18446744073709551615";});
const detail=z.enum(["summary_only","unsupported"]);
const parsedType=z.string().min(1).max(64).nullable();
const discriminator=z.string().max(16).regex(/^(?:[0-9a-f]{2})*(?![\s\S])/).nullable();
const warnings=z.enum(["UNSUPPORTED_INSTRUCTION","INSTRUCTION_DETAILS_SUMMARY_ONLY","INNER_INSTRUCTIONS_UNAVAILABLE","TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED"]);
export const transactionFixtureInput=z.strictObject({
  network:z.literal("solana-devnet"),signature:base58(64),commitment:z.literal("confirmed"),fixture_digest:digest,
});
// AMS projections permit bounded scalar arrays, not nested instruction/account objects.
export const transactionFixtureOutput=transactionFixtureInput.extend({
  slot:counter,transaction_version:z.union([z.literal("legacy"),z.literal(0)]),
  execution_status:z.enum(["success","failed"]),transaction_error:z.literal("TRANSACTION_ERROR").nullable(),fee_lamports:u64,
  account_addresses:z.array(address).min(1).max(32),account_signers:z.array(z.boolean()).max(32),
  account_writable:z.array(z.boolean()).max(32),account_sources:z.array(z.enum(["transaction","lookup_table"])).max(32),
  balance_delta_lamports:z.array(delta).max(32),
  instruction_program_ids:z.array(address).max(32),instruction_details:z.array(detail).max(32),
  instruction_parsed_types:z.array(parsedType).max(32),instruction_discriminators:z.array(discriminator).max(32),
  inner_status:z.enum(["AVAILABLE","UNAVAILABLE"]),inner_group_indices:z.array(counter).max(32),
  inner_instruction_parent_indices:z.array(counter).max(32),inner_instruction_program_ids:z.array(address).max(32),
  inner_instruction_details:z.array(detail).max(32),inner_instruction_parsed_types:z.array(parsedType).max(32),
  inner_instruction_discriminators:z.array(discriminator).max(32),
  token_balance_status:z.enum(["EMPTY_IN_FIXTURE","NOT_IMPLEMENTED"]),
  legacy_status:z.enum(["ok","partial"]),legacy_warnings:z.array(warnings).max(4),
  signature_verified:z.literal(false),evidence_mode:z.literal("SYNTHETIC_RPC_FIXTURE"),
  simulated_rpc_calls:z.literal(2),external_rpc_calls:z.literal(0),
}).refine(v=>[v.account_signers,v.account_writable,v.account_sources,v.balance_delta_lamports].every(a=>a.length===v.account_addresses.length)&&
  new Set(v.account_addresses).size===v.account_addresses.length&&
  (v.transaction_version===0||v.account_sources.every(s=>s==="transaction"))&&
  [v.instruction_details,v.instruction_parsed_types,v.instruction_discriminators].every(a=>a.length===v.instruction_program_ids.length)&&
  [v.inner_instruction_details,v.inner_instruction_parent_indices,v.inner_instruction_parsed_types,v.inner_instruction_discriminators].every(a=>a.length===v.inner_instruction_program_ids.length)&&
  v.inner_group_indices.every(i=>i<v.instruction_program_ids.length)&&new Set(v.inner_group_indices).size===v.inner_group_indices.length&&
  v.inner_instruction_parent_indices.every(i=>v.inner_group_indices.includes(i))&&
  (v.inner_status==="AVAILABLE"||v.inner_group_indices.length===0&&v.inner_instruction_parent_indices.length===0)&&
  (v.execution_status==="success")===(v.transaction_error===null)&&
  (v.legacy_status==="ok")===(v.legacy_warnings.length===0)&&new Set(v.legacy_warnings).size===v.legacy_warnings.length&&
  v.legacy_warnings.includes("UNSUPPORTED_INSTRUCTION")===[...v.instruction_details,...v.inner_instruction_details].includes("unsupported")&&
  v.legacy_warnings.includes("INSTRUCTION_DETAILS_SUMMARY_ONLY")===v.instruction_details.includes("summary_only")&&
  v.legacy_warnings.includes("INNER_INSTRUCTIONS_UNAVAILABLE")===(v.inner_status==="UNAVAILABLE")&&
  v.legacy_warnings.includes("TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED")===(v.token_balance_status==="NOT_IMPLEMENTED")&&
  v.instruction_details.every((d,i)=>d==="summary_only"?v.instruction_parsed_types[i]!==null&&v.instruction_discriminators[i]===null:v.instruction_parsed_types[i]===null)&&
  v.inner_instruction_details.every((d,i)=>d==="summary_only"?v.inner_instruction_parsed_types[i]!==null&&v.inner_instruction_discriminators[i]===null:v.inner_instruction_parsed_types[i]===null));
