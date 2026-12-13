import { z } from "zod";
import { counter, digest } from "../primitives.js";
const alphabet="123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const base58=(bytes:number)=>z.string().min(bytes).max(Math.ceil(bytes*1.366))
  .regex(/^[1-9A-HJ-NP-Za-km-z]+(?![\s\S])/).refine(value=>{
    if(value.length>Math.ceil(bytes*1.366))return false;
    let n=0n;for(const c of value){const i=alphabet.indexOf(c);if(i<0)return false;n=n*58n+BigInt(i);}
    return (value.match(/^1*/)?.[0].length??0)+(n===0n?0:Math.ceil(n.toString(16).length/2))===bytes;
  });
export const sponsorStatusInput=z.strictObject({
  network:z.literal("solana-devnet"),wallet:base58(32),request_id:digest,fixture_digest:digest,
});
export const sponsorStatusOutput=sponsorStatusInput.extend({
  reported_status:z.literal("finalized"),reported_signature:base58(64),reported_slot:counter,
  response_echo_binding:z.literal("ABSENT"),report_scope:z.literal("HOST_SELECTED_SYNTHETIC_REPLY"),
  grant_verified:z.literal(false),finalized_rpc_verified:z.literal(false),
  action:z.literal("VERIFY_ONLY_DO_NOT_RESUBMIT"),evidence_mode:z.literal("SYNTHETIC_HTTP_FIXTURE"),
  simulated_http_calls:z.literal(1),external_http_calls:z.literal(0),external_rpc_calls:z.literal(0),
});
