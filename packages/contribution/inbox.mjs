// Local SQLite reference adapter. Operator-owned DB; no remote operator methods.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {openSync,closeSync,lstatSync} from 'node:fs';
import {normalizeSubmission,size,ContributionError} from './contract.mjs';
import {parseMdkPatch} from './mdk-patch.mjs';
import {verifyModuleSubmission} from '../mdk/module-submission.mjs';
export const validToken=t=>typeof t==='string'&&/^[0-9a-f]{64}$/.test(t);
const hash=s=>createHash('sha256').update(s).digest('hex');
const moves={received:['quarantined','reviewing','rejected'],quarantined:['reviewing','rejected'],reviewing:['quarantined','accepted','rejected'],accepted:[],rejected:[]};
const receipt=(row,duplicate)=>({schema_version:1,status:'received_for_review',receipt_id:row.id,duplicate,review_required:true,published:false,applied:false});
export class ContributionInbox {
  constructor(path, {maxRows=1000,maxBytes=8388608,maxPerDay=100,clock=Date.now}={}) {
    for(const n of [maxRows,maxBytes,maxPerDay]) if(!Number.isSafeInteger(n)||n<1) throw Error('Invalid inbox limits');
    if(path!==':memory:'){
      try{closeSync(openSync(path,'wx',0o600));}catch(e){if(e.code!=='EEXIST')throw e;}
      const st=lstatSync(path);
      if(!st.isFile()||(st.mode&0o077)!==0)throw Error('Private inbox path required');
    }
    this.db=new DatabaseSync(path);
    try{
      this.db.exec('PRAGMA busy_timeout=5000; BEGIN IMMEDIATE');
      if(this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='inbox'").get()&&
        this.db.prepare('PRAGMA user_version').get().user_version!==2)
        throw Error('Legacy inbox requires explicit migration; no change performed');
      this.db.exec(`CREATE TABLE IF NOT EXISTS inbox(id TEXT PRIMARY KEY, digest TEXT NOT NULL UNIQUE,
        token_digest TEXT NOT NULL UNIQUE, received_at TEXT NOT NULL, updated_at TEXT NOT NULL,
        day TEXT NOT NULL, bytes INTEGER NOT NULL, payload TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('received','quarantined','reviewing','accepted','rejected')),
        classification TEXT NOT NULL CHECK(classification IN ('unverified','controlled'))) STRICT;
        CREATE INDEX IF NOT EXISTS inbox_day ON inbox(day); PRAGMA user_version=2; COMMIT;`);
    }catch(e){try{this.db.exec('ROLLBACK');}finally{this.db.close();}throw e;}
    this.limits={maxRows,maxBytes,maxPerDay};this.clock=clock;
  }
  submit(input,token) {
    if(!validToken(token))throw new ContributionError('SUBMISSION_KEY_REQUIRED',400);
    const submission=normalizeSubmission(input);
    if(submission.kind==='code_patch'&&parseMdkPatch(submission.patch.diff)){
      try{verifyModuleSubmission(submission);}catch{throw new ContributionError('INVALID_INPUT');}
    }
    const payload=JSON.stringify(submission);
    const digest=hash(payload),tokenDigest=hash(token);
    const bytes=size(payload),timestamp=new Date(this.clock()).toISOString(),day=timestamp.slice(0,10);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      let row=this.db.prepare('SELECT id,digest FROM inbox WHERE token_digest=?').get(tokenDigest);
      const duplicate=!!row;
      if(row&&row.digest!==digest)throw new ContributionError('SUBMISSION_CONFLICT',409);
      if(!row){
        // Exact-content dedup across clients, but never disclose another client's receipt or state.
        if(this.db.prepare('SELECT 1 AS found FROM inbox WHERE digest=?').get(digest))
          throw new ContributionError('DUPLICATE_CONTENT',409);
        const counts=this.db.prepare('SELECT count(*) AS n, coalesce(sum(bytes),0) AS b FROM inbox').get();
        const daily=this.db.prepare('SELECT count(*) AS n FROM inbox WHERE day=?').get(day).n;
        if(counts.n>=this.limits.maxRows||counts.b+bytes>this.limits.maxBytes)throw new ContributionError('INBOX_FULL',503);
        if(daily>=this.limits.maxPerDay)throw new ContributionError('QUOTA_EXHAUSTED',429);
        row={id:randomUUID()};
        this.db.prepare('INSERT INTO inbox VALUES(?,?,?,?,?,?,?,?,?,?)').run(row.id,digest,tokenDigest,timestamp,timestamp,day,bytes,payload,'received','unverified');
      }
      this.db.exec('COMMIT');
      return receipt(row,duplicate);
    }catch(e){this.db.exec('ROLLBACK');throw e;}
  }
  status(token){
    const row=validToken(token)?this.db.prepare('SELECT id,state,updated_at FROM inbox WHERE token_digest=?').get(hash(token)):null;
    if(!row)throw new ContributionError('STATUS_NOT_FOUND',404);
    return {schema_version:1,receipt_id:row.id,status:row.state,updated_at:row.updated_at,published:false,applied:false};
  }
  // Caller is the local operator, not the public handler. Compare-and-set to avoid stale moderation.
  review(id,expected,next){
    if(!Object.hasOwn(moves,expected)||!moves[expected].includes(next))throw new ContributionError('INVALID_TRANSITION',409);
    const res=this.db.prepare('UPDATE inbox SET state=?,updated_at=? WHERE id=? AND state=?')
      .run(next,new Date(this.clock()).toISOString(),id,expected);
    if(res.changes!==1)throw new ContributionError('REVIEW_CONFLICT',409);
  }
  classifyControlled(id){
    const res=this.db.prepare("UPDATE inbox SET classification='controlled' WHERE id=?").run(id);
    if(res.changes!==1)throw new ContributionError('REVIEW_CONFLICT',409);
  }
  export(){
    return this.db.prepare('SELECT id,digest,received_at,updated_at,payload,state,classification FROM inbox ORDER BY received_at,id').all().map(r=>({
      receipt_id:r.id,sha256:r.digest,received_at:r.received_at,updated_at:r.updated_at,classification:r.classification,review_status:r.state,submission:JSON.parse(r.payload)
    }));
  }
  close(){this.db.close();}
}
