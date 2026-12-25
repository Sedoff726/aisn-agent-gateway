// Operator CLI, deliberately not an MCP capability. Output is selected, never a dumped profile/error.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { addProfile,readProfile,changeProfile,listProfiles,resolveCredential } from './registry.mjs';
import { testConnection as boundedTest } from './transport.mjs';
const reject=code=>{throw new Error('LC01_'+code);};
function parseFlags(v,allowed){
  if(v.length%2) reject('INVALID_OPTIONS'); const flags=Object.create(null);
  for(let i=0;i<v.length;i+=2){
    if(!/^--[a-z-]+$/.test(v[i])||!allowed.includes(v[i].slice(2))||
      Object.hasOwn(flags,v[i].slice(2))||typeof v[i+1]!=='string'||v[i+1].startsWith('--'))reject('INVALID_OPTIONS');
    flags[v[i].slice(2)]=v[i+1];
  }return flags;
}
function session(input,err){
  if(!input.isTTY||!err.isTTY)reject('OPERATOR_TTY_REQUIRED');
  let hidden=false,ended=false;
  const output=new Writable({write(chunk,enc,cb){ if(!hidden)err.write(chunk,enc);cb(); }});
  const rl=createInterface({input,output,terminal:true,historySize:0});
  rl.on('close',()=>{ended=true;}); rl.on('SIGINT',()=>rl.close());
  async function ask(prompt,hide=false){
    if(ended)reject('INPUT_CANCELLED');
    hidden=hide; err.write(prompt);
    let cancel;
    try{return await new Promise((ok,no)=>{
      cancel=()=>no(new Error('LC01_INPUT_CANCELLED'));rl.once('close',cancel);rl.question('',ok);
    });}finally{rl.off('close',cancel);hidden=false;if(hide)err.write('\n');}
  }
  return {ask,close:()=>rl.close()};
}
const safeError=e=>e instanceof Error && /^LC01_[A-Z_]{1,60}$/.test(e.message)?e.message:'LC01_OPERATION_FAILED';
export async function runConnections(argv,{
  env=process.env,input=process.stdin,output=process.stdout,err=process.stderr,
  testConnection=(profile,{env})=>boundedTest({profile,resolveCredential:p=>resolveCredential(p,{env}),confirmed:true})
}={}) {
  let tty;const prompt=()=>tty??=session(input,err);
  const emit=o=>output.write(JSON.stringify(o)+'\n');
  try {
    const [verb,...args]=argv;
    if(verb==='list'&&args.length===0){emit({profiles:await listProfiles({env})});return 0;}
    if(verb==='add'){
      let f,secret;
      if(args.length) f=parseFlags(args,['alias','adapter','origin','path','network','auth','scope','source','version']);
      else {
        const {ask}=prompt();f={};
        f.alias=await ask('Local profile alias: ');
        f.adapter=(await ask('Service [solana-rpc-v1 / synthetic-read-v1] (solana-rpc-v1): '))||'solana-rpc-v1';
        f.network=(await ask('Network (solana-mainnet or synthetic-local, Enter for adapter default): '))||undefined;
        f.scope=(await ask('Permissions [read / read-simulate] (read): '))||'read';
        f.origin=await ask('Public HTTPS origin only (no token, path or query; hidden): ',true);
        f.path=(await ask('Public RPC path only (default /; hidden): ',true))||'/';
        f.auth=(await ask('Authentication [none / bearer / x-api-key / query-url] (none): '))||'none';
        if(f.auth!=='none'){
          f.source=(await ask('Credential source [secret-service / env]; no fallback: '))||'secret-service';
          if(f.source==='secret-service')secret=await ask('API credential (entire issued URL for query-url; hidden; never a wallet key): ',true);
        }
      }
      const p=await addProfile(f,{env,secret});
      emit({alias:p.alias,status:'configured',tested:false});return 0;
    }
    const [alias,...tail]=args;
    if(verb==='handle'&&args.length===1){const p=await readProfile(alias,{env,includeDisabled:true});
      if(!p.credentialRef)reject('NO_CREDENTIAL_HANDLE');
      emit({handle:p.credentialRef,operator_only:true});return 0;
    }
    if(verb==='use'&&args.length===1){const p=await readProfile(alias,{env});
      if(env.AISN_MAINNET_RPC_URL!==undefined||(env.AISN_CONNECTION_PROFILE!==undefined&&env.AISN_CONNECTION_PROFILE!==alias))reject('LEGACY_PROFILE_CONFLICT');
      emit({alias:p.alias,selection:'explicit_startup_required',instruction:'Pass --profile '+p.alias+' on the next local command. No global selection was written.'});return 0;
    }
    if(['remove','disable'].includes(verb)&&args.length===1){await changeProfile(alias,verb,{env});emit({alias,status:verb==='remove'?'removed':'disabled',host_secrets_deleted:false});return 0;}
    if(verb==='rotate'&&alias){
      const f=parseFlags(tail,['source','version']);const p=await readProfile(alias,{env,includeDisabled:true});let secret;
      if((f.source??p.source)==='secret-service'&&tail.length===0)secret=await prompt().ask('New API credential (hidden): ',true);
      const q=await changeProfile(alias,verb,{env,...f,secret});
      emit({alias:q.alias,status:'rotated',tested:false,old_host_secret_deleted:false});return 0;
    }
    if(verb==='test'&&alias&&(tail.length===0||(tail.length===1&&tail[0]==='--confirm-cost'))){
      if(env.AISN_MAINNET_RPC_URL!==undefined||(env.AISN_CONNECTION_PROFILE!==undefined&&env.AISN_CONNECTION_PROFILE!==alias))reject('LEGACY_PROFILE_CONFLICT');
      const p=await readProfile(alias,{env});
      err.write('Explicit probe: one HTTPS read; your provider may charge. No retries.\n');
      if(!tail.length && (!input.isTTY||!err.isTTY))reject('CONFIRM_COST_REQUIRED');
      if(!tail.length && await prompt().ask('Type TEST to authorize: ')!=='TEST')reject('CONFIRM_COST_REQUIRED');
      let proof;try{proof=await testConnection(p,{env});}catch{reject('PROBE_NOT_VERIFIED');}
      if(proof?.status!=='verified'||proof?.code!=='PROBE_MATCH')reject('PROBE_NOT_VERIFIED');
      emit({alias:p.alias,probe:'bounded_read_passed',provider_trust:'unverified'});return 0;
    }
    reject('USAGE');
  }catch(e){err.write(safeError(e)+'\n');return 1;}finally{tty?.close();}
}
