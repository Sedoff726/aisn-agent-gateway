import test from 'node:test';
import assert from 'node:assert/strict';
import {summarizeRetained,SUMMARY_QUERY} from '../packages/contribution/summary.mjs';
import {ContributionInbox} from '../packages/contribution/inbox.mjs';
const cfg={retentionDays:30,now:Date.UTC(2026,11,5)};
const input={schema_version:1,kind:'feature_request',title:'Controlled fixture',summary:'Never return private content',consent:{private_review:true,public_posting:false,authorized_by_operator:true},patch:null};
test('empty retained snapshot distinguishes zero observed from unknown cumulative or identity statistics',()=>{
 const r=summarizeRetained([],cfg);assert.equal(r.retained_records,0);assert.equal(r.controlled_records,0);assert.equal(r.unverified_records,0);
 assert.equal(r.cumulative_records,null);assert.equal(r.independent_agents_verified,null);assert.equal(r.published_records,null);
 assert.equal(r.coverage,'retained_only_not_cumulative');assert.equal(r.generated_at,'2026-12-05T00:00:00.000Z');
});
test('actual SQLite grouping excludes controls from unverified, is not cumulative and never returns payloads or receipt IDs',t=>{
 const inbox=new ContributionInbox(':memory:');t.after(()=>inbox.close());
 const a=inbox.submit(input,'a'.repeat(64));inbox.classifyControlled(a.receipt_id);inbox.review(a.receipt_id,'received','rejected');
 const b=inbox.submit({...input,title:'Other fixture'},'b'.repeat(64));inbox.review(b.receipt_id,'received','reviewing');inbox.review(b.receipt_id,'reviewing','accepted');
 assert.equal(inbox.submit({...input,title:'Other fixture'},'b'.repeat(64)).duplicate,true);
 const summary=()=>summarizeRetained(inbox.db.prepare(SUMMARY_QUERY).all(),cfg);
 const r=summary();assert.equal(r.retained_records,2);assert.equal(r.controlled_records,1);assert.equal(r.unverified_records,1);
 assert.equal(r.review_state_by_classification.controlled.rejected,1);assert.equal(r.review_state_by_classification.unverified.accepted,1);
 assert.equal(r.published_records,null);assert.ok(!JSON.stringify(r).includes(a.receipt_id));assert.ok(!JSON.stringify(r).includes(input.summary));
 inbox.db.prepare('DELETE FROM inbox WHERE id=?').run(b.receipt_id);
 assert.equal(summary().retained_records,1);assert.equal(summary().unverified_records,0);assert.equal(summary().cumulative_records,null);
});
test('invalid or inconsistent groups fail closed',()=>{
 const row={classification:'controlled',state:'received',count:1};
 for(const rows of [[row,row],[{...row,count:0}],[{...row,count:1001}],[{...row,classification:'organic'}],[{...row,state:'published'}],[{...row,count:1000},{...row,state:'rejected',count:1}]])assert.throws(()=>summarizeRetained(rows,cfg));
});
