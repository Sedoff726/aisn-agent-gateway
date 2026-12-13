// Trusted host-only adapter: actual Core admission -> narrow P1 fixture approval.
// No planner-supplied policy, public API, live RPC, signer or P0 changes.
import {admitRun,approvedOperation} from "#aisn/core";
import {portableSchemas} from "#aisn/ams";
import {checkObjectBudget} from "#aisn/ams-object-boundary";
import {digest,fixtureRequest,pinnedReplyBytes} from "../wire.mjs";
import {identityFor} from "../journal/primitives.mjs";
import {createDurableFixtureCollector,provisionFixtureJournal,readFixtureJournal} from "./fixture-storage.mjs";

const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
 Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/;
const HASH=/^[0-9a-f]{64}$(?![\s\S])/;
const methods=["getGenesisHash","getAccountInfo"];
const routeKeys=["source_id","boundary_id","destination_id"];
const approvedKeys=["manifest","contract","start","binding","sourcePolicy"];
function freeze(x){if(x&&typeof x==="object"){for(const v of Object.values(x))freeze(v);Object.freeze(x);}return x;}
const reject=code=>Object.freeze({code});
function snapshot(x){if(checkObjectBudget(x))throw Error("APPROVAL_MISMATCH");return structuredClone(x);}
function codeError(code){return Object.assign(Error(code),{code});}

