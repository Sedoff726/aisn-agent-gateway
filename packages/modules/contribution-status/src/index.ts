import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
// @ts-expect-error Historical JS handler has no declarations. Narrow its injected read-only inbox surface.
import { createContributionHandler as legacyHandler } from "../../../contribution/handler.mjs";
// @ts-expect-error Historical JS contract exposes the safe typed status failure through this class.
import { ContributionError } from "../../../contribution/contract.mjs";
// @ts-expect-error Historical JS hint constants have no declarations.
import { HINT_HEADER,HINT_VERSION } from "../../../contribution/status-hints.mjs";
const handler: (args:{enabled:true;host:string;inbox:{status:(token:unknown,options:unknown)=>unknown};statusOptions:{hints:true}})=>
  (request:Request)=>Promise<Response>=legacyHandler;
const HOST="aisn-contribution-gateway.infactosnews.workers.dev";
const URL="https://"+HOST+"/v1/contributions/status";
export const MODULE_ID="contribution.status.fixture.read";
export const PROFILE_ID="contribution-status-fixture/0.1";
const OPERATION="contribution.status.fixture.read";

/** The capability is a host-only synthetic value; not input, evidence, output, or a real credential. */
export function createContributionStatusAdapter(manifest:unknown,route:ExecutionRoute,fixtureReceipt:string,fixtureKey:string,supplied:Uint8Array):ModuleAdapter {
  if(!(supplied instanceof Uint8Array)||supplied.byteLength>LIMITS.payloadBytes||!/^[a-f0-9]{64}$/.test(fixtureKey))
    throw new Error("Invalid synthetic fixture configuration.");
  const selectedRoute=Object.freeze({...route}),fixture=new Uint8Array(supplied);
  return {manifest,async execute(input,ctx){
    if(ctx.contract.profile_id!==PROFILE_ID||ctx.contract.module.module_id!==MODULE_ID)
      return {status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE"};
    const allowed=approvedOperation(ctx,OPERATION,selectedRoute);
    if(!allowed||allowed.allowance.category!=="LOCAL"||ctx.contract.budget.hard_max_rpc_dispatch_attempts!==0||
      ctx.contract.budget.hard_max_dispatch_attempts!==1||allowed.allowance.max_attempts_per_call!==1||
      allowed.allowance.max_retries_per_call!==0)return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    if(input.receipt_id!==fixtureReceipt)return {status:"EXECUTION_ERROR",code:"INPUT_MISMATCH"};
    const body=fixtureBytes(input),max=ctx.contract.budget.max_payload_bytes;
    if(Math.max(body.length,fixture.length)>max||fixture.length>16384)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(await sha256(fixture)!==input.fixture_digest)return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    // Validate before retention: never store arbitrary response text or the capability.
    let report:Record<string,unknown>,text:string;
    const invalid=()=>({status:"EXECUTION_ERROR" as const,code:"RESULT_MISMATCH" as const});
    try{
      text=new TextDecoder("utf-8",{fatal:true}).decode(fixture);
      const value:unknown=JSON.parse(text);
      if(!value||typeof value!=="object"||Array.isArray(value))return invalid();
      report=value as Record<string,unknown>;
      const canonical=JSON.stringify(report);
      if(text!==canonical&&text!==canonical+"\n")return invalid();
      const names=["schema_version","receipt_id","status","updated_at","published","applied"];
      if(Object.hasOwn(report,"next_action")){
        if(typeof report.next_action!=="string")return invalid();
        names.push("next_action");
      }
      if(Object.keys(report).length!==names.length||!names.every(k=>Object.hasOwn(report,k))||
        report.receipt_id!==fixtureReceipt||text.includes(fixtureKey)||new TextDecoder().decode(body).includes(fixtureKey))return invalid();
    }catch{return invalid();}
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,report_schema_version:report.schema_version,
      review_status:report.status,reported_updated_at:report.updated_at,reported_published:report.published,
      reported_applied:report.applied,reported_next_action:report.next_action??null,publication_authorized:false,
      publication_verified:false,remote_authenticated:false,hint_authority:"ADVISORY_ONLY",
      evidence_mode:"SYNTHETIC_HTTP_FIXTURE",simulated_http_calls:1,external_http_calls:0});
    if(parsed.status!=="VALID")return invalid();
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(new TextDecoder().decode(bytes).includes(fixtureKey))return invalid();
    const requestRef=await ctx.observations.retain(selectedRoute.source_id,"contribution-status-fixture-request",body);
    const fixtureRef=await ctx.observations.retain(selectedRoute.source_id,"contribution-status-synthetic-response",fixture,true);
    if(ctx.remainingMs()<=0)return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0,blocked=false;
    const fail=async(code:"FORBIDDEN_OPERATION"|"DEADLINE_EXCEEDED"|"RESULT_MISMATCH")=>{
      const error_ref=await ctx.observations.retain(selectedRoute.source_id,"fixture-local-error",fixtureBytes({code}));
      attempt.respond(requestRef,{type:"LOCAL_FAILURE",reason:code==="DEADLINE_EXCEEDED"?"OPERATION_TIMEOUT":"OPERATION_FAILED",error_ref});
      return {status:"EXECUTION_ERROR" as const,code};
    };
    try{
      // The inbox exposes only status, not submit/review/list/consent/dispatch or a database.
      const options={hints:true as const};
      const read=handler({enabled:true,host:HOST,statusOptions:options,inbox:{status(token,opts){
        if(count!==0||token!==fixtureKey||opts!==options||ctx.remainingMs()<=0){
          blocked=true;throw new ContributionError("STATUS_NOT_FOUND",404);
        }
        count++;return structuredClone(report);
      }}});
      // Direct in-process Request/handler invocation. No fetch(), curl, process or real endpoint.
      const reply=await read(new Request(URL,{method:"GET",redirect:"error",headers:{
        "AISN-Submission-Key":fixtureKey,"Accept":"application/json",[HINT_HEADER]:HINT_VERSION}}));
      if(blocked)return fail("FORBIDDEN_OPERATION");
      if(ctx.remainingMs()<=0)return fail("DEADLINE_EXCEEDED");
      if(count!==1||reply.status!==200||reply.headers.get("content-type")!=="application/json; charset=utf-8"||
        reply.headers.get("cache-control")!=="no-store"||await reply.text()!==JSON.stringify(report))return fail("RESULT_MISMATCH");
    }catch{return fail(blocked?"FORBIDDEN_OPERATION":"RESULT_MISMATCH");}
    if(ctx.remainingMs()<=0)return fail("DEADLINE_EXCEEDED");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
