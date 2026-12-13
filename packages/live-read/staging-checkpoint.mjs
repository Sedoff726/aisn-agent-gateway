// Host-only M09 staging checkpoint. Not an AMS VERDICT, source authority,
// proof of chain state or permission to dispatch a production operation.
import { createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual as same } from 'node:util';
import { privateDirectory, privateFile } from '../broker/journal/storage-core.mjs';
import { digest, jsonBytes, internalJson, requireJournal as check, MAX_CHECKPOINT_BYTES } from '../broker/journal/primitives.mjs';
import { publishImmutable, publicKeyFrom } from '../broker/collector/fixture-holdout.mjs';
import { readStagingHolder, separateDirectories, exact, hash } from './staging-holder.mjs';
import { assessStagedSystemCapture } from './independent-assessment.mjs';

const FORMAT='AISN-M09-STAGING-SEMANTIC-CHECKPOINT-v2';
const signatureInput=payload=>Buffer.concat([Buffer.from(FORMAT+'\0'),payload]);
const failed=e=>({authority:'UNVERIFIED',checkpoint_state:e?.code==='CHECKPOINT_STALE'?'STALE':'UNKNOWN',live_execution:'NOT_RUN',protected_qualification:'NOT_RUN',
  code:typeof e?.code==='string'&&/^[A-Z_]{1,60}$(?![\s\S])/.test(e.code)?e.code:'CHECKPOINT_UNAVAILABLE'});
function b64(x,max){
  check(typeof x==='string'&&x.length<=Math.ceil(max/3)*4,'CHECKPOINT_CORRUPT');const b=Buffer.from(x,'base64');
  check(b.length<=max&&b.toString('base64')===x,'CHECKPOINT_CORRUPT');return b;
}
function readArtifact(directory,id,public_key){
  check(hash(id),'EXPECTED_PIN_REQUIRED');const path=join(privateDirectory(directory),id+'.checkpoint');
  check(privateFile(path,MAX_CHECKPOINT_BYTES),'CHECKPOINT_UNAVAILABLE');const artifact=readFileSync(path);
  check(digest(artifact)===id,'CHECKPOINT_CORRUPT');const envelope=internalJson(artifact,MAX_CHECKPOINT_BYTES,'CHECKPOINT_CORRUPT');
  check(exact(envelope,['payload','signature']),'CHECKPOINT_CORRUPT');const payload=b64(envelope.payload,8192),signature=b64(envelope.signature,64);
  check(signature.length===64&&verify(null,signatureInput(payload),publicKeyFrom(public_key),signature),'CHECKPOINT_SIGNATURE_INVALID');
  const statement=internalJson(payload,8192,'CHECKPOINT_CORRUPT');
  check(exact(statement,['format','signer_key_sha256','start_sha256','history_sha256','head','result_sha256','assessment_sha256','staging_semantics','authority','live_execution','protected_qualification'])&&
    statement.format===FORMAT&&statement.signer_key_sha256===digest(Buffer.from(public_key,'base64'))&&hash(statement.start_sha256)&&hash(statement.history_sha256)&&hash(statement.result_sha256)&&hash(statement.assessment_sha256)&&
    statement.staging_semantics==='MATCH'&&statement.authority==='UNVERIFIED'&&statement.live_execution==='NOT_RUN'&&statement.protected_qualification==='NOT_RUN','CHECKPOINT_CORRUPT');
  return statement;
}
function assessmentFor(journal,holder,state) {
  check(same(journal.start,holder.start)&&same(journal.registry,holder.start.registry),'START_MISMATCH');
  check(state.history.map(r=>r.kind).join(',')==='REGISTER,RESERVE,HTTP,RESERVE,HTTP,TERMINAL','JOURNAL_UNFINISHED');
  const head=state.history.at(-1).head;
  const assessed=assessStagedSystemCapture({...journal,expected:head,expectedHistory:state.history});
  check(assessed.staging_semantics==='MATCH'&&assessed.authority==='UNVERIFIED'&&assessed.verdict==='UNKNOWN'&&assessed.semantic_outcome==='UNKNOWN'&&assessed.finite_predicates.projection==='MATCH'&&same(assessed.head,head)&&hash(assessed.result_sha256),'SEMANTICS_MISMATCH');
  const statement={format:FORMAT,signer_key_sha256:digest(Buffer.from(state.manifest.public_key,'base64')),start_sha256:state.manifest.identity.start_digest,
    history_sha256:digest(jsonBytes(state.history)),head,result_sha256:assessed.result_sha256,assessment_sha256:digest(jsonBytes(assessed)),staging_semantics:'MATCH',authority:'UNVERIFIED',live_execution:'NOT_RUN',protected_qualification:'NOT_RUN'};
  return {statement,assessment_sha256:statement.assessment_sha256};
}
function statementFor(journal,holder,state){return assessmentFor(journal,holder,state).statement;}
export function prepareStagingAssessment({journal,holder}){
  separateDirectories(journal.directory,holder.directory);
  const state=readStagingHolder(holder);check(!state.latest,'HOLDOUT_CONFLICT');
  return assessmentFor(journal,holder,state);
}
const outcome=(status,id,statement)=>({authority:'UNVERIFIED',integrity:status==='CURRENT'?'PIN_MATCH':'SEALED',checkpoint_state:status,id,
  head:statement.head,result_sha256:statement.result_sha256,staging_semantics:'MATCH',live_execution:'NOT_RUN',protected_qualification:'NOT_RUN'});
