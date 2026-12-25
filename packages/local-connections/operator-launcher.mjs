// Private trusted-host entry. No registry writes, child credentials, socket
// listener or default MCP registration. Never invoke from a model-owned shell.
import {PassThrough} from 'node:stream';
import {fstatSync} from 'node:fs';
import {createLocalLeaseAuthority,createRegisteredLeaseAuthority} from './lease.mjs';
import {createEphemeralSource} from './ephemeral-source.mjs';
import {separateProtocolPipes,openOperatorTerminal} from './operator-terminal.mjs';

const deny=()=>{throw Error('AC05_OPERATOR_DENIED');};
function argsOf(argv){
  const flags=new Map(),valued=['--profile','--origin','--path','--auth','--ops','--calls','--ttl-ms'];
  if(!Array.isArray(argv)||argv.length>16)deny();
  for(let i=0;i<argv.length;i++){
    const f=argv[i];
    if(flags.has(f))deny();
    if(f==='--temporary'){flags.set(f,true);continue;}
    if(!valued.includes(f)||typeof argv[i+1]!=='string'||!argv[i+1]||argv[i+1].startsWith('--'))deny();
    flags.set(f,argv[++i]);
  }
  const int=(k,byDefault,max)=>{
    if(!flags.has(k))return byDefault;
    const s=flags.get(k),n=Number(s);
    if(!/^[1-9][0-9]{0,6}$/.test(s)||n>max)deny();
    return n;
  };
  const ops=(flags.get('--ops')??'inspect').split(',');
  if(ops.length>8||new Set(ops).size!==ops.length||ops.some(s=>![
    'inspect','discover','portfolio','history','network_status','batch_read','transaction_status','simulate',
  ].includes(s)))deny();
  const mode=flags.has('--temporary')?'TEMPORARY':'SESSION';
  const base={mode,operations:ops,purpose:ops.includes('simulate')?'unsigned-simulation':'public-chain-read',
    ttlMs:int('--ttl-ms',120000,mode==='SESSION'?300000:3600000),callLimit:int('--calls',4,64)};
  if(flags.has('--profile')){
    if(['--origin','--path','--auth'].some(k=>flags.has(k)))deny();
    return {...base,profileAlias:flags.get('--profile')};
  }
  if(!['--origin','--path','--auth'].every(k=>flags.has(k)))deny();
  return {...base,config:{origin:flags.get('--origin'),path:flags.get('--path'),auth:flags.get('--auth'),
    scope:ops.includes('simulate')?'read-simulate':'read'}};
}

