// B3.2: real M05 SQLite adapter; separate internal P1 encoding, same physical tables and hash chain.
// Trusted host only. Does not perform AMS admission, authenticate a remote role or sign a checkpoint.
import { isDeepStrictEqual } from "node:util";
import { createFixtureCollector,replayFixtureLedger } from "./fixture-ledger.mjs";
import { openJournalCore, transaction, appendEntry } from "../journal/storage-core.mjs";
import { digest,jsonBytes,internalJson,dataBytes,identityFor,identityKey,sameRegistry,registrationHead,nextHead,
  MAX_APPROVAL_BYTES,MAX_META_BYTES,MAX_EVENTS,MAX_RECORDS,MAX_RUNS,MAX_BODY,requireJournal } from "../journal/primitives.mjs";

const FORMAT="AISN-P1-FIXTURE-LEDGER-v1";
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$(?![\s\S])/;
const HASH=/^[0-9a-f]{64}$(?![\s\S])/;
const exact=(x,keys)=>x!==null&&typeof x==="object"&&!Array.isArray(x)&&
  Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const id=x=>typeof x==="string"&&ID.test(x);
const hash=x=>typeof x==="string"&&HASH.test(x);
const validRegistry=x=>exact(x,["backend_id","namespace"])&&id(x.backend_id)&&id(x.namespace);
const validIdentity=x=>exact(x,["backend_id","namespace","scope","task_id","run_id","start_digest"])&&
  [x.backend_id,x.namespace,x.scope,x.task_id,x.run_id].every(id)&&hash(x.start_digest);
