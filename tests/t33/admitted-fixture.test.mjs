import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,chmodSync,rmSync,readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {solanaFixture,neutralFixture} from "../ams/fixtures.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {digest,fixtureRequest,pinnedReplyBytes} from "../../packages/broker/wire.mjs";

const hash=x=>digest(Buffer.from(JSON.stringify(x)));
const genesis="EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG";
const pins=()=>[{kind:"GENESIS",value:genesis},{kind:"ACCOUNT",slot:100,
 account:{owner:"1".repeat(32),executable:false,lamports:123,space:0,data:{parsed:{type:"account",info:{}},program:"system",space:0}}}];
function issue(revise=()=>{},fixture=solanaFixture){
 const p=fixture(),{contract_digest,...body}=structuredClone(p.contract),now=Date.now();
 body.issued_at=new Date(now-1000).toISOString();body.deadline=new Date(now+14000).toISOString();
 revise(body);
 const contract={...body,contract_digest:hash(body)};
 const binding=Object.fromEntries(Object.keys(p.start.binding).map(k=>[k,contract[k]]));
 const start={...p.start,binding,registered_at:new Date(now-250).toISOString(),deadline:contract.deadline,
 contract_ref:{...p.start.contract_ref,content_digest:contract.contract_digest}};
 const approved={manifest:p.manifest,contract,start,binding:{...binding,start_digest:hash(start)},sourcePolicy:contract.source_policy};
 const route=kind=>{const x=body.safety.operations.find(o=>o.operation_kind===kind);return x?{source_id:x.source_id,boundary_id:x.boundary_id,destination_id:x.destination_id}:{};};
 const plan={routes:{genesis:route("rpc.genesis.read"),account:route("rpc.account.read"),result:route("result.resolve")},
 steps:pins().map((pin,i)=>({method:i?"getAccountInfo":"getGenesisHash",expected:{status:200,pin,digest:digest(pinnedReplyBytes(i+1,pin))}}))};
 return {approved,pinnedManifest:structuredClone(p.manifest),plan};
}
const expectCode=async(c,code)=>assert.equal((await prepareAdmittedFixture(c)).code,code);
test("real AMS/Core START, exact approved routes and actual HTTP/SQLite round trip",async t=>{
 const x=issue(),a=await prepareAdmittedFixture(x);assert.equal(a.code,undefined);
 assert.equal(a.registration.identity.start_digest,x.approved.binding.start_digest);
 assert.equal(a.registration.approval.address,x.approved.contract.input.value.address);
 assert.equal(a.context.contractDigest,x.approved.contract.contract_digest);
 assert.deepEqual(a.context.effects,{genesis:"network_checked",account:"account_read",result:"canonical_result_available"});
 assert.equal(a.registration.approval.maxCalls,2);assert.equal(a.registration.approval.byteLimit,4096);
 assert.ok(a.registration.approval.deadline<=Date.parse(x.approved.start.deadline));
 const directory=mkdtempSync(join(tmpdir(),"aisn-start-"));chmodSync(directory,0o700);
 let latest;const w=a.open({directory,initialize:true,publishAnchor:h=>{latest=h;return true;}});
 t.after(()=>{w.close();rmSync(directory,{recursive:true,force:true});});
 const bh="2".repeat(32),eh="3".repeat(32),ingress=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 function report(role,handle){return async(op,fields)=>{const r=await role.submit({action:"submit",handle,op,...fields});if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};}
 const server=await openFixtureHttp({report:report(ingress.endpoint,eh),reply:a.reply});t.after(()=>server.close());
 const b=report(ingress.broker,bh);
 // Wrong account input refused by the existing ledger before any second RPC.
 for(let i=1;i<=2;i++){
  const method=a.registration.approval.steps[i-1].method;
  if(i===2)await assert.rejects(b("reserve",{body:Buffer.from(fixtureRequest(i,method,"1".repeat(32))).toString("base64")}),/APPROVAL_MISMATCH/);
  const bytes=Buffer.from(fixtureRequest(i,method,a.registration.approval.address));
  const result=await dispatchFixture({report:b,body:bytes,send:(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(3000)})});
  assert.deepEqual(result,a.reply(i));
 }
 w.control.revoke();w.close();
 const v=a.read({directory,expected:latest});assert.equal(v.authority,"UNVERIFIED");assert.equal(v.integrity,"PIN_MATCH");
 assert.deepEqual(v.summary.attempts.map(y=>y.comparison),["MATCH","MATCH"]);
 assert.equal(v.summary.startDigest,x.approved.binding.start_digest);
 assert.throws(()=>a.open({directory,publishAnchor:()=>true}),{code:"DUPLICATE_ID"});
});
test("actual Core rejects a substituted START digest",async()=>{const x=issue();x.approved.binding.start_digest="0".repeat(64);await expectCode(x,"START_MISMATCH");});
test("actual Core rejects changed contract bytes without updated digest",async()=>{const x=issue();x.approved.contract.budget.soft_dispatch_threshold=2;await expectCode(x,"CONTRACT_MISMATCH");});
test("actual Core rejects mismatched trusted manifest",async()=>{const x=issue();x.pinnedManifest.description="different pinned manifest";await expectCode(x,"APPROVAL_MISMATCH");});
test("actual Core rejects mismatched source policy",async()=>{const x=issue();x.approved.sourcePolicy={...x.approved.sourcePolicy,digest:"0".repeat(64)};await expectCode(x,"APPROVAL_MISMATCH");});
test("valid neutral Core START cannot select Inspector path",async()=>{await expectCode(issue(()=>{},neutralFixture),"UNSUPPORTED_PROFILE");});
test("each approved operation route is enforced including local resolve",async()=>{for(const r of ["genesis","account","result"]){const x=issue();x.plan.routes[r].destination_id="foreign";await expectCode(x,"FORBIDDEN_OPERATION");}});
test("effect pins must agree with exact expected bytes and verified network",async()=>{
 const x=issue();x.plan.steps[1].expected.digest="0".repeat(64);await expectCode(x,"FIXTURE_MISMATCH");
 const y=issue();y.plan.steps[0].expected.pin.value="fake-genesis";y.plan.steps[0].expected.digest=digest(pinnedReplyBytes(1,y.plan.steps[0].expected.pin));await expectCode(y,"FIXTURE_MISMATCH");
});
test("closed plan shape: reject caller port, retry, reversed steps, raw endpoint",async()=>{
 for(const revise of [p=>p.port=3000,p=>p.steps.push(p.steps[1]),p=>p.steps.reverse(),p=>p.routes.account.url="http://127.0.0.1"]){
  const x=issue();revise(x.plan);await expectCode(x,"APPROVAL_MISMATCH");
 }
});
test("payload cap and fixed two-RPC budget fail closed",async()=>{
 const x=issue(b=>{b.budget.max_payload_bytes=16;});await expectCode(x,"SIZE_LIMIT");
 const y=issue(b=>{b.budget.hard_max_rpc_dispatch_attempts=1;b.budget.soft_dispatch_threshold=1;});
 const z=await prepareAdmittedFixture(y);assert.ok(z.code); // Core relational rejection or bridge budget rejection
});
test("expired START rejected; supplied external clock is not trusted",async()=>{
 const x=issue();const {contract_digest,...body}=x.approved.contract;
 const past=Date.now()-20000;body.issued_at=new Date(past-14000).toISOString();body.deadline=new Date(past+1000).toISOString();
 x.approved.contract={...body,contract_digest:hash(body)};
 const s=x.approved.start;s.binding.contract_digest=x.approved.contract.contract_digest;s.registered_at=new Date(past).toISOString();s.deadline=body.deadline;s.contract_ref.content_digest=x.approved.contract.contract_digest;
 x.approved.binding={...s.binding,start_digest:hash(s)};x.approved.now=()=>past;
 await expectCode(x,"DEADLINE_EXCEEDED");
});
test("mutable aliases during asynchronous Core admission cannot change registered plan",async()=>{
 const x=issue(),promise=prepareAdmittedFixture(x),original=x.approved.binding.start_digest;
 x.approved.binding.start_digest="0".repeat(64);x.plan.steps[0].expected.pin.value="changed";
 const a=await promise;assert.equal(a.code,undefined);assert.equal(a.registration.identity.start_digest,original);
 assert.ok(Object.isFrozen(a.registration.approval.steps[0]));const bytes=a.reply(1).bytes;bytes.fill(0);assert.notDeepEqual(a.reply(1).bytes,bytes);
});
test("invalid admission cannot open or create database",async t=>{
 const x=issue();x.approved.binding.start_digest="0".repeat(64);
 const dir=mkdtempSync(join(tmpdir(),"aisn-denied-"));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const a=await prepareAdmittedFixture(x);assert.deepEqual(a,{code:"START_MISMATCH"});assert.equal(a.open,undefined);assert.deepEqual(readdirSync(dir),[]);
});
