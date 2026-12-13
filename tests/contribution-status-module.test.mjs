import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {createApprovedModuleRegistry,fixtureBytes} from "#aisn/core";
import {parseProfileValue,validateObservationStart,validateWitnessSequence} from "#aisn/ams";
import {createContributionHandler} from "../packages/contribution/handler.mjs";
import {ContributionInbox} from "../packages/contribution/inbox.mjs";
import {nextAction} from "../packages/contribution/status-hints.mjs";
import {createContributionStatusAdapter,MODULE_ID,PROFILE_ID} from "../packages/modules/contribution-status/dist/index.js";
import {createLocalFixtureApproval,fixtureSourceDigest} from "../packages/mdk/local-fixture.mjs";
import {contributionStatusInput,CONTRIBUTION_STATUS_FIXTURE_PATH,CONTRIBUTION_STATUS_FIXTURE_RECEIPT,CONTRIBUTION_STATUS_FIXTURE_KEY} from "../packages/mdk/contribution-status-fixture.mjs";
const read=p=>readFileSync(new URL("../"+p,import.meta.url));
const raw=read(CONTRIBUTION_STATUS_FIXTURE_PATH),pin=fixtureSourceDigest(read("packages/modules/contribution-status/src/index.ts"));
const sha=b=>createHash("sha256").update(b).digest("hex");
const issued=(bytes=raw,fields={},maxPayloadBytes=4096,runId="contribution.status.fixture.run")=>createLocalFixtureApproval({
  moduleId:MODULE_ID,moduleDigest:pin,profileId:PROFILE_ID,input:{...contributionStatusInput(bytes),...fields},maxPayloadBytes,runId});
const registry=(f,bytes=raw,route=f.route,receipt=CONTRIBUTION_STATUS_FIXTURE_RECEIPT,key=CONTRIBUTION_STATUS_FIXTURE_KEY)=>createApprovedModuleRegistry([{approvedManifest:f.host.manifest,
  adapter:createContributionStatusAdapter(f.host.manifest,route,receipt,key,bytes)}]);
