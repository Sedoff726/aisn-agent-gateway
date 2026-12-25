// Stand-in line transport, NOT MCP. The independent native cases use the actual SDK instead.
// The production launcher, tty, registry, lease, surface, SDK read and transport are real.
import {createInterface} from 'node:readline';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {addProfile,changeProfile} from '../../../packages/local-connections/registry.mjs';
import {runOperatorSession} from '../../../packages/local-connections/operator-launcher.mjs';
import {event,scenario,origin,path,auth,getStoredCredential} from './mock-provider.mjs';
const env={...process.env},args=process.argv.slice(2);
let old,profileFile;
if(scenario.startsWith('profile')){
 const p=await addProfile({alias:'saved',origin,path,auth,source:'env'},{env});
 await addProfile({alias:'unrelated',origin:'https://unrelated.invalid',path:'/read',auth:'none'},{env});
 if(scenario==='profile-disabled')await changeProfile('saved','disable',{env});
 profileFile=join(env.AISN_CONNECTIONS_DIR,'profiles.v1.json');old=await readFile(profileFile);
 // A synthetic host environment object, not process.env or a child environment.
 Object.defineProperty(env,p.credentialRef,{enumerable:false,get(){const v=getStoredCredential();return scenario==='profile-missing'?undefined:v;}});
}
if(scenario==='ambiguous')env.AISN_MAINNET_RPC_URL='https://other.invalid';
let held=null;
const result=await runOperatorSession(args,{env,fetcher:globalThis.fetch,
 serve:async(surface,{input,output})=>{
  held=surface;
  const rl=createInterface({input,terminal:false});
  rl.on('line',async line=>{
   let answer;
   try{
    const msg=JSON.parse(line);
    if(msg.op==='list')answer={names:surface.tools().map(t=>t.name)};
    else if(msg.op==='call'){
     if(!surface.has(msg.name))throw Error();
     const r=await surface.run(msg.name,msg.args);
     answer={ok:r.status!=='error',amount:r.result?.lamports};
    }else throw Error();
   }catch{answer={denied:true};}
   output.write(JSON.stringify(answer)+'\n');
  });
  return {close(){event('server-closed');rl.close();}};
 }});
let closed=false;
if(held){try{held.tools();}catch{closed=true;}}
event('done',{code:result,held:!!held,closed,stable:!profileFile||old.equals(await readFile(profileFile))});
process.exitCode=result;