// approved/pinnedManifest/plan must all come from the trusted owner, not the agent.
// plan contains exact owner-selected fixture responses and approved route descriptors.
// Deliberately only one success attempt per required RPC; result.resolve is checked,
// never claimed executed. P1 ledger retains its internal source IDs, not AMS witnesses.
export async function prepareAdmittedFixture({approved,pinnedManifest,plan}){
 let a,manifest,p;
 // Do not retain mutable aliases during asynchronous Core digest checks.
 try{
  a=Object.fromEntries(approvedKeys.map(k=>{
   const d=Object.getOwnPropertyDescriptor(approved,k);
   if(!d||!Object.hasOwn(d,"value"))throw Error("APPROVAL_MISMATCH");
   return [k,snapshot(d.value)];
  }));
  manifest=snapshot(pinnedManifest);p=snapshot(plan);
 }catch{return reject("APPROVAL_MISMATCH");}
 const initial=Date.now(),mono=performance.now();
 let last=initial;
 const now=()=>{last=Math.max(last,Date.now(),initial+Math.ceil(performance.now()-mono));return last;};
 let admitted;
 try{admitted=await admitRun({...a,now},manifest);}catch{return reject("APPROVAL_MISMATCH");}
 if("code" in admitted)return reject(admitted.code);
 const {contract,binding,start}=admitted;
 const target=portableSchemas["solana-inspector-input"].safeParse(contract.input.value);
 if(contract.module.module_id!=="solana.account.inspect"||contract.profile_id!=="pilot-devnet-system-account/0.1"||!target.success)
  return reject("UNSUPPORTED_PROFILE");
 if(!exact(p,["routes","steps"])||!exact(p.routes,["genesis","account","result"])||
   !Object.values(p.routes).every(r=>exact(r,routeKeys)&&Object.values(r).every(v=>typeof v==="string"&&ID.test(v)))||
   !Array.isArray(p.steps)||p.steps.length!==2)return reject("APPROVAL_MISMATCH");
 const g=approvedOperation(admitted,"rpc.genesis.read",p.routes.genesis);
 const r=approvedOperation(admitted,"rpc.account.read",p.routes.account);
 const l=approvedOperation(admitted,"result.resolve",p.routes.result);
 if(g?.allowance.category!=="RPC"||r?.allowance.category!=="RPC"||l?.allowance.category!=="LOCAL"||
   new Set([g.effectId,r.effectId,l.effectId]).size!==3)return reject("FORBIDDEN_OPERATION");
 if(contract.budget.hard_max_rpc_dispatch_attempts<2||contract.budget.hard_max_dispatch_attempts<3||
    [g,r,l].some(x=>x.allowance.max_attempts_per_call<1))return reject("HARD_BUDGET_EXCEEDED");
 const byteLimit=Math.min(contract.budget.max_payload_bytes,4096);
 const responses=[],steps=[];
 for(let i=0;i<2;i++){
  const step=p.steps[i],e=step?.expected,pin=e?.pin;
  if(!exact(step,["method","expected"])||step.method!==methods[i]||!exact(e,["status","digest","pin"])||
     e.status!==200||typeof e.digest!=="string"||!HASH.test(e.digest))return reject("APPROVAL_MISMATCH");
  if(i===0){
   if(!exact(pin,["kind","value"])||pin.kind!=="GENESIS"||
      !portableSchemas["solana-genesis-result"].safeParse({genesis:pin.value}).success)return reject("FIXTURE_MISMATCH");
  }else{
   if(!exact(pin,["kind","slot","account"])||pin.kind!=="ACCOUNT"||!pin.account||
      typeof pin.account!=="object"||Array.isArray(pin.account)||pin.account.space!==0||
      !portableSchemas["solana-inspector-result"].safeParse({...target.data,context_slot:pin.slot,
       lamports:typeof pin.account.lamports==="number"?String(pin.account.lamports):pin.account.lamports,
       owner:pin.account.owner,executable:pin.account.executable,account_type:"system_account"}).success)
      return reject("FIXTURE_MISMATCH");
  }
  const bytes=pinnedReplyBytes(i+1,pin),body=Buffer.from(fixtureRequest(i+1,methods[i],target.data.address));
  if(digest(bytes)!==e.digest)return reject("FIXTURE_MISMATCH");
  if(Math.max(bytes.length,body.length)>byteLimit)return reject("SIZE_LIMIT");
  steps.push({method:methods[i],status:200,responseDigest:e.digest,retryOn:[]});responses.push(bytes);
 }
 const current=now(),remaining=admitted.remainingMs();
 const deadline=Math.min(Date.parse(start.deadline),initial+contract.budget.max_elapsed_ms,current+remaining);
 if(!Number.isSafeInteger(deadline)||deadline<=now())return reject("DEADLINE_EXCEEDED");
 const registry={backend_id:contract.registry.backend_id,namespace:contract.registry.namespace};
 const identity=identityFor(registry,binding);
 if(Object.entries(identity).some(([k,v])=>typeof v!=="string"||!(k==="start_digest"?HASH:ID).test(v)))return reject("APPROVAL_MISMATCH");
 const approval={startDigest:binding.start_digest,runId:binding.run_id,address:target.data.address,deadline,byteLimit,maxCalls:2,
  sources:{collector:"collector",broker:"broker",endpoint:"endpoint"},steps};
 const registration=freeze({registry,identity,approval});
 const context=freeze({binding:structuredClone(binding),routes:p.routes,effects:{genesis:g.effectId,account:r.effectId,result:l.effectId},
   contractDigest:binding.contract_digest,sourcePolicy:structuredClone(contract.source_policy),authority:"UNVERIFIED"});
 let opened=false;
 return Object.freeze({registration,context,
  reply(wireId){if(now()>=deadline)throw codeError("DEADLINE_EXCEEDED");if(!Number.isInteger(wireId)||wireId<1||wireId>2)throw codeError("FORBIDDEN_OPERATION");
   return {status:200,bytes:Buffer.from(responses[wireId-1])};},
  open({directory,publishAnchor,initialize=false}){
   if(opened)throw codeError("DUPLICATE_ID");opened=true;
   if(now()>=deadline)throw codeError("DEADLINE_EXCEEDED");
   if(typeof publishAnchor!=="function"||typeof initialize!=="boolean")throw codeError("JOURNAL_CONFIG");
   if(initialize)provisionFixtureJournal({directory,registry});
   return createDurableFixtureCollector({directory,...registration,now,publishAnchor});
  },
  read({directory,expected}){return readFixtureJournal({directory,...registration,expected});}
 });
}
