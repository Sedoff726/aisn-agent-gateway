import { LIMITS, parseProfileValue } from "#aisn/ams";
import { approvedOperation, fixtureBytes, sha256, type ExecutionRoute, type ModuleAdapter } from "#aisn/core";
import { Gateway, DEVNET, GENESIS, encode58 } from "#aisn/sdk";
export const MODULE_ID = "solana.self-test.fixture.verify";
export const PROFILE_ID = "self-test-fixture-verify/0.1";
const OPERATION = "self-test.fixture.verify";
const URL = "https://self-test-fixture.invalid/rpc";
const PROGRAM = encode58(new Uint8Array(32).fill(8));

/** Offline replay of host-selected synthetic bytes only. No live RPC, wallet, signing or submission. */
export function createSelfTestFixtureAdapter(manifest: unknown, route: ExecutionRoute, supplied: Uint8Array): ModuleAdapter {
  if (!(supplied instanceof Uint8Array) || supplied.byteLength > LIMITS.payloadBytes) throw new Error("Invalid synthetic fixture bytes.");
  const selectedRoute = Object.freeze({ ...route });
  const fixture = new Uint8Array(supplied);
  return { manifest, async execute(input, ctx) {
    if (ctx.contract.profile_id !== PROFILE_ID || ctx.contract.module.module_id !== MODULE_ID)
      return { status:"UNSUPPORTED",code:"UNSUPPORTED_PROFILE" };
    const allowed = approvedOperation(ctx, OPERATION, selectedRoute);
    if (!allowed || allowed.allowance.category !== "LOCAL" ||
        ctx.contract.budget.hard_max_rpc_dispatch_attempts !== 0 || ctx.contract.budget.hard_max_dispatch_attempts !== 1 ||
        allowed.allowance.max_attempts_per_call !== 1 || allowed.allowance.max_retries_per_call !== 0)
      return {status:"EXECUTION_ERROR",code:"FORBIDDEN_OPERATION"};
    const max = ctx.contract.budget.max_payload_bytes;
    const body = fixtureBytes(input);
    if (Math.max(body.length, fixture.length)>max) return {status:"EXECUTION_ERROR",code:"SIZE_LIMIT"};
    if (await sha256(fixture)!==input.fixture_digest) return {status:"EXECUTION_ERROR",code:"FIXTURE_MISMATCH"};
    const requestRef = await ctx.observations.retain(selectedRoute.source_id,"self-test-fixture-request",body);
    const fixtureRef = await ctx.observations.retain(selectedRoute.source_id,"self-test-synthetic-response",fixture,true);
    if (ctx.remainingMs()<=0) return {status:"EXECUTION_ERROR",code:"DEADLINE_EXCEEDED"};
    const attempt=ctx.observations.attempt(OPERATION,selectedRoute,allowed.effectId);
    attempt.reserve();attempt.dispatch(requestRef);
    let count=0, blocked=false;
    const requested = [
      JSON.stringify({jsonrpc:"2.0",id:1,method:"getGenesisHash",params:[]}),
      JSON.stringify({jsonrpc:"2.0",id:2,method:"getTransaction",params:[input.signature,{encoding:"jsonParsed",commitment:"finalized",maxSupportedTransactionVersion:0}]}),
    ];
    const gateway=new Gateway({programId:PROGRAM,rpcUrl:URL,maxCalls:2,retries:0,
      timeoutMs:Math.max(1,Math.min(15000,Math.floor(ctx.remainingMs()))),
      fetcher:async(url,init)=>{
        const headers=new Headers(init?.headers); let n=0;headers.forEach(()=>n++);
        if(blocked || count>=2 || url!==URL || init?.method!=="POST" || init.redirect!=="error" ||
          n!==1 || headers.get("content-type")!=="application/json" || init.body!==requested[count] ||
          !init.signal || init.signal.aborted || ctx.remainingMs()<=0) {
          blocked=true;throw new Error("FIXTURE_ONLY");
        }
        count++;
        return count===1 ? Response.json({jsonrpc:"2.0",id:1,result:GENESIS}) :
          new Response(new Uint8Array(fixture),{status:200,headers:{"content-type":"application/json"}});
      }});
    const result=await gateway.run("verify_self_test",{schema_version:1,network:input.network,signature:input.signature,
      expected_signer:input.expected_signer,expected_challenge:input.expected_challenge});
    const fail=async(code:"FORBIDDEN_OPERATION"|"DEADLINE_EXCEEDED"|"RESULT_MISMATCH"|"SIZE_LIMIT"|"NOT_FOUND")=>{
      const error_ref=await ctx.observations.retain(selectedRoute.source_id,"fixture-local-error",fixtureBytes({code}));
      attempt.respond(requestRef,{type:"LOCAL_FAILURE",reason:code==="SIZE_LIMIT"?"SIZE_LIMIT":code==="NOT_FOUND"?"NOT_FOUND":
        code==="DEADLINE_EXCEEDED"?"OPERATION_TIMEOUT":"OPERATION_FAILED",error_ref});
      return {status:"EXECUTION_ERROR" as const,code,...(result.error?{legacy:{code:result.error.code,retryable:result.error.retryable}}:{})};
    };
    if(blocked)return fail("FORBIDDEN_OPERATION");
    if(ctx.remainingMs()<=0)return fail("DEADLINE_EXCEEDED");
    const r=result.result;
    if(result.error?.code==="NOT_FOUND")return fail("NOT_FOUND");
    if(result.status!=="ok"||result.error!==null||result.operation!=="verify_self_test"||result.schema_version!==1||
      result.network!==DEVNET||count!==2||result.usage.rpc_calls!==2||result.evidence.commitment!=="finalized"||
      JSON.stringify(result.evidence.rpc_methods)!==JSON.stringify(["getGenesisHash","getTransaction"])||
      !r||r.type!=="verified_self_test"||r.signature!==input.signature||r.signer!==input.expected_signer||
      r.challenge!==input.expected_challenge||r.program_id!==PROGRAM||r.finalized!==true||r.agent_identity_verified!==false||
      result.evidence.slots.length!==1||result.evidence.slots[0]!==r.slot) return fail("RESULT_MISMATCH");
    const parsed=parseProfileValue(PROFILE_ID,"output",{...input,program_id:r.program_id,slot:r.slot,fee_lamports:r.fee_lamports,
      fixture_match:true,evidence_mode:"SYNTHETIC_RPC_FIXTURE",fixture_commitment:"finalized",
      agent_identity_verified:false,simulated_rpc_calls:count,external_rpc_calls:0});
    if(parsed.status!=="VALID")return fail("RESULT_MISMATCH");
    const bytes=fixtureBytes(parsed.value);
    if(bytes.length>max)return fail("SIZE_LIMIT");
    const result_ref=await ctx.observations.retain(selectedRoute.source_id,ctx.contract.output_schema.schema_id,bytes);
    attempt.respond(requestRef,{type:"LOCAL_SUCCESS",result_ref});
    return {status:"RESULT",value:parsed.value,refs:[fixtureRef,result_ref]};
  }};
}