const run=(f,bytes=raw)=>registry(f,bytes).core.run(f.request,f.host);
const mutated=fn=>{const data=JSON.parse(raw);fn(data);return fixtureBytes(data);};
const other="aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const HOST="aisn-contribution-gateway.infactosnews.workers.dev",STATUS_URL="https://"+HOST+"/v1/contributions/status";
test("M08.5-01 exact handler parity, local SQLite read-only status, capability privacy and refs",async t=>{
  const f=issued(),r=await run(f);const old=JSON.parse(raw);
  assert.equal(r.status,"UNVERIFIED_RESULT");assert.equal(r.authority,"UNVERIFIED");assert.deepEqual(r.binding,f.host.binding);
  assert.deepEqual(r.value,{...f.request.input,report_schema_version:old.schema_version,review_status:old.status,reported_updated_at:old.updated_at,
    reported_published:old.published,reported_applied:old.applied,reported_next_action:old.next_action,publication_authorized:false,
    publication_verified:false,remote_authenticated:false,hint_authority:"ADVISORY_ONLY",evidence_mode:"SYNTHETIC_HTTP_FIXTURE",
    simulated_http_calls:1,external_http_calls:0});
  assert.deepEqual(r.observations.map(x=>x.event_kind),["RESERVATION","DISPATCH","RESPONSE"]);
  assert.ok(r.observations.every(x=>x.wire_request_id===undefined&&validateObservationStart(x,f.host.start,f.host.binding.start_digest).length===0));
  assert.deepEqual(validateWitnessSequence(r.observations),[]);
  assert.equal(r.refs[0].content_digest,sha(raw));assert.equal(r.refs[0].content_digest,r.value.fixture_digest);
  assert.equal(r.refs[1].content_digest,sha(fixtureBytes(r.value)));assert.deepEqual(r.observations[2].outcome.result_ref,r.refs[1]);
  assert.equal(r.observations[1].request_ref.content_digest,sha(fixtureBytes(f.request.input)));
  for(const name of ["verdict","receipt"])assert.ok(!Object.hasOwn(r,name));
  assert.ok(!JSON.stringify({result:r,request:f.request,host:f.host}).includes(CONTRIBUTION_STATUS_FIXTURE_KEY));
  // Exercise the real historical capability-scoped inbox/handler separately, wholly in memory.
  const box=new ContributionInbox(":memory:",{clock:()=>Date.parse(old.updated_at)});t.after(()=>box.close());
  const submission={schema_version:1,kind:"proposal",title:"Synthetic test",summary:"Local status only",
    consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:null};
  const receipt=box.submit(submission,CONTRIBUTION_STATUS_FIXTURE_KEY);
  const handle=createContributionHandler({enabled:true,host:HOST,inbox:box});
  const get=key=>handle(new Request(STATUS_URL,{method:"GET",headers:{"AISN-Submission-Key":key}}));
  const before=box.export();const reply=await get(CONTRIBUTION_STATUS_FIXTURE_KEY);
  assert.equal(reply.status,200);assert.equal(reply.headers.get("cache-control"),"no-store");
  const report=await reply.json();assert.equal(report.receipt_id,receipt.receipt_id);
  const bytes=fixtureBytes(report),g=issued(bytes,{receipt_id:receipt.receipt_id});
  const exact=await registry(g,bytes,g.route,receipt.receipt_id).core.run(g.request,g.host);
  assert.equal(exact.status,"UNVERIFIED_RESULT");assert.equal(exact.value.reported_next_action,null);
  assert.equal(exact.value.receipt_id,report.receipt_id);assert.equal(exact.value.review_status,report.status);
  for(const key of ["ef".repeat(32),receipt.receipt_id,""]){
    const denied=await get(key);assert.equal(denied.status,404);assert.ok(!(await denied.text()).includes(receipt.receipt_id));
  }
  assert.deepEqual(box.export(),before);
});
test("M08.5-02 receipt/digest/route/start and no caller capability or action",async()=>{
  const f=issued();
  for(const fields of [{receipt_id:"bad"},{submission_key:CONTRIBUTION_STATUS_FIXTURE_KEY},{endpoint:"https://bad.invalid"},
    {action:"publish"},{consent:true}]){
    const input={...f.request.input,...fields};assert.equal(parseProfileValue(PROFILE_ID,"input",input).status,"INVALID");
    const r=await registry(f).core.run({...f.request,input},f.host);assert.equal(r.observations.length,0);assert.notEqual(r.status,"UNVERIFIED_RESULT");
    assert.ok(!JSON.stringify(r).includes(CONTRIBUTION_STATUS_FIXTURE_KEY));
  }
  const bytes=mutated(x=>x.status="reviewing");
  const mismatch=await run(f,bytes);assert.equal(mismatch.code,"FIXTURE_MISMATCH");assert.equal(mismatch.observations.length,0);
  const wrong=await run(issued(raw,{receipt_id:other}));assert.equal(wrong.code,"INPUT_MISMATCH");assert.equal(wrong.observations.length,0);
  const foreign=await registry(f).core.run({...f.request,binding:{...f.request.binding,run_id:"foreign.run"}},f.host);
  assert.equal(foreign.code,"RUN_MISMATCH");assert.equal(foreign.observations.length,0);
  const denied=await registry(f,raw,{...f.route,source_id:"foreign"}).core.run(f.request,f.host);
  assert.equal(denied.code,"FORBIDDEN_OPERATION");assert.equal(denied.observations.length,0);
  assert.throws(()=>registry(f,raw,f.route,CONTRIBUTION_STATUS_FIXTURE_RECEIPT,"bad"),/Invalid synthetic fixture configuration/);
});
test("M08.5-03 malformed, leaking, scope-mismatched or falsely authoritative data rejected before retention",async()=>{
  const variants=[...[
    x=>x.status="published",x=>x.receipt_id=other,x=>x.schema_version=2,x=>x.applied=true,x=>x.published=true,
    x=>x.published=null,x=>delete x.published,x=>x.updated_at="2026-02-31T00:00:00.000Z",
    x=>x.next_action="arbitrary text",x=>x.next_action=null,x=>x.next_action="draft_verified",x=>x.next_action=CONTRIBUTION_STATUS_FIXTURE_KEY,
    x=>x.submission_key=CONTRIBUTION_STATUS_FIXTURE_KEY,x=>x.summary="private text",x=>x.publication_authorized=true,
  ].map(mutated),fixtureBytes(null),fixtureBytes([]),Buffer.from("{"),Buffer.from([0xff]),
    Buffer.from(raw.toString().replace('"status":"received"','"status":"received","status":"received"')),
    Buffer.from(raw.toString().replace('"status":"received"','"status":"recei\\u0076ed"'))];
  for(const bytes of variants){
    const r=await run(issued(bytes),bytes);assert.equal(r.status,"EXECUTION_ERROR");assert.equal(r.code,"RESULT_MISMATCH");
    assert.equal(r.observations.length,0);assert.ok(!Object.hasOwn(r,"value"));assert.ok(!JSON.stringify(r).includes(CONTRIBUTION_STATUS_FIXTURE_KEY));
  }
});
test("M08.5-04 preserve all review/publication outcomes and advisory hints, without writes",async()=>{
  for(const review of ["received","quarantined","reviewing","accepted","rejected"]){
    for(const published of review==="accepted"?[true,false,null]:[false]){
      const hint=nextAction({review,eligible:true,publicationEnabled:true,published,consent:"granted",planState:"confirmed"});
      const bytes=mutated(x=>{x.status=review;x.published=published;x.next_action=hint;});
      const r=await run(issued(bytes),bytes);assert.equal(r.status,"UNVERIFIED_RESULT");
      assert.equal(r.value.review_status,review);assert.equal(r.value.reported_published,published);
      assert.equal(r.value.reported_next_action,hint);assert.equal(r.value.publication_authorized,false);
      assert.equal(r.value.publication_verified,false);assert.equal(r.value.remote_authenticated,false);
      for(const fields of [{publication_authorized:true},{publication_verified:true},{remote_authenticated:true},{reported_applied:true}])
        assert.equal(parseProfileValue(PROFILE_ID,"output",{...r.value,...fields}).status,"INVALID");
    }
  }
  const small=issued(raw,{},128);const limited=await run(small);
  assert.equal(limited.code,"SIZE_LIMIT");assert.equal(limited.observations.length,0);
  const oversized=Buffer.concat([raw,Buffer.alloc(16384,32)]);
  const denied=await run(issued(oversized,{},32768),oversized);assert.equal(denied.code,"SIZE_LIMIT");assert.equal(denied.observations.length,0);
  const a=issued(raw,{},4096,"contribution.a.run"),b=issued(raw,{},4096,"contribution.b.run");
  const supplied=new Uint8Array(raw),core=registry(a,supplied).core;supplied.fill(0);
  const prior=globalThis.fetch;let external=0;
  try{
    globalThis.fetch=()=>{external++;throw Error("NETWORK_FORBIDDEN");};
    const results=await Promise.all([core.run(a.request,a.host),core.run(b.request,b.host)]);
    assert.ok(results.every(x=>x.status==="UNVERIFIED_RESULT"&&x.value.external_http_calls===0));
    assert.notEqual(results[0].refs[0].opaque_id,results[1].refs[0].opaque_id);assert.equal(external,0);
  }finally{globalThis.fetch=prior;}
});
