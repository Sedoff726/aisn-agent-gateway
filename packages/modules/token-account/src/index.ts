import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
import { Gateway, DEVNET, GENESIS } from "#aisn/sdk";

export const MODULE_ID="solana.token.account.fixture.inspect";
export const PROFILE_ID="spl-token-account-fixture/0.1";
const OPERATION="token.account.fixture.inspect";
const RPC_URL="https://token-account-fixture.invalid/rpc";
const TOKEN="TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";

/** Host-selected immutable offline account response; target separately pinned by host. */
export function createTokenAccountFixtureAdapter(manifest:unknown,route:ExecutionRoute,fixtureAddress:string,supplied:Uint8Array):ModuleAdapter {
  if(!(supplied instanceof Uint8Array)||supplied.byteLength>LIMITS.payloadBytes)throw new Error("Invalid synthetic fixture bytes.");
  const selectedRoute=Object.freeze({...route}),fixture=new Uint8Array(supplied);
  return {manifest,async execute(input,ctx){
    if(ctx.contract.profile_id!==PROFILE_ID||ctx.contract.module.module_id!==MODULE_ID)
      return {status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE"};
    const allowed=approvedOperation(ctx,OPERATION,selectedRoute);
    if(!allowed||allowed.allowance.category!=="LOCAL"||ctx.contract.budget.hard_max_rpc_dispatch_attempts!==0||
      ctx.contract.budget.hard_max_dispatch_attempts!==1||allowed.allowance.max_attempts_per_call!==1||
      allowed.allowance.max_retries_per_call!==0)return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    if(input.address!==fixtureAddress)return {status:"EXECUTION_ERROR",code:"INPUT_MISMATCH"};
    const body=fixtureBytes(input),max=ctx.contract.budget.max_payload_bytes;
    if(Math.max(body.length,fixture.length)>max)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(await sha256(fixture)!==input.fixture_digest)return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    const requestRef=await ctx.observations.retain(selectedRoute.source_id,"token-account-fixture-request",body);
    const fixtureRef=await ctx.observations.retain(selectedRoute.source_id,"token-account-synthetic-response",fixture,true);
    if(ctx.remainingMs()<=0)return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0,blocked=false;
    const requested=[
      JSON.stringify({jsonrpc:"2.0",id:1,method:"getGenesisHash",params:[]}),
      JSON.stringify({jsonrpc:"2.0",id:2,method:"getAccountInfo",params:[input.address,{encoding:"jsonParsed",commitment:"confirmed"}]}),
    ];
    const gateway=new Gateway({rpcUrl:RPC_URL,maxCalls:2,retries:0,
      timeoutMs:Math.max(1,Math.min(15000,Math.floor(ctx.remainingMs()))),
      fetcher:async(url,init)=>{
        const headers=new Headers(init?.headers);let n=0;headers.forEach(()=>n++);
        if(blocked||count>=2||url!==RPC_URL||init?.method!=="POST"||init.redirect!=="error"||
          n!==1||headers.get("content-type")!=="application/json"||init.body!==requested[count]||
          !init.signal||init.signal.aborted||ctx.remainingMs()<=0){blocked=true;throw new Error("FIXTURE_ONLY");}
        count++;
        return count===1?Response.json({jsonrpc:"2.0",id:1,result:GENESIS}):
          new Response(new Uint8Array(fixture),{status:200,headers:{"content-type":"application/json"}});
      }});
    const result=await gateway.run("inspect",{schema_version:1,network:input.network,target:input.address,target_type:"address",detail:"compact"});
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
    if(r&&(r.type!=="token_account"||r.owner!==TOKEN||r.executable!==false||r.token_program!=="spl-token"))return fail("UNSUPPORTED_PROFILE");
    if(result.status!=="ok"||result.error!==null||result.operation!=="inspect"||result.schema_version!==1||
      result.network!==DEVNET||count!==2||result.usage.rpc_calls!==2||result.evidence.commitment!=="confirmed"||
      JSON.stringify(result.evidence.rpc_methods)!==JSON.stringify(["getGenesisHash","getAccountInfo"])||
      !r||r.address!==input.address||result.evidence.slots.length!==1)return fail("RESULT_MISMATCH");
    // Confirm the exact parsed account layout; no unsupported token type or extension can be promoted.
    let raw: {result?:{context?:{slot?:unknown};value?:{owner?:unknown;executable?:unknown;space?:unknown;
      data?:{program?:unknown;space?:unknown;parsed?:{type?:unknown;info?:{state?:unknown}}}}}};
    try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(fixture));}catch{return fail("RESULT_MISMATCH");}
    const account=raw?.result?.value;
    if(raw?.result?.context?.slot!==result.evidence.slots[0]||account?.owner!==TOKEN||account?.executable!==false||
      account?.data?.program!=="spl-token"||account?.data?.parsed?.type!=="account"||account?.data?.space!==165||
      (account.space!==undefined&&account.space!==165)||r.data_length!==165||account.data.parsed.info?.state!==r.state)return fail("RESULT_MISMATCH");
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,context_slot:result.evidence.slots[0],
      owner:r.owner,account_type:r.type,token_program:r.token_program,data_length:r.data_length,executable:r.executable,
      lamports:r.lamports,mint:r.mint,token_owner:r.token_owner,amount:r.amount,decimals:r.decimals,
      state:r.state,delegate:r.delegate,close_authority:r.close_authority,evidence_mode:"SYNTHETIC_RPC_FIXTURE",
      simulated_rpc_calls:count,external_rpc_calls:0});
    if(parsed.status!=="VALID")return fail("RESULT_MISMATCH");
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return fail("SIZE_LIMIT");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
