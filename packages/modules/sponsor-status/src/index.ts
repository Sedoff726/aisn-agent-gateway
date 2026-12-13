import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
// @ts-expect-error The historical JavaScript sponsor client has no declarations. Narrow its read-only surface here.
import { status as legacyStatus, ENDPOINT } from "../../../sponsor/client.mjs";
const readStatus: (args:{wallet:string;requestId:string;fetcher:typeof fetch})=>Promise<unknown>=legacyStatus;

export const MODULE_ID="solana.sponsor.status.fixture.read";
export const PROFILE_ID="sponsor-status-fixture/0.1";
const OPERATION="sponsor.status.fixture.read";
const STATUS_URL="https://aisn-sponsor.infactosnews.workers.dev/v1/status";

/** Synthetic report, not a grant or finalized chain receipt. No caller transport or wallet access. */
export function createSponsorStatusAdapter(manifest:unknown,route:ExecutionRoute,fixtureWallet:string,fixtureRequestId:string,supplied:Uint8Array):ModuleAdapter {
  if(!(supplied instanceof Uint8Array)||supplied.byteLength>LIMITS.payloadBytes)throw new Error("Invalid synthetic fixture bytes.");
  const selectedRoute=Object.freeze({...route}),fixture=new Uint8Array(supplied);
  return {manifest,async execute(input,ctx){
    if(ctx.contract.profile_id!==PROFILE_ID||ctx.contract.module.module_id!==MODULE_ID)
      return {status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE"};
    const allowed=approvedOperation(ctx,OPERATION,selectedRoute);
    if(!allowed||allowed.allowance.category!=="LOCAL"||ctx.contract.budget.hard_max_rpc_dispatch_attempts!==0||
      ctx.contract.budget.hard_max_dispatch_attempts!==1||allowed.allowance.max_attempts_per_call!==1||
      allowed.allowance.max_retries_per_call!==0)return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    if(input.wallet!==fixtureWallet||input.request_id!==fixtureRequestId)return {status:"EXECUTION_ERROR",code:"INPUT_MISMATCH"};
    const body=fixtureBytes(input),max=ctx.contract.budget.max_payload_bytes;
    if(Math.max(body.length,fixture.length)>max||fixture.length>4096)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(await sha256(fixture)!==input.fixture_digest)return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    const requestRef=await ctx.observations.retain(selectedRoute.source_id,"sponsor-status-fixture-request",body);
    const fixtureRef=await ctx.observations.retain(selectedRoute.source_id,"sponsor-status-synthetic-response",fixture,true);
    if(ctx.remainingMs()<=0)return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0,blocked=false;
    const requested=JSON.stringify({wallet:fixtureWallet,requestId:fixtureRequestId});
    const fail=async(code:"FORBIDDEN_OPERATION"|"DEADLINE_EXCEEDED"|"RESULT_MISMATCH"|"SIZE_LIMIT")=>{
      const error_ref=await ctx.observations.retain(selectedRoute.source_id,"fixture-local-error",fixtureBytes({code}));
      attempt.respond(requestRef,{type:"LOCAL_FAILURE",reason:code==="SIZE_LIMIT"?"SIZE_LIMIT":
        code==="DEADLINE_EXCEEDED"?"OPERATION_TIMEOUT":"OPERATION_FAILED",error_ref});
      return {status:"EXECUTION_ERROR" as const,code};
    };
    let report:unknown;
    try{
      report=await readStatus({wallet:fixtureWallet,requestId:fixtureRequestId,fetcher:async(url,init)=>{
        const headers=new Headers(init?.headers);let n=0;headers.forEach(()=>n++);
        if(blocked||count!==0||ENDPOINT+"/v1/status"!==STATUS_URL||url!==STATUS_URL||
          init?.method!=="POST"||init.redirect!=="error"||n!==1||headers.get("content-type")!=="application/json"||
          init.body!==requested||!init.signal||init.signal.aborted||ctx.remainingMs()<=0){
          blocked=true;throw new Error("FIXTURE_ONLY");
        }
        count++;
        return new Response(new Uint8Array(fixture),{status:200,headers:{"content-type":"application/json"}});
      }});
    }catch{
      return fail(blocked?"FORBIDDEN_OPERATION":ctx.remainingMs()<=0?"DEADLINE_EXCEEDED":"RESULT_MISMATCH");
    }
    if(blocked)return fail("FORBIDDEN_OPERATION");
    if(ctx.remainingMs()<=0)return fail("DEADLINE_EXCEEDED");
    // Legacy status() returns only the report body; it doesn't validate HTTP status or authenticate an echo.
    // Accept only the exact finalized report shape exercised by the existing SDK tests.
    if(count!==1||!report||typeof report!=="object"||Array.isArray(report)||
      JSON.stringify(Object.keys(report).sort())!==JSON.stringify(["signature","slot","status"]))
      return fail("RESULT_MISMATCH");
    // Do not accept invalid UTF-8 silently repaired by the historical JSON decoder.
    try{if(JSON.stringify(JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(fixture)))!==JSON.stringify(report))
      return fail("RESULT_MISMATCH");}catch{return fail("RESULT_MISMATCH");}
    const r=report as Record<string,unknown>;
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,reported_status:r.status,reported_signature:r.signature,reported_slot:r.slot,
      response_echo_binding:"ABSENT",report_scope:"HOST_SELECTED_SYNTHETIC_REPLY",grant_verified:false,finalized_rpc_verified:false,
      action:"VERIFY_ONLY_DO_NOT_RESUBMIT",evidence_mode:"SYNTHETIC_HTTP_FIXTURE",simulated_http_calls:count,
      external_http_calls:0,external_rpc_calls:0});
    if(parsed.status!=="VALID")return fail("RESULT_MISMATCH");
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return fail("SIZE_LIMIT");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
