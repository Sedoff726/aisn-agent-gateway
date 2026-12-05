// WP10.4E.4A: durable, single-use dispatch boundary; no outbound or GitHub adapter.
import {digest,tokenOK,uuidOK,fail} from './policy.mjs';
import {CONSENT_REPOSITORY,CONSENT_SCOPE} from '../publication-consent.mjs';
export const DISPATCH_PATH='/v1/contributions/publication-dispatch';
export const DISPATCH_ACK='authorize-exact-patch-public-dispatch';
export const DISPATCH_TERMS='Before dispatch starts, withdrawal prevents the attempt. After dispatch starts, withdrawal is recorded but cannot guarantee cancellation or erase public copies.';
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const commit=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const revision=v=>Number.isSafeInteger(v)&&v>0;
const planFields=['schema_version','receipt_id','submission_sha256','patch_sha256','base_commit','consent_revision','review_sha256'];
const validPlan=v=>exact(v,planFields)&&v.schema_version===1&&uuidOK(v.receipt_id)&&tokenOK(v.submission_sha256)&&tokenOK(v.patch_sha256)&&commit(v.base_commit)&&revision(v.consent_revision)&&tokenOK(v.review_sha256);
const validMatch=v=>exact(v,['schema_version','plan_id','consent_revision','patch_sha256'])&&v.schema_version===1&&uuidOK(v.plan_id)&&revision(v.consent_revision)&&tokenOK(v.patch_sha256);
const lifetime=24*60*60*1000;
export class DispatchGate {
  constructor(inbox,clock=Date.now){
    this.inbox=inbox;this.storage=inbox.storage;this.sql=inbox.sql;this.clock=clock;inbox.dispatchGate=this;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS dispatch_plan(receipt_id TEXT PRIMARY KEY REFERENCES inbox(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL UNIQUE,submission_sha256 TEXT NOT NULL,patch_sha256 TEXT NOT NULL,base_commit TEXT NOT NULL,
      consent_revision INTEGER NOT NULL,review_sha256 TEXT NOT NULL,expires_ms INTEGER NOT NULL,confirmed INTEGER NOT NULL CHECK(confirmed IN (0,1)),
      attempt_id TEXT) STRICT;
      CREATE TABLE IF NOT EXISTS dispatch_attempt(fingerprint TEXT PRIMARY KEY,attempt_id TEXT NOT NULL UNIQUE,started_ms INTEGER NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS dispatch_outcome(attempt_id TEXT PRIMARY KEY REFERENCES dispatch_attempt(attempt_id),
        status TEXT NOT NULL CHECK(status IN ('draft_verified','uncertain')),stage TEXT,commit_sha TEXT,pr_number INTEGER) STRICT;`);
  }
  one(q,...p){return this.inbox.one(q,...p);}
  tx(fn){return this.storage.transactionSync(fn);}
  row(id){return this.one('SELECT id,digest,payload,state,classification FROM inbox WHERE id=?',id);}
  plan(id){return this.one('SELECT * FROM dispatch_plan WHERE receipt_id=?',id);}
  consent(id){return this.one('SELECT * FROM publication_consent WHERE receipt_id=?',id);}
  active(row,p,c){
    return !!row&&!!p&&!!c&&row.digest===p.submission_sha256&&row.state==='accepted'&&row.classification==='unverified'&&
      c.decision==='granted'&&c.revision===p.consent_revision&&c.submission_sha256===p.submission_sha256&&c.patch_sha256===p.patch_sha256&&
      this.clock()<p.expires_ms&&this.clock()>=p.expires_ms-lifetime;
  }
  journal(input){
    if(!exact(input,['schema_version','base_commit','patch_sha256'])||input.schema_version!==1||!commit(input.base_commit)||!tokenOK(input.patch_sha256))fail('INVALID_INPUT');
    const a=this.one('SELECT attempt_id,started_ms FROM dispatch_attempt WHERE fingerprint=?',input.base_commit+':'+input.patch_sha256);
    const o=a?this.one('SELECT status,stage,commit_sha,pr_number FROM dispatch_outcome WHERE attempt_id=?',a.attempt_id):null;
    return {schema_version:1,base_commit:input.base_commit,patch_sha256:input.patch_sha256,state:o?.status??(a?'started_unknown':'not_started'),
      attempt_id:a?.attempt_id??null,branch:a?'aisn-contribution/'+a.attempt_id:null,started_at:a?new Date(a.started_ms).toISOString():null,
      stage:o?.stage??null,commit_sha:o?.commit_sha??null,pr_number:o?.pr_number??null};
  }
  publicationForReceipt(id){
    const p=this.plan(id);
    if(!p?.attempt_id)return false;
    const outcome=this.one('SELECT status FROM dispatch_outcome WHERE attempt_id=?',p.attempt_id);
    return outcome?.status==='draft_verified'?true:null;
  }
  view(row,p,c){
    const state=p?.attempt_id?'dispatch_started':!p?'not_prepared':!this.active(row,p,c)?'inactive':p.confirmed?'confirmed':'awaiting_confirmation';
    const outcome=p?.attempt_id?this.one('SELECT status FROM dispatch_outcome WHERE attempt_id=?',p.attempt_id):null;
    return {schema_version:1,receipt_id:row.id,repository:CONSENT_REPOSITORY,scope:CONSENT_SCOPE,state,
      plan_id:p?.plan_id??null,submission_sha256:p?.submission_sha256??null,patch_sha256:p?.patch_sha256??null,
      base_commit:p?.base_commit??null,consent_revision:p?.consent_revision??null,expires_at:p?new Date(p.expires_ms).toISOString():null,
      terms:DISPATCH_TERMS,publication:outcome?.status??'not_verified',applied:false};
  }
  async prepare(input){
    if(!validPlan(input))fail('INVALID_INPUT');
    const before=this.row(input.receipt_id);
    if(!before||before.digest!==input.submission_sha256)fail('STATUS_NOT_FOUND',404);
    const s=JSON.parse(before.payload);
    if(s.kind!=='code_patch'||s.patch.base_commit!==input.base_commit||await digest(s.patch.diff)!==input.patch_sha256)fail('DISPATCH_CONFLICT',409);
    return this.tx(()=>{
      const r=this.row(input.receipt_id),c=this.consent(input.receipt_id),old=this.plan(input.receipt_id);
      const p={...input,plan_id:crypto.randomUUID(),expires_ms:this.clock()+lifetime,confirmed:0,attempt_id:null};
      if(!this.active(r,p,c)||old?.attempt_id||this.one('SELECT 1 FROM dispatch_attempt WHERE fingerprint=?',p.base_commit+':'+p.patch_sha256))fail('DISPATCH_CONFLICT',409);
      if(old&&this.active(r,old,c)){
        // An active confirmation can never be silently replaced by the operator.
        if(old.review_sha256!==p.review_sha256)fail('DISPATCH_CONFLICT',409);
        return this.view(r,old,c);
      }
      this.sql.exec('INSERT INTO dispatch_plan VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(receipt_id) DO UPDATE SET plan_id=excluded.plan_id,submission_sha256=excluded.submission_sha256,patch_sha256=excluded.patch_sha256,base_commit=excluded.base_commit,consent_revision=excluded.consent_revision,review_sha256=excluded.review_sha256,expires_ms=excluded.expires_ms,confirmed=0,attempt_id=NULL',
        p.receipt_id,p.plan_id,p.submission_sha256,p.patch_sha256,p.base_commit,p.consent_revision,p.review_sha256,p.expires_ms,0,null);
      return this.view(r,p,c);
    });
  }
  async agent(token,input=null,header=null,options={}){
    const key=tokenOK(token)?await digest(token):'';
    if(input!==null&&(!validMatch(input)||header!==DISPATCH_ACK))fail('DISPATCH_CONFIRMATION_REQUIRED',403);
    return this.tx(()=>{
      const r=this.one('SELECT id,digest,payload,state,classification FROM inbox WHERE token_digest=?',key);
      if(!r)fail('STATUS_NOT_FOUND',404);
      const p=this.plan(r.id),c=this.consent(r.id);
      if(input===null)return this.inbox.withAgentHint(r,this.view(r,p,c),options);
      if(!this.active(r,p,c)||p.attempt_id||input.plan_id!==p.plan_id||input.consent_revision!==p.consent_revision||input.patch_sha256!==p.patch_sha256)fail('DISPATCH_CONFLICT',409);
      if(!p.confirmed)this.sql.exec('UPDATE dispatch_plan SET confirmed=1 WHERE receipt_id=?',r.id);
      return this.inbox.withAgentHint(r,this.view(r,{...p,confirmed:1},c),options);
    });
  }
  // Internal reconciliation record; once set, cannot be overwritten by retries.
  finish(attemptId,outcome){
    if(!uuidOK(attemptId)||!(
      exact(outcome,['status','commit_sha','pr_number'])&&outcome.status==='draft_verified'&&commit(outcome.commit_sha)&&Number.isSafeInteger(outcome.pr_number)&&outcome.pr_number>0||
      exact(outcome,['status','stage'])&&outcome.status==='uncertain'&&['preflight','blob','tree','commit','branch','draft'].includes(outcome.stage)))fail('INVALID_INPUT');
    return this.tx(()=>{
      if(!this.one('SELECT 1 FROM dispatch_attempt WHERE attempt_id=?',attemptId)||this.one('SELECT 1 FROM dispatch_outcome WHERE attempt_id=?',attemptId))fail('DISPATCH_CONFLICT',409);
      this.sql.exec('INSERT INTO dispatch_outcome VALUES(?,?,?,?,?)',attemptId,outcome.status,outcome.stage??null,outcome.commit_sha??null,outcome.pr_number??null);
    });
  }
  // INTERNAL ONLY. No HTTP route, no client claim token, and no external I/O.
  // Future adapter must call this immediately at its first irreversible write,
  // after its own credentials/base/owner checks, in the same execution context.
  claim(input){
    if(!exact(input,[...planFields,'plan_id','live_main'])||!validPlan(Object.fromEntries(planFields.map(k=>[k,input[k]])))||
      !uuidOK(input.plan_id)||input.live_main!==input.base_commit)fail('INVALID_INPUT');
    return this.tx(()=>{
      const r=this.row(input.receipt_id),p=this.plan(input.receipt_id),c=this.consent(input.receipt_id);
      if(!this.active(r,p,c)||!p.confirmed||p.attempt_id||p.plan_id!==input.plan_id||
        planFields.filter(k=>k!=='schema_version').some(k=>p[k]!==input[k]))fail('DISPATCH_CONFLICT',409);
      const fingerprint=p.base_commit+':'+p.patch_sha256;
      if(this.one('SELECT 1 FROM dispatch_attempt WHERE fingerprint=?',fingerprint))fail('DISPATCH_CONFLICT',409);
      if(this.one('SELECT count(*) AS n FROM dispatch_attempt').n>=1000)fail('DISPATCH_JOURNAL_FULL',503);
      const attempt=crypto.randomUUID();
      this.sql.exec('INSERT INTO dispatch_attempt VALUES(?,?,?)',fingerprint,attempt,this.clock());
      this.sql.exec('UPDATE dispatch_plan SET attempt_id=? WHERE receipt_id=?',attempt,r.id);
      return {attempt_id:attempt,repository:CONSENT_REPOSITORY,base_commit:p.base_commit,patch_sha256:p.patch_sha256,
        diff:JSON.parse(r.payload).patch.diff,publication:'not_verified'};
    });
  }
}
