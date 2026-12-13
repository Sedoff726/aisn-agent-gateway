import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
import { Gateway, DEVNET, GENESIS } from "#aisn/sdk";

export const MODULE_ID="solana.program.fixture.inspect";
export const PROFILE_ID="solana-program-fixture/0.1";
const OPERATION="program.fixture.inspect";
const RPC_URL="https://program-fixture.invalid/rpc";
const LOADER="BPFLoaderUpgradeab1e11111111111111111111111";

/** Host-selected immutable offline account response; target separately pinned by host. */
export function createProgramFixtureAdapter(manifest:unknown,route:ExecutionRoute,fixtureAddress:string,programdataAddress:string,supplied:Uint8Array):ModuleAdapter {
  if(!(supplied instanceof Uint8Array)||supplied.byteLength>LIMITS.payloadBytes)throw new Error("Invalid synthetic fixture bytes.");
  const selectedRoute=Object.freeze({...route}),fixture=new Uint8Array(supplied);
  return {manifest,async execute(input,ctx){
    if(ctx.contract.profile_id!==PROFILE_ID||ctx.contract.module.module_id!==MODULE_ID)
      return {status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE"};
    const allowed=approvedOperation(ctx,OPERATION,selectedRoute);
    if(!allowed||allowed.allowance.category!=="LOCAL"||ctx.contract.budget.hard_max_rpc_dispatch_attempts!==0||
      ctx.contract.budget.hard_max_dispatch_attempts!==1||allowed.allowance.max_attempts_per_call!==1||
      allowed.allowance.max_retries_per_call!==0)return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    if(input.address!==fixtureAddress||input.programdata_address!==programdataAddress||fixtureAddress===programdataAddress)return {status:"EXECUTION_ERROR",code:"INPUT_MISMATCH"};
    const body=fixtureBytes(input),max=ctx.contract.budget.max_payload_bytes;
    if(Math.max(body.length,fixture.length)>max)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(await sha256(fixture)!==input.fixture_digest)return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    // Retain the exact bundle of ordered synthetic response texts.
    let replies:unknown;
    try{replies=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(fixture));}catch{return {status:"EXECUTION_ERROR",code:"RESULT_MISMATCH"};}
    if(!Array.isArray(replies)||replies.length!==2||replies.some(r=>typeof r!=="string"))
      return {status:"EXECUTION_ERROR",code:"RESULT_MISMATCH"};
    const responses=replies as string[];
    const requestRef=await ctx.observations.retain(selectedRoute.source_id,"program-fixture-request",body);
    const fixtureRef=await ctx.observations.retain(selectedRoute.source_id,"program-synthetic-response-bundle",fixture,true);
    if(ctx.remainingMs()<=0)return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0,blocked=false;
    const requested=[
      JSON.stringify({jsonrpc:"2.0",id:1,method:"getGenesisHash",params:[]}),
      JSON.stringify({jsonrpc:"2.0",id:2,method:"getAccountInfo",params:[input.address,{encoding:"jsonParsed",commitment:"confirmed"}]}),
      JSON.stringify({jsonrpc:"2.0",id:3,method:"getAccountInfo",params:[input.programdata_address,{encoding:"base64",commitment:"confirmed",dataSlice:{offset:0,length:45}}]}),
    ];
    const gateway=new Gateway({rpcUrl:RPC_URL,maxCalls:3,retries:0,
      timeoutMs:Math.max(1,Math.min(15000,Math.floor(ctx.remainingMs()))),
      fetcher:async(url,init)=>{
        const headers=new Headers(init?.headers);let n=0;headers.forEach(()=>n++);
        if(blocked||count>=3||url!==RPC_URL||init?.method!=="POST"||init.redirect!=="error"||
          n!==1||headers.get("content-type")!=="application/json"||init.body!==requested[count]||
          !init.signal||init.signal.aborted||ctx.remainingMs()<=0){blocked=true;throw new Error("FIXTURE_ONLY");}
        count++;
        return count===1?Response.json({jsonrpc:"2.0",id:1,result:GENESIS}):
          new Response(responses[count-2],{status:200,headers:{"content-type":"application/json"}});
      }});
    const result=await gateway.run("discover",{schema_version:1,network:input.network,target:input.address});
    const fail=async(code:"FORBIDDEN_OPERATION"|"DEADLINE_EXCEEDED"|"RESULT_MISMATCH"|"SIZE_LIMIT"|"NOT_FOUND"|"UNSUPPORTED_PROFILE")=>{
      const error_ref=await ctx.observations.retain(selectedRoute.source_id,"fixture-local-error",fixtureBytes({code}));
      attempt.respond(requestRef,{type:"LOCAL_FAILURE",reason:code==="SIZE_LIMIT"?"SIZE_LIMIT":code==="NOT_FOUND"?"NOT_FOUND":
        code==="DEADLINE_EXCEEDED"?"OPERATION_TIMEOUT":"OPERATION_FAILED",error_ref});
      return {status:"EXECUTION_ERROR" as const,code,...(result.error?{legacy:{code:result.error.code,retryable:result.error.retryable}}:{})};
    };
    if(blocked)return fail("FORBIDDEN_OPERATION");
    if(ctx.remainingMs()<=0)return fail("DEADLINE_EXCEEDED");
    if(result.error?.code==="NOT_FOUND")return fail("NOT_FOUND");
    const r=result.result;
    if(r&&(r.type!=="program"||r.owner!==LOADER||r.executable!==true||r.loader!=="loader-v3"))return fail("UNSUPPORTED_PROFILE");
    // Only the SDK's intentional IDL gap is accepted; ProgramData failure is not.
    if(result.status!=="partial"||result.error!==null||result.operation!=="discover"||result.schema_version!==1||
      result.network!==DEVNET||count!==3||result.usage.rpc_calls!==3||result.evidence.commitment!=="confirmed"||
      JSON.stringify(result.evidence.rpc_methods)!==JSON.stringify(["getGenesisHash","getAccountInfo","getAccountInfo"])||
      !r||r.address!==input.address||r.programdata_address!==input.programdata_address||
      r.idl_status!=="unavailable"||!["present","revoked"].includes(String(r.upgrade_authority_status)))return fail("RESULT_MISMATCH");
    // Preserve each response slot even when the SDK de-duplicates equal slots.
    type Raw={result?:{context?:{slot?:unknown};value?:{owner?:unknown;executable?:unknown;space?:unknown;data?:unknown}}};
    let program:Raw,pd:Raw;
    try{program=JSON.parse(responses[0]!);pd=JSON.parse(responses[1]!);}catch{return fail("RESULT_MISMATCH");}
    const a=program?.result?.value,d=pd?.result?.value;
    const slot=program?.result?.context?.slot,pdSlot=pd?.result?.context?.slot;
    if(a?.owner!==LOADER||a?.executable!==true||a.space!==36||r.data_length!==36||
      d?.owner!==LOADER||d?.executable!==false||typeof d.space!=="number"||!Number.isSafeInteger(d.space)||d.space<45||
      typeof slot!=="number"||typeof pdSlot!=="number"||
      JSON.stringify(result.evidence.slots)!==JSON.stringify([...new Set([slot,pdSlot])])||
      JSON.stringify(result.warnings)!==JSON.stringify(slot===pdSlot?["IDL_UNAVAILABLE"]:["IDL_UNAVAILABLE","NON_ATOMIC_SLOTS"]))
      return fail("RESULT_MISMATCH");
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,program_context_slot:slot,programdata_context_slot:pdSlot,
      owner:r.owner,account_type:r.type,loader:r.loader,data_length:r.data_length,executable:r.executable,lamports:r.lamports,
      deployment_slot:r.deployment_slot,upgrade_authority:r.upgrade_authority,upgrade_authority_status:r.upgrade_authority_status,
      idl_status:r.idl_status,legacy_status:result.status,observation_atomicity:"NOT_ESTABLISHED",evidence_mode:"SYNTHETIC_RPC_FIXTURE",
      simulated_rpc_calls:count,external_rpc_calls:0});
    if(parsed.status!=="VALID")return fail("RESULT_MISMATCH");
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return fail("SIZE_LIMIT");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
