// Local-only catalog and validation. Does not select a provider or activate anything.
import base from '../../schema/mainnet-read/response.envelope.json' with {type:'json'};
import manifest from '../../manifests/capabilities.mainnet-local.json' with {type:'json'};
import portfolioInput from '../../schema/mainnet-local/portfolio.input.json' with {type:'json'};
import portfolioResult from '../../schema/mainnet-local/portfolio.result.json' with {type:'json'};
import historyInput from '../../schema/mainnet-local/history.input.json' with {type:'json'};
import historyResult from '../../schema/mainnet-local/history.result.json' with {type:'json'};
import networkInput from '../../schema/mainnet-local/network_status.input.json' with {type:'json'};
import networkResult from '../../schema/mainnet-local/network_status.result.json' with {type:'json'};
import batchInput from '../../schema/mainnet-local/batch_read.input.json' with {type:'json'};
import batchResult from '../../schema/mainnet-local/batch_read.result.json' with {type:'json'};
import statusInput from '../../schema/mainnet-local/transaction_status.input.json' with {type:'json'};
import statusResult from '../../schema/mainnet-local/transaction_status.result.json' with {type:'json'};
import simInput from '../../schema/mainnet-local/simulate.input.json' with {type:'json'};
import simResult from '../../schema/mainnet-local/simulate.result.json' with {type:'json'};
import {listMainnetReadTools,isMainnetReadDomainResponse} from './mainnet-read-contract.mjs';
import {mainnetShapeAccepts} from './mainnet-read-response.mjs';
import {preflightMainnetLocal,MN02_METHODS,MN02_CALLS} from '../sdk/dist/index.js';
import {portfolioMatches} from './mn02-portfolio.mjs';
import {readsMatches} from './mn02-reads.mjs';
import {simulateMatches} from './mn02-simulate.mjs';

export const MAINNET_LOCAL_INSTRUCTIONS='Local Solana Mainnet public observations through your configured HTTPS RPC. Explicit network=solana-mainnet. No signing, sending, custody, payments, arbitrary RPC or background telemetry. Simulation only if explicitly enabled; no submission. Provider may charge. Partial or unavailable data is not proof of absence.';
const specs=Object.freeze({
 portfolio:[portfolioInput,portfolioResult,portfolioMatches],
 history:[historyInput,historyResult,portfolioMatches],
 network_status:[networkInput,networkResult,readsMatches],
 batch_read:[batchInput,batchResult,readsMatches],
 transaction_status:[statusInput,statusResult,readsMatches],
 simulate:[simInput,simResult,simulateMatches],
});
function envelope(name,result){
 const shape=structuredClone(base);
 delete shape.$schema;delete shape.title;
 shape.properties.operation={const:name};
 shape.properties.evidence.properties.rpc_methods.items={enum:[...MN02_METHODS[name]]};
 shape.properties.evidence.properties.rpc_methods.maxItems=MN02_CALLS[name];
 shape.properties.usage.properties.rpc_calls.maximum=MN02_CALLS[name];
 shape.allOf=[{if:{properties:{status:{const:'error'}}},then:{properties:{result:{type:'null'},error:{type:'object'}}},
   else:{properties:{result,error:{type:'null'},evidence:{properties:{rpc_methods:{minItems:2}}},usage:{properties:{rpc_calls:{minimum:2}}}}}}];
 return shape;
}
function tool(name){
 const [input,result]=specs[name],m=manifest.capabilities.find(x=>x.name===name);
 return {name,description:m.description,inputSchema:structuredClone(input),outputSchema:envelope(name,structuredClone(result)),
 annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}};
}
export function mainnetLocalDiscovery({allowSimulation=false}={}){
 const x=structuredClone(manifest);x.capabilities=x.capabilities.filter(c=>c.name!=='simulate'||allowSimulation===true);return x;
}
export function listMainnetLocalTools({allowSimulation=false}={}){
 return [...listMainnetReadTools({surface:'local',mainnetLocal:true}),...Object.keys(specs).filter(n=>n!=='simulate'||allowSimulation===true).map(tool)];
}
export function isMainnetLocalRequest(name,args,{allowSimulation=false}={}){
 return preflightMainnetLocal(name,args,allowSimulation===true).ok;
}
export function isMainnetLocalDomainResponse(name,args,body,{allowSimulation=false}={}){
 try{
 const pre=preflightMainnetLocal(name,args,allowSimulation===true);
 if(name==='inspect'||name==='discover')return isMainnetReadDomainResponse(name,args,body,{mainnetLocal:true});
 if(!Object.hasOwn(specs,name)||!mainnetShapeAccepts(tool(name).outputSchema,body))return false;
 const e=body.evidence,n=e.rpc_methods.length,bad=body.status==='error',code=body.error?.code;
 if(n!==body.usage.rpc_calls||e.slots.length>Math.max(0,n-1)||n>MN02_CALLS[name])return false;
 if(!pre.ok)return bad&&code===pre.code&&n===0&&e.commitment===null&&e.slots.length===0;
 if(n===0)return bad&&e.commitment===null&&['INVALID_INPUT','NETWORK_FORBIDDEN','TIMEOUT','INTERNAL_ERROR'].includes(code);
 if(e.rpc_methods[0]!=='getGenesisHash'||e.rpc_methods.slice(1).includes('getGenesisHash'))return false;
 // Errors may interrupt only the exact prefix of each operation.
 const order=name==='portfolio'?['getGenesisHash','getBalance','getTokenAccountsByOwner','getTokenAccountsByOwner']:[...MN02_METHODS[name]];
 if(!e.rpc_methods.every((x,i)=>x===order[i]))return false;
 if(bad){
  if(n===1)return e.slots.length===0&&e.commitment===null&&['NETWORK_MISMATCH','RPC_UNAVAILABLE','RPC_RATE_LIMIT','TIMEOUT','RESPONSE_LIMIT','INTERNAL_ERROR'].includes(code);
  return e.commitment===(name==='transaction_status'?null:'confirmed')&&!['INVALID_INPUT','NETWORK_FORBIDDEN','NETWORK_MISMATCH'].includes(code);
 }
 return n===order.length&&e.commitment===(name==='transaction_status'?null:'confirmed')&&
   (body.status==='partial')===(body.warnings.length>0)&&specs[name][2](name,pre.request,body.result,e,body.warnings);
 }catch{return false;}
}
