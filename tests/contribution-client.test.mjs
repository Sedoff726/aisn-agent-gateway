import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,statSync,readFileSync,chmodSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {prepareSubmission,requestPrepared,curlTransport,main,INTAKE_URL} from '../packages/contribution/client.mjs';
import {ContributionInbox} from '../packages/contribution/inbox.mjs';
const submission={schema_version:1,kind:'feature_request',title:'  Test request  ',summary:'A bounded public example.',consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:null};
const id='fca2b117-52da-4c48-8087-98a5a74e928f';
const receipt={schema_version:1,status:'received_for_review',receipt_id:id,duplicate:false,review_required:true,published:false,applied:false};
const json=(body,status=200)=>({status,contentType:'application/json; charset=utf-8',body:JSON.stringify(body)});
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'aisn-client-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return {dir,root:join(dir,'local-state','client')};}
test('offline prepare creates a private retained key and no outbound request',t=>{
 const {root}=fixture(t);
 const result=prepareSubmission(submission,{root});
 assert.equal(result.status,'prepared_not_sent');assert.equal(result.title,'Test request');
 const file=join(root,result.local_id+'.json'),record=JSON.parse(readFileSync(file,'utf8'));
 assert.match(record.key,/^[0-9a-f]{64}$/);assert.ok(!JSON.stringify(result).includes(record.key));
 assert.equal(statSync(root).mode&0o777,0o700);assert.equal(statSync(file).mode&0o777,0o600);
 assert.throws(()=>prepareSubmission({...submission,consent:{...submission.consent,authorized_by_operator:false}},{root}),/CONSENT_REQUIRED/);
});
test('explicit approval required; exact retained key and content recover an uncertain submission without duplicates',t=>{
 const {root,dir}=fixture(t);const local=prepareSubmission(submission,{root}).local_id;
 const inbox=new ContributionInbox(join(dir,'private.sqlite'));t.after(()=>inbox.close());
 let attempts=0;
 const transport=({operation,key,submission})=>{
  attempts++;
  if(operation==='status')return json(inbox.status(key));
  const r=inbox.submit(submission,key);
  if(attempts===1)throw new Error('HTTPS_TRANSPORT_FAILED');
  return json(r,r.duplicate?200:201);
 };
 assert.throws(()=>requestPrepared('submit',local,{root,transport}),/EXPLICIT_APPROVAL_REQUIRED/);
 assert.throws(()=>main(['submit',local],{root,transport}),/USAGE/);
 assert.equal(attempts,0);
 assert.throws(()=>main(['submit',local,'--approve-private-review'],{root,transport}),/HTTPS_TRANSPORT_FAILED/);
 assert.equal(attempts,1);
 const status=main(['status',local,'--approve-https'],{root,transport});assert.equal(status.status,'received');
 const repeat=main(['submit',local,'--approve-private-review'],{root,transport});
 assert.equal(repeat.duplicate,true);assert.equal(repeat.receipt_id,status.receipt_id);
 assert.equal(inbox.export().length,1);assert.equal(attempts,3);
});
test('only pinned HTTPS intake, credentials on stdin, no redirects or shell',()=>{
 const key='b'.repeat(64);
 for(const operation of ['submit','status']){
  const result=curlTransport({operation,key,submission},(bin,args,opts)=>{
   assert.equal(bin,'curl');assert.equal(args[0],'-q');assert.ok(args.includes('--config'));assert.ok(!args.join(' ').includes(key));assert.ok(!args.includes('--location'));assert.ok(!args.includes('--retry'));assert.notEqual(opts.shell,true);
   const config=opts.input;assert.ok(config.includes('url = '+JSON.stringify(INTAKE_URL+(operation==='status'?'/status':''))));
   assert.ok(config.includes('AISN-Submission-Key: '+key));assert.ok(!config.includes('/admin/'));
   assert.equal(config.includes('AISN-Data-Consent: private-review-only'),operation==='submit');
   assert.equal(config.includes('data-binary = '),operation==='submit');
   assert.equal(config.includes('AISN-Status-Hints: next-action-v1'),operation==='status');
   return {status:0,stdout:'{}\n200\napplication/json'};
  });assert.deepEqual(result,{body:'{}',status:200,contentType:'application/json'});
 }
 assert.throws(()=>curlTransport({operation:'operator',key},()=>assert.fail()),/INVALID_REQUEST/);
 assert.throws(()=>curlTransport({operation:'status',key},()=>({status:1,stderr:key})),/HTTPS_TRANSPORT_FAILED/);
});
test('reject HTML, unsafe or malformed receipts, unknown server text and redirects without echo',t=>{
 const {root}=fixture(t),local=prepareSubmission(submission,{root}).local_id;
 for(const [r,expected] of [
  [{status:403,body:'blocked',contentType:'text/html'},/HTTP_403_NON_JSON/],
  [json({...receipt,published:true},201),/INVALID_RESPONSE/],
  [json({...receipt,extra:'private data'},201),/INVALID_RESPONSE/],
  [json(receipt,200),/INVALID_RESPONSE/],
  [json({error:{code:'QUOTA_EXHAUSTED'}},429),/HTTP_429_QUOTA_EXHAUSTED/],
  [json({error:{code:'PRIVATE_TEXT'}},500),/^Error: HTTP_500$/],
  [json({},302),/HTTP_302/]
 ])assert.throws(()=>requestPrepared('submit',local,{approved:true,root,transport:()=>r}),expected);
});
test('fail closed on invalid local IDs, permissive files, linked files or state directory',t=>{
 const {root,dir}=fixture(t),local=prepareSubmission(submission,{root}).local_id,file=join(root,local+'.json');
 const run=(local_id=local,opts={})=>requestPrepared('status',local_id,{approved:true,root,transport:()=>assert.fail('unexpected network'),...opts});
 assert.throws(()=>run('../other'),/INVALID_LOCAL_ID/);
 chmodSync(file,0o644);assert.throws(()=>run(),/UNSAFE_LOCAL_STATE/);chmodSync(file,0o600);
 const backup=join(dir,'backup');writeFileSync(backup,readFileSync(file));rmSync(file);symlinkSync(backup,file);assert.throws(()=>run());
 const other=join(dir,'linked');symlinkSync(root,other);assert.throws(()=>run(local,{root:other}),/UNSAFE_LOCAL_STATE/);
});

