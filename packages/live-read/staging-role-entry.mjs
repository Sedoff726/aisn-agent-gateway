// Fixed subprocess roles. No key material in argv, IPC, logs or returned data.
// Same OS UID in this stage: process separation is not protected isolation.
import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { privateDirectory, privateFile } from '../broker/journal/storage-core.mjs';
import { ackStagingHead, separateDirectories } from './staging-holder.mjs';
import { requireAmsRoleBinding, AMS_ROLE_INPUT_MAX } from './ams-staging-admission.mjs';
import { internalJson } from '../broker/journal/primitives.mjs';
import { signStagingArtifact, publishStagingLatest } from './staging-checkpoint.mjs';
try {
  const chunks=[];let total=0;
  for await(const part of process.stdin){total+=part.length;if(total>AMS_ROLE_INPUT_MAX)throw Error('SIZE_LIMIT');chunks.push(part);}
  const request=internalJson(Buffer.concat(chunks),AMS_ROLE_INPUT_MAX);
  if(request.handoff===undefined&&total>16*1024)throw Error('SIZE_LIMIT');
  const mode=process.argv[2];let result;
  requireAmsRoleBinding(mode,request);
  if(mode==='ack')result={ack:ackStagingHead(request.holder,request.head,request.kind),pid:process.pid};
  else if(mode==='sign'){
    const {journal,holder,directory,keyDirectory}=request;
    separateDirectories(journal.directory,holder.directory,directory,keyDirectory);
    const file=join(privateDirectory(keyDirectory),'signer.pk8');if(!privateFile(file,256))throw Error('KEY_UNAVAILABLE');
    const bytes=readFileSync(file);let privateKey;try{privateKey=createPrivateKey({key:bytes,type:'pkcs8',format:'der'});}finally{bytes.fill(0);}
    result={...signStagingArtifact({journal,holder,directory,privateKey}),pid:process.pid};
  }else if(mode==='publish')result={...publishStagingLatest(request),pid:process.pid};
  else throw Error('ROLE_UNAVAILABLE');
  process.stdout.write(JSON.stringify(result)+'\n');
}catch{process.exitCode=2;}
