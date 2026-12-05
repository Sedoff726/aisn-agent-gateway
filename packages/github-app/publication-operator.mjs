// Owner-only CLI. Never print a key, token, private report or upstream body.
import {pathToFileURL} from 'node:url';
import {readAppPrivateKey,AppBoundaryError} from './auth.mjs';
import {readPrivateJson} from './review-workbench.mjs';
import {writeSession,validateOwnerReport} from './write-session.mjs';
import {createWriteSessionHttps,readDispatchJournal} from './write-session-https.mjs';
function operatorKey(path){
  const b=readAppPrivateKey(path);
  try{
    const s=b.toString('utf8').replace(/\n$/,'');
    if(!/^[a-f0-9]{64}$/.test(s))throw new AppBoundaryError('INVALID_OPERATOR_KEY');
    return s;
  }finally{b.fill(0);}
}
export async function main(args,{run,report=()=>{}}={}){
  const [command,...rest]=args;
  if(command==='--approve-read-journal'){
    if(rest.length!==6||rest[0]!=='--operator-key-file'||rest[2]!=='--base-commit'||rest[4]!=='--patch-sha256')throw new AppBoundaryError('USAGE');
    return readDispatchJournal({approved:true,operatorKey:operatorKey(rest[1]),baseCommit:rest[3],patchSha:rest[5],run});
  }
  const operation=command==='--approve-write-token-doctor'?'doctor':command==='--approve-one-draft'?'publish':null;
  if(!operation||rest.length!==(operation==='doctor'?6:14)||rest[0]!=='--app-id'||rest[2]!=='--installation-id'||rest[4]!=='--key-file')throw new AppBoundaryError('USAGE');
  const appId=rest[1],installationId=rest[3],keyFile=rest[5];
  if(!/^[1-9][0-9]{0,15}$/.test(appId)||!/^[1-9][0-9]{0,15}$/.test(installationId))throw new AppBoundaryError('USAGE');
  let extra={};
  if(operation==='publish'){
    if(rest[6]!=='--operator-key-file'||rest[8]!=='--review-file'||rest[10]!=='--review-sha256'||rest[12]!=='--plan-id')throw new AppBoundaryError('USAGE');
    const review=readPrivateJson(rest[9],16384);
    validateOwnerReport(review,rest[11]);
    extra={review,expectedReviewSha:rest[11],planId:rest[13],operatorKey:operatorKey(rest[7])};
  }
  const privateKey=readAppPrivateKey(keyFile);
  try{return await writeSession({approved:true,operation,appId,installationId,privateKey,...extra,transport:createWriteSessionHttps({approved:true,installationId,operation,run,report})});}
  finally{privateKey.fill(0);}
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{console.log(JSON.stringify(await main(process.argv.slice(2),{report:(op,status)=>console.error(op+': HTTP '+status)}),null,2));}
  catch(e){
    const code=e instanceof AppBoundaryError&&/^[A-Z_]+$/.test(e.message)?e.message:'PUBLICATION_OPERATOR_FAILED';
    console.error('STOP: '+code+'; no automatic retry. Inspect the durable journal after any uncertain attempt. An unrevoked temporary token may remain valid until expiry.');
    process.exitCode=1;
  }
}