test('code patch status truthfully distinguishes verified publication from uncertain dispatch',t=>{
 const {root}=fixture(t);
 const patch={...submission,kind:'code_patch',patch:{base_commit:'a'.repeat(40),diff:'diff --git a/docs/test.md b/docs/test.md\n--- a/docs/test.md\n+++ b/docs/test.md\n@@ -1 +1 @@\n-old\n+new\n',license:'Apache-2.0',rights_confirmed:true,provenance:'synthetic fixture'}};
 const local=prepareSubmission(patch,{root}).local_id;
 for(const published of [false,null,true]){
  const response={schema_version:1,receipt_id:id,status:'accepted',updated_at:'2026-12-05T04:00:00.000Z',published,applied:false};
  assert.equal(requestPrepared('status',local,{approved:true,root,transport:()=>json(response)}).published,published);
  assert.equal(requestPrepared('submit',local,{approved:true,root,transport:()=>json({...receipt,duplicate:true,published})}).published,published);
 }
 assert.throws(()=>requestPrepared('submit',local,{approved:true,root,transport:()=>json({...receipt,published:true},201)}),/INVALID_RESPONSE/);
});

test('E4C6 local client accepts only enumerated opt-in hints and legacy responses',t=>{
 const {root}=fixture(t),local=prepareSubmission(submission,{root}).local_id;
 const status={schema_version:1,receipt_id:id,status:'received',updated_at:'2026-12-05T04:00:00.000Z',published:false,applied:false};
 const read=(v)=>requestPrepared('status',local,{approved:true,root,transport:()=>json(v)});
 assert.equal(read(status).next_action,undefined);
 assert.equal(read({...status,next_action:'await_owner_review'}).next_action,'await_owner_review');
 assert.throws(()=>read({...status,next_action:'arbitrary private text'}),/INVALID_RESPONSE/);
 assert.throws(()=>read({...status,next_action:'await_owner_review',extra:true}),/INVALID_RESPONSE/);
});