// Signing and publication are distinct. No signer-controlled CURRENT marker.
// Invoke only in the trusted signer role with its own private key.
export function signStagingArtifact({journal,holder,directory,privateKey,beforeSeal}) {
  try {
    separateDirectories(journal.directory,holder.directory,directory);const state=readStagingHolder(holder);
    check(!state.latest&&readdirSync(directory).length===0,'HOLDOUT_CONFLICT');
    check(privateKey?.asymmetricKeyType==='ed25519'&&privateKey.type==='private','CHECKPOINT_KEY_INVALID');
    check(createPublicKey(privateKey).export({format:'der',type:'spki'}).toString('base64')===state.manifest.public_key,'CHECKPOINT_KEY_INVALID');
    const {statement,assessment_sha256}=assessmentFor(journal,holder,state),payload=jsonBytes(statement);
    if(beforeSeal!==undefined)check(typeof beforeSeal==='function'&&beforeSeal({statement,assessment_sha256})===true,'INSTANCE_SEAL_DENIED');
    const artifact=jsonBytes({payload:payload.toString('base64'),signature:sign(null,signatureInput(payload),privateKey).toString('base64')});
    const id=digest(artifact);publishImmutable(directory,id+'.checkpoint',artifact);
    check(same(readArtifact(directory,id,state.manifest.public_key),statement),'CHECKPOINT_DATA_MISMATCH');
    return outcome('UNKNOWN',id,statement);
  }catch(e){return failed(e);}
}
// Holder has no private key. It independently checks the exact history, bytes,
// semantic projection and signature before publishing a one-shot latest pin.
export function publishStagingLatest({journal,holder,directory,id}) {
  try {
    separateDirectories(journal.directory,holder.directory,directory);const state=readStagingHolder(holder);
    check(!state.latest,'HOLDOUT_CONFLICT');const statement=statementFor(journal,holder,state);
    check(same(readArtifact(directory,id,state.manifest.public_key),statement),'CHECKPOINT_DATA_MISMATCH');
    const fresh=readStagingHolder(holder);check(!fresh.latest&&same(fresh.history,state.history)&&same(fresh.manifest,state.manifest),'HOLDOUT_CONFLICT');
    publishImmutable(holder.directory,'latest.json',jsonBytes({id,head:statement.head}));return outcome('CURRENT',id,statement);
  }catch(e){return failed(e);}
}
export function resolveStagingCheckpoint({journal,holder,directory,expectedId}) {
  try {
    check(hash(expectedId),'EXPECTED_PIN_REQUIRED');separateDirectories(journal.directory,holder.directory,directory);
    const state=readStagingHolder(holder);check(state.latest,'HOLDOUT_UNAVAILABLE');check(state.latest.id===expectedId,'CHECKPOINT_STALE');
    const statement=statementFor(journal,holder,state);
    check(same(state.latest.head,statement.head)&&same(readArtifact(directory,expectedId,state.manifest.public_key),statement),'CHECKPOINT_DATA_MISMATCH');
    return outcome('CURRENT',expectedId,statement);
  }catch(e){return failed(e);}
}