function bind(registry,identity,approval) {
  requireJournal(validRegistry(registry)&&validIdentity(identity)&&sameRegistry(registry,identity)&&
    identity.start_digest===approval?.startDigest&&identity.run_id===approval?.runId,
    "RUN_MISMATCH");
  requireJournal(Number.isInteger(approval.byteLimit)&&approval.byteLimit>0&&approval.byteLimit<=MAX_BODY,
    "JOURNAL_LIMIT");
}
const clone=x=>structuredClone(x);
function makeRef(identity,event,bytes) {
  return {format:FORMAT,opaque_id:identity.start_digest+".p1."+event.ordinal,
    backend_id:identity.backend_id,namespace:identity.namespace,source_id:event.source,
    content_digest:digest(bytes)};
}
function encode(identity,event) {
  const {body,...meta}=event;
  const records=body===null?[]:[{ref:makeRef(identity,event,body),bytes:Buffer.from(body)}];
  return {detail:{format:FORMAT,stage:"P1_EVENT",event:meta,bodyRef:records[0]?.ref??null},records};
}
// Same provisioning format as M05. Only initialize an explicitly selected new empty private directory.
export function provisionFixtureJournal(config) {
  openJournalCore(config,"initialize",validRegistry).close();
}
const faults=new Set(["RESERVE_ROLLBACK","RESERVE_ACK_LOST","ENDPOINT_RECEIVED_ROLLBACK","ENDPOINT_RETURN_ROLLBACK"]);
export function createDurableFixtureCollector({directory,registry,identity,approval,publishAnchor,now=Date.now,fault}) {
  bind(registry,identity,approval);
  requireJournal(typeof publishAnchor==="function"&&(fault===undefined||faults.has(fault)),"JOURNAL_CONFIG");
  // Owned immutable identities; callers cannot mutate the admitted plan through aliases.
  identity=identityFor(registry,identity); approval=clone(approval); registry=clone(registry);
  const db=openJournalCore({directory,registry},"broker",validRegistry);
  let head, bodyCount=0,bodyBytes=0,closed=false;
  try {
    const collector=createFixtureCollector({approval,now,append(event) {
      requireJournal(!closed,"JOURNAL_UNAVAILABLE");
      if (event.kind==="REGISTER") {
        requireJournal(!head&&event.ordinal===1&&event.body===null,"JOURNAL_CONFLICT");
        const registration=jsonBytes({format:FORMAT,event});
        requireJournal(registration.length<=MAX_APPROVAL_BYTES,"JOURNAL_LIMIT");
        transaction(db,()=>{
          requireJournal(!db.prepare("SELECT start FROM runs WHERE start=? OR run_key=?").get(identity.start_digest,identityKey(identity)),"DUPLICATE_ID");
          requireJournal(db.prepare("SELECT count(*) AS n FROM runs").get().n<MAX_RUNS,"JOURNAL_LIMIT");
          db.prepare("INSERT INTO runs VALUES (?,?,?)").run(identity.start_digest,identityKey(identity),registration);
        });
        head=registrationHead(identity,registration);
      } else {
        requireJournal(head&&event.ordinal===head.ordinal+2&&event.ordinal<=MAX_EVENTS,"JOURNAL_CONFLICT");
        const {detail,records}=encode(identity,event);
        const size=records.reduce((n,r)=>n+r.bytes.length,0);
        requireJournal(bodyCount+records.length<=MAX_RECORDS&&bodyBytes+size<=dataBytes(approval.byteLimit),"JOURNAL_LIMIT");
        head=appendEntry(db,head,detail,records,()=>{
          requireJournal(fault!==event.kind+"_ROLLBACK","JOURNAL_WRITE_FAILED");
        });
        bodyCount+=records.length;bodyBytes+=size;
      }
      // Independent holder is later B4. This must ACK the exact committed head before issuing permit.
      requireJournal(!(fault==="RESERVE_ACK_LOST"&&event.kind==="RESERVE"),"JOURNAL_WRITE_FAILED");
      requireJournal(publishAnchor(clone(head),event.kind)===true,"JOURNAL_WRITE_FAILED");
      return true;
    }});
    return Object.freeze({...collector,close(){if(!closed){closed=true;db.close();}}});
  } catch(e) {closed=true;db.close();throw e;}
}
// Read-only replay after failure. Required expected head comes from outside this DB, not from copied bundle.
// No resume, no writer, no inferred CURRENT or task verdict.
export function readFixtureJournal({directory,registry,identity,approval,expected,expectedHistory},includeRecords=false) {
  requireJournal(typeof includeRecords==="boolean","JOURNAL_CONFIG");
  bind(registry,identity,approval);
  identity=identityFor(registry,identity);approval=clone(approval);registry=clone(registry);
  requireJournal(exact(expected,["identity","ordinal","root"])&&isDeepStrictEqual(expected.identity,identity)&&
    Number.isInteger(expected.ordinal)&&expected.ordinal>=0&&expected.ordinal<MAX_EVENTS&&hash(expected.root),"EXPECTED_PIN_REQUIRED");
  expected=clone(expected);
  if(expectedHistory!==undefined){
    requireJournal(Array.isArray(expectedHistory)&&expectedHistory.length===expected.ordinal+1&&
      expectedHistory.every((row,i)=>exact(row,["head","kind"])&&typeof row.kind==="string"&&
        exact(row.head,["identity","ordinal","root"])&&isDeepStrictEqual(row.head.identity,identity)&&
        row.head.ordinal===i&&hash(row.head.root))&&isDeepStrictEqual(expectedHistory.at(-1).head,expected),"EXPECTED_PIN_REQUIRED");
    expectedHistory=clone(expectedHistory);
  }
  const verifyHead=(head,kind)=>{
    if(expectedHistory!==undefined)requireJournal(isDeepStrictEqual(expectedHistory[head.ordinal],{head,kind}),"PIN_HISTORY_MISMATCH");
  };
  const db=openJournalCore({directory,registry},"reader",validRegistry);
  try {return transaction(db,()=>{
    const row=db.prepare("SELECT start,length(registration) AS size FROM runs WHERE run_key=?").get(identityKey(identity));
    requireJournal(row,"RUN_NOT_FOUND");
    requireJournal(row.start===identity.start_digest&&row.size>0&&row.size<=MAX_APPROVAL_BYTES,"RUN_MISMATCH");
    const bytes=db.prepare("SELECT registration FROM runs WHERE start=?").get(row.start).registration;
    const reg=internalJson(bytes,MAX_APPROVAL_BYTES);
    requireJournal(exact(reg,["format","event"])&&reg.format===FORMAT&&reg.event?.kind==="REGISTER","JOURNAL_FORMAT");
    let head=registrationHead(identity,bytes);
    verifyHead(head,"REGISTER");
    const events=[reg.event], refs=[], verifiedRecords=[];
    const limits=db.prepare("SELECT count(*) AS n,coalesce(max(length(meta)),0) AS size FROM entries WHERE start=?").get(row.start);
    const bodies=db.prepare("SELECT count(*) AS n,coalesce(max(length(bytes)),0) AS size,coalesce(sum(length(bytes)),0) AS total,coalesce(max(length(reference)),0) AS refSize FROM bodies WHERE start=?").get(row.start);
    requireJournal(limits.n<MAX_EVENTS&&limits.size<=MAX_META_BYTES&&bodies.n<=MAX_RECORDS&&
      bodies.size<=approval.byteLimit&&bodies.total<=dataBytes(approval.byteLimit)&&bodies.refSize<=1024,"JOURNAL_LIMIT");
    const entries=db.prepare("SELECT ordinal,meta FROM entries WHERE start=? ORDER BY ordinal").all(row.start);
    const bodyRows=db.prepare("SELECT ordinal,position,opaque_id,reference,bytes FROM bodies WHERE start=? ORDER BY ordinal,position").all(row.start);
    let offset=0;
    for(const entry of entries) {
      requireJournal(entry.ordinal===head.ordinal+1,"JOURNAL_CORRUPT");
      const d=internalJson(entry.meta,MAX_META_BYTES);
      requireJournal(exact(d,["format","stage","event","bodyRef"])&&d.format===FORMAT&&d.stage==="P1_EVENT"&&
        d.event&&typeof d.event==="object"&&!Object.hasOwn(d.event,"body")&&d.event.kind!=="REGISTER"&&
        d.event.ordinal===entry.ordinal+1,"JOURNAL_FORMAT");
      const added=[];
      let body=null;
      if(d.bodyRef!==null) {
        const r=bodyRows[offset++];
        requireJournal(r&&r.ordinal===entry.ordinal&&r.position===0,"JOURNAL_CORRUPT");
        body=Buffer.from(r.bytes);
        const ref=internalJson(r.reference,1024);
        requireJournal(isDeepStrictEqual(ref,makeRef(identity,d.event,body))&&isDeepStrictEqual(ref,d.bodyRef)&&
          r.opaque_id===ref.opaque_id,"JOURNAL_CORRUPT");
        added.push({encoded:r.reference,bytes:body});
        refs.push({ordinal:entry.ordinal,ref});
        if(includeRecords)verifiedRecords.push({ordinal:entry.ordinal,kind:d.event.kind,wireId:d.event.detail.wireId,
          at:d.event.at,status:d.event.detail.status??null,ref:clone(ref),bytes:Buffer.from(body)});
      }
      requireJournal(bodyRows[offset]?.ordinal!==entry.ordinal,"JOURNAL_CORRUPT");
      head=nextHead(head,entry.meta,added);
      verifyHead(head,d.event.kind);
      events.push({...d.event,body});
    }
    requireJournal(offset===bodyRows.length,"JOURNAL_CORRUPT");
    const summary=replayFixtureLedger(approval,events);
    requireJournal(isDeepStrictEqual(head,expected),"PIN_MISMATCH");
    // All exact observed bytes retained and committed; no public AMS resolver or delivery claim yet.
    return {integrity:"PIN_MATCH",authority:"UNVERIFIED",head,summary,refs,...(includeRecords?{records:verifiedRecords,timeline:events.map(({kind,at,source,ordinal})=>({kind,at,source,ordinal}))}:{})};
  },false);} finally {db.close();}
}
