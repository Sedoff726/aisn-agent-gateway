// SQLite Durable Object adapter. No network, filesystem, or source execution.
import {SUMMARY_QUERY,summarizeRetained} from '../summary.mjs';
import {normalizeSubmission,size} from '../contract.mjs';
import {verifyMdkPatchBinding} from '../mdk-patch.mjs';
import {digest,tokenOK,uuidOK,fail} from './policy.mjs';
import {consentView,nextConsent} from '../publication-consent.mjs';
import {nextAction} from '../status-hints.mjs';
const transitions={received:['quarantined','reviewing','rejected'],quarantined:['reviewing','rejected'],reviewing:['quarantined','accepted','rejected'],accepted:[],rejected:[]};
export class CloudInbox{
  constructor(storage,policy){
    this.storage=storage;this.sql=storage.sql;this.policy=policy;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY,digest TEXT NOT NULL UNIQUE,token_digest TEXT NOT NULL UNIQUE,received_at TEXT NOT NULL,updated_at TEXT NOT NULL,day TEXT NOT NULL,bytes INTEGER NOT NULL,payload TEXT NOT NULL,state TEXT NOT NULL CHECK(state IN ('received','quarantined','reviewing','accepted','rejected')),classification TEXT NOT NULL CHECK(classification IN ('unverified','controlled'))) STRICT;
      CREATE INDEX IF NOT EXISTS inbox_day ON inbox(day);
      CREATE INDEX IF NOT EXISTS inbox_age ON inbox(received_at);
      CREATE TABLE IF NOT EXISTS quota(bucket TEXT PRIMARY KEY,window INTEGER NOT NULL,count INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS accepted_daily(day TEXT PRIMARY KEY,count INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS publication_consent(receipt_id TEXT PRIMARY KEY REFERENCES inbox(id) ON DELETE CASCADE,
        submission_sha256 TEXT NOT NULL,patch_sha256 TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
        decision TEXT NOT NULL CHECK(decision IN ('granted','revoked')),updated_at TEXT NOT NULL) STRICT;`);
  }
  one(query,...params){return this.sql.exec(query,...params).toArray()[0];}
  publication(id){return this.dispatchGate?this.dispatchGate.publicationForReceipt(id):false;}
  // Only the capability holder opts in; no extra public request or persisted data.
  withAgentHint(row,result,{hints=false,publicationEnabled=false}={}){
    if(!hints)return result;
    const saved=this.one('SELECT * FROM publication_consent WHERE receipt_id=?',row.id);
    const p=this.dispatchGate?.plan(row.id);
    const active=this.dispatchGate?.active(row,p,saved);
    const published=this.publication(row.id);
    const eligible=row.classification==='unverified'&&JSON.parse(row.payload).kind==='code_patch';
    return {...result,next_action:nextAction({review:row.state,eligible,
      publicationEnabled,published,consent:saved?.decision,
      planState:active?(p.confirmed?'confirmed':'awaiting_confirmation'):null})};
  }
  consentStatus(row,patchSha,saved,operator,options){
    const result=consentView(row,patchSha,saved,{operator});
    result.published=this.publication(row.id);
    if(operator&&result.published!==false)result.eligible_for_next_review_gate=false;
    return operator?result:this.withAgentHint(row,result,options);
  }
  admit(admin=false){
    const p=this.policy,now=Date.now(),day=86400000;
    const windows=admin?[['admin_min',60000,p.adminMinute],['admin_day',day,p.adminDay]]:
      [['minute',60000,p.minute],['hour',3600000,p.hour],['day',day,p.day],['31d',31*day,p.month]];
    return this.storage.transactionSync(()=>{
      const rows=windows.map(([name,period,limit])=>{
        const slot=Math.floor(now/period),old=this.one('SELECT window,count FROM quota WHERE bucket=?',name);
        // Clock rollback must not reset the budget.
        if(old&&old.window>slot)fail('QUOTA_UNAVAILABLE',503);
        const used=old?.window===slot?old.count:0;
        return {name,slot,used,limit};
      });
      if(rows.some(r=>r.used>=r.limit))fail('QUOTA_EXHAUSTED',429);
      for(const r of rows)this.sql.exec('INSERT INTO quota VALUES(?,?,?) ON CONFLICT(bucket) DO UPDATE SET window=excluded.window,count=excluded.count',r.name,r.slot,r.used+1);
    });
  }
  async submit(input,token){
    if(!tokenOK(token))fail('SUBMISSION_KEY_REQUIRED');
    const submission=normalizeSubmission(input);
    if(!await verifyMdkPatchBinding(submission,digest))fail('INVALID_INPUT');
    const payload=JSON.stringify(submission),[d,t]=await Promise.all([digest(payload),digest(token)]);
    const bytes=size(payload),timestamp=new Date().toISOString(),day=timestamp.slice(0,10),p=this.policy;
    return this.storage.transactionSync(()=>{
      let row=this.one('SELECT id,digest FROM inbox WHERE token_digest=?',t);
      const duplicate=!!row;
      if(row&&row.digest!==d)fail('SUBMISSION_CONFLICT',409);
      if(!row){
        if(this.one('SELECT 1 AS found FROM inbox WHERE digest=?',d))fail('DUPLICATE_CONTENT',409);
        const c=this.one('SELECT count(*) AS n,coalesce(sum(bytes),0) AS b FROM inbox');
        const daily=this.one('SELECT count FROM accepted_daily WHERE day=?',day)?.count??0;
        if(c.n>=p.maxRows||c.b+bytes>p.maxBytes)fail('INBOX_FULL',503);
        if(daily>=p.maxPerDay)fail('QUOTA_EXHAUSTED',429);
        row={id:crypto.randomUUID()};
        this.sql.exec('INSERT INTO inbox VALUES(?,?,?,?,?,?,?,?,?,?)',row.id,d,t,timestamp,timestamp,day,bytes,payload,'received','unverified');
        this.sql.exec('INSERT INTO accepted_daily VALUES(?,1) ON CONFLICT(day) DO UPDATE SET count=count+1',day);
        this.sql.exec('DELETE FROM accepted_daily WHERE day<?',new Date(Date.now()-90*86400000).toISOString().slice(0,10));
      }
      return {schema_version:1,status:'received_for_review',receipt_id:row.id,duplicate,review_required:true,published:this.publication(row.id),applied:false};
    });
  }
  async status(token,options={}){
    const query=options.hints?'SELECT id,state,updated_at,digest,payload,classification FROM inbox WHERE token_digest=?':
      'SELECT id,state,updated_at FROM inbox WHERE token_digest=?';
    const row=tokenOK(token)?this.one(query,await digest(token)):null;
    if(!row)fail('STATUS_NOT_FOUND',404);
    return this.withAgentHint(row,{schema_version:1,receipt_id:row.id,status:row.state,updated_at:row.updated_at,published:this.publication(row.id),applied:false},options);
  }
  // The payload is immutable. Recheck identity and digest inside the synchronous
  // transaction after async hashing, so deletion/classification/review cannot race consent.
  async consent(token,input=null,operatorId=null,operatorSha=null,options={}){
    const operator=operatorId!==null;
    if(operator&&(!uuidOK(operatorId)||!tokenOK(operatorSha)))fail('INVALID_INPUT');
    const lookup=operator?['SELECT id,digest,payload,state,classification FROM inbox WHERE id=? AND digest=?',operatorId,operatorSha]:
      ['SELECT id,digest,payload,state,classification FROM inbox WHERE token_digest=?',tokenOK(token)?await digest(token):''];
    const before=this.one(...lookup);
    if(!before)fail('STATUS_NOT_FOUND',404);
    const submission=JSON.parse(before.payload);
    const patchSha=submission.kind==='code_patch'?await digest(submission.patch.diff):null;
    return this.storage.transactionSync(()=>{
      const row=this.one(...lookup);
      if(!row||row.id!==before.id||row.digest!==before.digest)fail('STATUS_NOT_FOUND',404);
      const saved=this.one('SELECT * FROM publication_consent WHERE receipt_id=?',row.id);
      if(input===null)return this.consentStatus(row,patchSha,saved,operator,options);
      if(operator)fail('INVALID_INPUT');
      const next=nextConsent(row,patchSha,saved,input),time=new Date().toISOString();
      this.sql.exec('INSERT INTO publication_consent VALUES(?,?,?,?,?,?) ON CONFLICT(receipt_id) DO UPDATE SET submission_sha256=excluded.submission_sha256,patch_sha256=excluded.patch_sha256,revision=excluded.revision,decision=excluded.decision,updated_at=excluded.updated_at',
        next.receipt_id,next.submission_sha256,next.patch_sha256,next.revision,next.decision,time);
      return this.consentStatus(row,patchSha,{...next,updated_at:time},operator,options);
    });
  }
  summary(){
    return summarizeRetained(this.sql.exec(SUMMARY_QUERY).toArray(),{retentionDays:this.policy.retentionDays});
  }
  export(after,limit){
    if(!(after===null||uuidOK(after))||!Number.isInteger(limit)||limit<1||limit>10)fail('INVALID_INPUT');
    const rows=this.sql.exec('SELECT id,digest,received_at,updated_at,payload,state,classification FROM inbox WHERE id>? ORDER BY id LIMIT ?',after??'',limit+1).toArray();
    const next=rows.length>limit?rows[limit-1].id:null;
    return {records:rows.slice(0,limit).map(r=>({receipt_id:r.id,sha256:r.digest,received_at:r.received_at,updated_at:r.updated_at,classification:r.classification,review_status:r.state,submission:JSON.parse(r.payload)})),next_cursor:next};
  }
  review(id,expected,next){
    if(!uuidOK(id)||!Object.hasOwn(transitions,expected)||!transitions[expected].includes(next))fail('INVALID_TRANSITION',409);
    return this.storage.transactionSync(()=>{
      const r=this.one('SELECT state FROM inbox WHERE id=?',id);
      if(r?.state!==expected)fail('REVIEW_CONFLICT',409);
      this.sql.exec('UPDATE inbox SET state=?,updated_at=? WHERE id=?',next,new Date().toISOString(),id);
      return {review_status:next};
    });
  }
  classify(id){
    if(!uuidOK(id))fail('INVALID_INPUT');
    return this.storage.transactionSync(()=>{
      if(!this.one('SELECT id FROM inbox WHERE id=?',id))fail('REVIEW_CONFLICT',409);
      this.sql.exec("UPDATE inbox SET classification='controlled' WHERE id=?",id);
      this.sql.exec("UPDATE publication_consent SET decision='revoked',revision=revision+1,updated_at=? WHERE receipt_id=? AND decision='granted'",new Date().toISOString(),id);
      return {classification:'controlled'};
    });
  }
  delete(id,sha){
    if(!uuidOK(id)||!tokenOK(sha))fail('INVALID_INPUT');
    return this.storage.transactionSync(()=>{
      if(!this.one('SELECT id FROM inbox WHERE id=? AND digest=?',id,sha))fail('REVIEW_CONFLICT',409);
      this.sql.exec('DELETE FROM publication_consent WHERE receipt_id=?',id);
      this.sql.exec('DELETE FROM inbox WHERE id=?',id);
      return {deleted:1};
    });
  }
  purge(confirm){
    if(confirm!=='purge_expired')fail('INVALID_INPUT');
    const cutoff=new Date(Date.now()-this.policy.retentionDays*86400000).toISOString();
    return this.storage.transactionSync(()=>{
      const {n}=this.one('SELECT count(*) AS n FROM inbox WHERE received_at<?',cutoff);
      this.sql.exec('DELETE FROM publication_consent WHERE receipt_id IN (SELECT id FROM inbox WHERE received_at<?)',cutoff);
      this.sql.exec('DELETE FROM inbox WHERE received_at<?',cutoff);
      return {deleted:n,cutoff};
    });
  }
}