// serve is the trusted installed Full/Lite transport adapter, not a model/tool
// input. It must return a closable server handle once initialized, and honor the
// passed abort signal. A local harness may inject an in-process synthetic fetch.
export async function runOperatorSession(argv,{input=process.stdin,output=process.stdout,err=process.stderr,
  env=process.env,fetcher,serve}={}){
  const controller=new AbortController(),{signal}=controller;
  const ctx=Object.freeze({subject:Object.freeze({}),session:Object.freeze({})});
  let terminal,source,authority,grant,server,ready=false,ending=2,timer,grantedSignal,bridge;
  const remove=[],buffered=[];let size=0;
  let wake;const ended=new Promise(r=>{wake=r;});
  const on=(em,event,fn)=>{em.on(event,fn);remove.push(()=>em.off(event,fn));};
  const closeGrant=()=>{if(grant){try{authority.close(grant);}catch{}}};
  const stop=(code=2)=>{
    if(signal.aborted)return;
    ending=code;controller.abort();closeGrant();source?.close();terminal?.close();
    wake();
  };
  const stopped=()=>{if(signal.aborted)deny();};
  const closeServer=async s=>{
    if(!s)return;
    let deadline;
    try{await Promise.race([Promise.resolve().then(()=>s.close()),new Promise((_,reject)=>{
      deadline=setTimeout(()=>reject(Error('AC05_OPERATOR_CLOSE_TIMEOUT')),1000);
    })]);}finally{clearTimeout(deadline);}
  };
  const write=s=>{
    try{
      if(!err||err===output||err.destroyed)return;
      if(Number.isInteger(err.fd)&&Number.isInteger(output.fd)){
        const a=fstatSync(err.fd,{bigint:true}),b=fstatSync(output.fd,{bigint:true});
        if(a.dev===b.dev&&a.ino===b.ino)return; // e.g. 2>&1: preserve protocol frames
      }
      err.write(s);
    }catch{}
  };
  const race=async promise=>{
    const v=await Promise.race([promise,ended.then(()=>{deny();})]);stopped();return v;
  };
  try{
    const opts=argsOf(argv);
    if(typeof serve!=='function')deny();
    separateProtocolPipes(input,output);
    if(input.destroyed||input.readableEnded||output.destroyed||output.writableEnded)deny();
    // Bound a host that eagerly writes its initialize frame during approval.
    // Never consult those bytes for answers or let them reach a server pre-grant.
    const retain=b=>{
      if(!Buffer.isBuffer(b)||size+b.length>16385){stop();return;}
      buffered.push(b);size+=b.length;
    };
    on(input,'error',()=>stop());on(output,'error',()=>stop());
    on(input,'end',()=>stop(ready?0:2));on(input,'close',()=>stop(ready?0:2));
    on(output,'close',()=>stop(ready?0:2));on(output,'finish',()=>stop(ready?0:2));
    for(const sig of ['SIGINT','SIGTERM','SIGHUP','disconnect','exit'])on(process,sig,()=>stop());
    on(input,'data',retain);input.resume();
    timer=setTimeout(()=>stop(),Math.min(opts.ttlMs,60000));
    if(opts.config)source=createEphemeralSource(opts.config);
    const confirmGrant=async summary=>{
      stopped();terminal=openOperatorTerminal(signal);
      try{
        if(!await terminal.approve(summary))return null;
        stopped();
        if(source&&summary.auth!=='none'){
          let credential;
          try{credential=await terminal.key();stopped();source.provideSecret(credential);}
          finally{credential=undefined;}
        }
        stopped();return summary;
      }finally{terminal.close();terminal=null;}
    };
    const shared={env,readContext:()=>signal.aborted?null:ctx,confirmGrant,...(fetcher?{fetcher}:{})};
    authority=source?createLocalLeaseAuthority({...shared,binding:source.binding,readBinding:source.readBinding,resolveBound:source.resolveBound}):
      await race(createRegisteredLeaseAuthority({...shared,profileAlias:opts.profileAlias}));
    stopped();
    const {config,profileAlias,...request}=opts;
    const issuance=authority.issue({...ctx,...request}).then(h=>{
      if(signal.aborted){authority.close(h);deny();}grant=h;return h;
    });
    await race(issuance);
    const surface=authority.open(grant,ctx);
    grantedSignal=authority.closedSignal(grant);
    if(grantedSignal.aborted)deny();
    grantedSignal.addEventListener('abort',onRevoked,{once:true});
    clearTimeout(timer);timer=setTimeout(()=>stop(),opts.ttlMs);
    input.pause();input.off('data',retain);
    bridge=new PassThrough();on(bridge,'error',()=>stop());
    for(const b of buffered)bridge.write(b);buffered.length=0;
    input.pipe(bridge);
    const started=Promise.resolve(serve(surface,{input:bridge,output,signal,onInvalid:()=>stop()})).then(async s=>{
      if(typeof s?.close!=='function')deny();
      if(signal.aborted){await closeServer(s);deny();}
      server=s;
    });
    await race(started);
    ready=true;write('Session ready.\n');
    await ended;
  }catch{stop();ending=2;}
  finally{
    stop(ending);clearTimeout(timer);
    grantedSignal?.removeEventListener('abort',onRevoked);
    for(const cleanup of remove.reverse())cleanup();
    if(bridge){input.unpipe(bridge);bridge.destroy();}
    input.pause();buffered.length=0;
    try{await closeServer(server);}catch{ending=2;}
    if(ending!==0)write('Operator session unavailable.\n');
  }
  return ending;
  function onRevoked(){stop();}
}
