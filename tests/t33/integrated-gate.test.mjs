import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync} from "node:crypto";
import {mkdtempSync,mkdirSync,chmodSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {issueIntegratedFixture} from "../../scripts/t33/integrated-fixture-plan.mjs";
import {prepareAdmittedFixture} from "../../packages/broker/collector/admitted-fixture.mjs";
import {createFixtureRoleIngress} from "../../packages/broker/collector/fixture-ingress.mjs";
import {openFixtureHttp,postFixture,dispatchFixture} from "../../packages/broker/platform/fixture-http.mjs";
import {fixtureRequest} from "../../packages/broker/wire.mjs";
import {initializeFixtureHolder,openFixtureHolder} from "../../packages/broker/collector/fixture-holdout.mjs";
import {signFixtureArtifact,publishFixtureLatest,resolveFixtureCheckpoint} from "../../packages/broker/collector/fixture-checkpoint.mjs";

test("integrated issuer: real admission binds separate runs and refuses tampered or expired START",async()=>{
 const x=issueIntegratedFixture("normal"),y=issueIntegratedFixture("conflict");
 const a=await prepareAdmittedFixture(x),b=await prepareAdmittedFixture(y);
 assert.equal(a.registration.identity.run_id,"normal");assert.equal(b.registration.identity.run_id,"conflict");
 assert.notEqual(a.registration.identity.start_digest,b.registration.identity.start_digest);
 assert.equal(a.context.binding.start_digest,x.approved.binding.start_digest);
 x.approved.binding.start_digest="0".repeat(64);
 assert.equal((await prepareAdmittedFixture(x)).code,"START_MISMATCH");
 assert.equal((await prepareAdmittedFixture(issueIntegratedFixture("normal",Date.now()-20000))).code,"DEADLINE_EXCEEDED");
 assert.throws(()=>issueIntegratedFixture("external"),/INVALID_SCENARIO/);
});
for(const scenario of ["normal","conflict"])test("integrated admission + role ingress + actual HTTP + durable signed checkpoint: "+scenario,async t=>{
 const root=mkdtempSync(join(tmpdir(),"aisn-b5t-"));chmodSync(root,0o700);
 const dirs=Object.fromEntries(["journal","holder","proof","broker","endpoint"].map(n=>{const p=join(root,n);mkdirSync(p,{mode:["broker","endpoint"].includes(n)?0o710:0o700});return [n,p];}));
 const a=await prepareAdmittedFixture(issueIntegratedFixture(scenario));assert.equal(a.code,undefined);
 const {privateKey,publicKey}=generateKeyPairSync("ed25519");
 const holder={directory:dirs.holder,identity:a.registration.identity,approval:a.registration.approval,public_key:publicKey.export({type:"spki",format:"der"}).toString("base64")};
 initializeFixtureHolder(holder);const h=openFixtureHolder(holder),heads=[];
 const w=a.open({directory:dirs.journal,initialize:true,publishAnchor:(head,kind)=>{assert.equal(h.ack(head,kind),true);heads.push(head);return true;}});
 let server;
 t.after(async()=>{await server?.close();w.close();rmSync(root,{recursive:true,force:true});});
 const bh="2".repeat(32),eh="3".repeat(32),ingress=createFixtureRoleIngress({broker:w.broker,endpoint:w.endpoint,brokerHandle:bh,endpointHandle:eh});
 const raw=(role,handle)=>(op,fields)=>role.submit({action:"submit",handle,op,...fields});
 const report=fn=>async(op,fields)=>{const r=await fn(op,fields);if(r.type==="PERMIT")return r.ticket;if(r.type!=="ACK")throw Error(r.code);};
 const br=raw(ingress.broker,bh),er=raw(ingress.endpoint,eh),sendReport=report(br);
 const bogus={wireId:1,permit:"0".repeat(64),startDigest:a.registration.identity.start_digest};
 assert.equal((await er("response",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
 assert.equal((await br("produced",{ticket:bogus,status:200,body:""})).code,"FORBIDDEN_OPERATION");
 server=await openFixtureHttp({report:report(er),reply:a.reply});
 const body=n=>Buffer.from(fixtureRequest(n,a.registration.approval.steps[n-1].method,a.registration.approval.address));
 const send=(ticket,body)=>postFixture({port:server.port,ticket,body,signal:AbortSignal.timeout(3000)});
 assert.equal((await send(bogus,body(1))).status,403);
 if(scenario==="normal"){
  for(const n of [1,2]){
   if(n===2)await assert.rejects(sendReport("reserve",{body:Buffer.from(fixtureRequest(2,"getAccountInfo","1".repeat(32))).toString("base64")}),/APPROVAL_MISMATCH/);
   assert.deepEqual(await dispatchFixture({report:sendReport,body:body(n),send}),a.reply(n));
  }
 }else{
  await dispatchFixture({report:sendReport,body:body(1),send:async(t,b)=>{const actual=await send(t,b);assert.deepEqual(actual,a.reply(1));return {...actual,bytes:Buffer.from("false broker report")};}});
  await assert.rejects(sendReport("reserve",{body:body(2).toString("base64")}),/UNRESOLVED_ATTEMPT/);
 }
 await server.close();server=null;
 w.control.revoke();const summary=w.control.summary();w.close();
 assert.equal(heads.length,scenario==="normal"?13:8);assert.equal(summary.endpointDenied,1);
 assert.deepEqual(summary.attempts.map(x=>x.comparison),scenario==="normal"?["MATCH","MATCH"]:["CONFLICT"]);
 const journal={directory:dirs.journal,...a.registration};
 const signed=signFixtureArtifact({journal,holder,directory:dirs.proof,privateKey});
 assert.equal(signed.checkpoint_state,"UNKNOWN");
 assert.equal(publishFixtureLatest({journal,holder,directory:dirs.proof,id:signed.id}).checkpoint_state,"CURRENT");
 const resolved=resolveFixtureCheckpoint({journal,holder,directory:dirs.proof,expectedId:signed.id});
 assert.equal(resolved.checkpoint_state,"CURRENT");assert.equal(resolved.authority,"UNVERIFIED");assert.deepEqual(resolved.summary,summary);
});
