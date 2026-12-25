// Human-run, discovery-only peer. Never feed an agent terminal to this program.
// Optional companion, not part of the one-file Mainnet Lite runtime.
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';

const [surface,...args]=process.argv.slice(2);
const entries=new Map([['full','../aisn'],['lite','../clients/aisn-mainnet-local.mjs'],['standalone','./aisn-mainnet-local.mjs']]);
if(!entries.has(surface)||!args.length||!process.stdin.isTTY||!process.stderr.isTTY||
   process.env.AISN_CONNECTION_PROFILE!==undefined||process.env.AISN_MAINNET_RPC_URL!==undefined){
  console.error('Use a private foreground terminal, one explicit route and no legacy selectors. Usage: node ac05-operator-list.mjs full|lite|standalone <public session options>');
  process.exitCode=2;
}else{
  const path=fileURLToPath(new URL(entries.get(surface),import.meta.url));
  // Discovery does not resolve a stored credential or call the provider. Pass
  // no provider env, NODE_OPTIONS, agent environment, inherited FDs or keys.
  const env={};
  for(const name of ['HOME','AISN_CONNECTIONS_DIR'])if(Object.hasOwn(process.env,name))env[name]=process.env[name];
  const child=spawn(process.execPath,[path,'connections','session',...args],{env,stdio:['pipe','pipe','inherit']});
  let failed=false,phase=0,toolCount=0;
  const fail=()=>{failed=true;child.stdin.destroy();child.kill('SIGTERM');};
  const timer=setTimeout(fail,180000);
  const closed=new Promise(resolve=>{
    child.once('error',()=>{failed=true;});
    child.once('close',(code,signal)=>resolve(code===0&&!signal));
  });
  const reader=createInterface({input:child.stdout,crlfDelay:Infinity});
  const send=(obj)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...obj})+'\n');
  child.stdin.on('error',fail);child.stdout.on('error',fail);
  try{
    send({id:1,method:'initialize',params:{protocolVersion:'2025-11-25',clientInfo:{name:'aisn-operator-list',version:'1'},capabilities:{}}});
    for await(const line of reader){
      const o=JSON.parse(line);
      if(o.jsonrpc!=='2.0'||o.error)throw Error();
      if(o.id===1&&phase===0&&o.result?.protocolVersion==='2025-11-25'){
        phase=1;send({method:'notifications/initialized'});send({id:2,method:'tools/list',params:{}});
      }else if(o.id===2&&phase===1&&Array.isArray(o.result?.tools)&&o.result.tools.length>0){
        toolCount=o.result.tools.length;phase=2;child.stdin.end(); // EOF closes this grant.
      }else throw Error();
    }
  }catch{fail();}finally{reader.close();}
  const ok=await closed;clearTimeout(timer);
  if(!ok||failed||phase!==2){console.error('No completed operator discovery. No provider or fallback request was made by this peer.');process.exitCode=2;}
  else console.log('Scoped catalog: '+toolCount+' tool(s). Protocol closed; no tool call or provider request issued.');
}
