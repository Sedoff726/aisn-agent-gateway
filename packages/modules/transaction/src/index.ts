import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
import { Gateway, DEVNET, GENESIS } from "#aisn/sdk";

export const MODULE_ID="solana.transaction.fixture.inspect";
export const PROFILE_ID="solana-transaction-fixture/0.1";
const OPERATION="transaction.fixture.inspect";
const RPC_URL="https://transaction-fixture.invalid/rpc";


/** Host-selected immutable offline account response; target separately pinned by host. */
export function createTransactionFixtureAdapter(manifest:unknown,route:ExecutionRoute,fixtureSignature:string,supplied:Uint8Array):ModuleAdapter {
  if(!(supplied instanceof Uint8Array)||supplied.byteLength>LIMITS.payloadBytes)throw new Error("Invalid synthetic fixture bytes.");
  const selectedRoute=Object.freeze({...route}),fixture=new Uint8Array(supplied);
  return {manifest,async execute(input,ctx){
    if(ctx.contract.profile_id!==PROFILE_ID||ctx.contract.module.module_id!==MODULE_ID)
      return {status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE"};
    const allowed=approvedOperation(ctx,OPERATION,selectedRoute);
    if(!allowed||allowed.allowance.category!=="LOCAL"||ctx.contract.budget.hard_max_rpc_dispatch_attempts!==0||
      ctx.contract.budget.hard_max_dispatch_attempts!==1||allowed.allowance.max_attempts_per_call!==1||
      allowed.allowance.max_retries_per_call!==0)return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    if(input.signature!==fixtureSignature)return {status:"EXECUTION_ERROR",code:"INPUT_MISMATCH"};
    const body=fixtureBytes(input),max=ctx.contract.budget.max_payload_bytes;
    if(Math.max(body.length,fixture.length)>max)return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if(await sha256(fixture)!==input.fixture_digest)return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    const requestRef=await ctx.observations.retain(selectedRoute.source_id,"transaction-fixture-request",body);
    const fixtureRef=await ctx.observations.retain(selectedRoute.source_id,"transaction-synthetic-response",fixture,true);
    if(ctx.remainingMs()<=0)return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0,blocked=false;
    const requested=[
      JSON.stringify({jsonrpc:"2.0",id:1,method:"getGenesisHash",params:[]}),
      JSON.stringify({jsonrpc:"2.0",id:2,method:"getTransaction",params:[input.signature,{encoding:"jsonParsed",commitment:"confirmed",maxSupportedTransactionVersion:0}]}),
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
    const result=await gateway.run("inspect",{schema_version:1,network:input.network,target:input.signature,target_type:"signature",detail:"compact"});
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
    if(result.status==="error"||result.error!==null||result.operation!=="inspect"||result.schema_version!==1||
      result.network!==DEVNET||count!==2||result.usage.rpc_calls!==2||result.evidence.commitment!=="confirmed"||
      JSON.stringify(result.evidence.rpc_methods)!==JSON.stringify(["getGenesisHash","getTransaction"])||
      !r||r.type!=="transaction"||r.signature!==input.signature||result.evidence.slots.length!==1||
      result.evidence.slots[0]!==r.slot||!(r.version==="legacy"||r.version===0))return fail("RESULT_MISMATCH");
    // No implicit success from absent metadata. Token deltas are not implemented by the legacy SDK.
    type Dict=Record<string,unknown>;
    const object=(v:unknown):v is Dict=>v!==null&&typeof v==="object"&&!Array.isArray(v);
    const list=(v:unknown):v is Dict[]=>Array.isArray(v)&&v.length<=32&&v.every(object);
    let raw:unknown;
    try{raw=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(fixture));}catch{return fail("RESULT_MISMATCH");}
    if(!object(raw)||!object(raw.result)||!object(raw.result.transaction)||!object(raw.result.transaction.message)||
      !object(raw.result.meta))return fail("RESULT_MISMATCH");
    const tx=raw.result.transaction,msg=tx.message,meta=raw.result.meta;
    if(!object(msg)||!Array.isArray(tx.signatures)||tx.signatures[0]!==input.signature||!Object.hasOwn(meta,"err")||
      !(meta.err===null||typeof meta.err==="string"&&meta.err.length>0||object(meta.err))||
      !Array.isArray(meta.preTokenBalances)||!Array.isArray(meta.postTokenBalances)||
      !Object.hasOwn(meta,"innerInstructions")||!list(msg.accountKeys)||
      msg.accountKeys.some(k=>k.source!=="transaction"&&(r.version!==0||k.source!=="lookupTable")))
      return fail("RESULT_MISMATCH");
    const accounts=r.accounts,balances=r.balance_changes,outer=r.instructions,inner=r.inner_instructions;
    if(!list(accounts)||!list(balances)||!list(outer)||!(inner===null||list(inner))||
      accounts.length!==balances.length||accounts.some((a,i)=>a.address!==balances[i]?.address))return fail("RESULT_MISMATCH");
    const groups:number[]=[],parents:number[]=[],nested:Dict[]=[];
    if(inner!==null)for(const group of inner){
      const index=group.index,items=group.instructions;
      if(typeof index!=="number"||!Number.isSafeInteger(index)||index<0||index>=outer.length||groups.includes(index)||
        !list(items)||nested.length+items.length>32)return fail("RESULT_MISMATCH");
      groups.push(index);for(const item of items){parents.push(index);nested.push(item);}
    }
    const tokenStatus=meta.preTokenBalances.length||meta.postTokenBalances.length?"NOT_IMPLEMENTED":"EMPTY_IN_FIXTURE";
    const expectedWarnings=new Set<string>();
    if([...outer,...nested].some(i=>i.detail_status==="unsupported"))expectedWarnings.add("UNSUPPORTED_INSTRUCTION");
    if(outer.some(i=>i.detail_status==="summary_only"))expectedWarnings.add("INSTRUCTION_DETAILS_SUMMARY_ONLY");
    if(inner===null)expectedWarnings.add("INNER_INSTRUCTIONS_UNAVAILABLE");
    if(tokenStatus==="NOT_IMPLEMENTED")expectedWarnings.add("TOKEN_BALANCE_CHANGES_NOT_IMPLEMENTED");
    if(result.warnings.length!==expectedWarnings.size||result.warnings.some(w=>!expectedWarnings.has(w))||
      (result.status==="partial")!==(expectedWarnings.size>0))return fail("RESULT_MISMATCH");
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,slot:r.slot,transaction_version:r.version,
      execution_status:r.execution_status,transaction_error:r.transaction_error,fee_lamports:r.fee_lamports,
      account_addresses:accounts.map(a=>a.address),account_signers:accounts.map(a=>a.signer),account_writable:accounts.map(a=>a.writable),
      account_sources:accounts.map(a=>a.source),balance_delta_lamports:balances.map(b=>b.delta_lamports),
      instruction_program_ids:outer.map(i=>i.program_id),instruction_details:outer.map(i=>i.detail_status),
      instruction_parsed_types:outer.map(i=>i.parsed_type??null),instruction_discriminators:outer.map(i=>i.discriminator??null),
      inner_status:inner===null?"UNAVAILABLE":"AVAILABLE",inner_group_indices:groups,inner_instruction_parent_indices:parents,
      inner_instruction_program_ids:nested.map(i=>i.program_id),inner_instruction_details:nested.map(i=>i.detail_status),
      inner_instruction_parsed_types:nested.map(i=>i.parsed_type??null),inner_instruction_discriminators:nested.map(i=>i.discriminator??null),
      token_balance_status:tokenStatus,legacy_status:result.status,legacy_warnings:result.warnings,
      signature_verified:false,evidence_mode:"SYNTHETIC_RPC_FIXTURE",simulated_rpc_calls:count,external_rpc_calls:0});
    if(parsed.status!=="VALID")return fail("RESULT_MISMATCH");
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return fail("SIZE_LIMIT");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
