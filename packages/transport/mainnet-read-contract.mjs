// Separate, pure, explicit opt-in catalog. No environment reads, SDK/Worker
// construction, dynamic modules or global expansion of the Devnet schemas.
import inspect from '../../schema/mainnet-read/inspect.input.json' with {type:'json'};
import discover from '../../schema/mainnet-read/discover.input.json' with {type:'json'};
import envelope from '../../schema/mainnet-read/response.envelope.json' with {type:'json'};
import manifest from '../../manifests/capabilities.mainnet-read.json' with {type:'json'};
import {mainnetDomainMatches} from './mainnet-read-response.mjs';
import {preflightMainnetRead} from '../sdk/dist/index.js';

export const MAINNET_READ_OPERATIONS = Object.freeze(manifest.capabilities.map(c=>c.name));
export const MAINNET_READ_INSTRUCTIONS = 'Solana Mainnet public reads only. Specify network="solana-mainnet". Inspect a public account or transaction, or discover one executable program. Identifiers go to the configured provider, and on hosted routes also the Gateway. No signing, sending, simulation, funding or wallet. Partial or unavailable data is not proof of absence.';
const inputs={inspect,discover};
const descriptions={
  inspect:'Read compact account or transaction evidence from Solana Mainnet. Provider history may be incomplete.',
  discover:'Read loader, upgrade authority and IDL status for one executable Solana Mainnet program; not a program search.',
};
export const MAINNET_READ_GATE_CODES = Object.freeze([
  'RPC_DISABLED','NETWORK_FORBIDDEN','NOT_FOUND','QUOTA_EXHAUSTED','QUOTA_UNAVAILABLE','RPC_UNAVAILABLE',
]);
const gate = {type:'object',additionalProperties:false,required:['schema_version','status','error'],properties:{
  schema_version:{const:1},status:{const:'error'},error:{type:'object',additionalProperties:false,required:['code'],
    properties:{code:{enum:[...MAINNET_READ_GATE_CODES]}}}
}};
// Use the very same domain preflight as the SDK/worker, after bounded raw decoding.
// JSON Schema describes the lexical form; address/signature widths require base58 decoding.
export function isMainnetReadRequest(name,input){return preflightMainnetRead(name,input).ok;}
export function mainnetReadDiscovery(){return structuredClone(manifest);}
export function listMainnetReadTools({surface='local',mainnetLocal=false}={}) {
  if(surface!=='local'&&surface!=='remote')throw new Error('Unknown Mainnet Read catalog surface');
  return MAINNET_READ_OPERATIONS.map(name=>{
    const inputSchema=structuredClone(inputs[name]);
    inputSchema.properties.target.description=name==='discover'?'Public base58 executable Mainnet program address.':'Public base58 Mainnet address or transaction signature.';
    if(name==='inspect'){
      inputSchema.properties.target_type.description='Use auto unless the identifier kind is known.';
      inputSchema.properties.detail.description='Only compact output is supported.';
    }
    const domain=structuredClone(envelope);
    delete domain.$schema; delete domain.title;
    domain.properties.operation={const:name};
    // V1 is an explicitly local capability. Default and hosted catalog bytes stay frozen.
    if(mainnetLocal===true&&surface==='local'&&name==='inspect'){
      const [account,tx]=domain.allOf[0].else.properties.result.anyOf;
      const nullableU32={type:['integer','null'],minimum:0,maximum:4294967295};
      tx.properties.version.enum.push(1);
      tx.properties.transaction_config={type:'object',additionalProperties:false,
        properties:{priority_fee_lamports:{anyOf:[structuredClone(account.properties.lamports),{type:'null'}]},
          compute_unit_limit:nullableU32,loaded_accounts_data_size_limit:nullableU32,
          heap_size:{type:['integer','null'],minimum:32768,maximum:262144}},
        required:['priority_fee_lamports','compute_unit_limit','loaded_accounts_data_size_limit','heap_size']};
      tx.allOf.push({if:{properties:{version:{const:1}}},then:{required:['transaction_config'],
        properties:{accounts:{minItems:1,maxItems:64,items:{properties:{source:{const:'transaction'}}}},instructions:{maxItems:64}}},
        else:{properties:{transaction_config:false}}});
    }
    if(name==='discover'){
      const account=domain.allOf[0].else.properties.result.anyOf[0];
      account.properties.type={const:'program'};
      account.allOf=account.allOf.slice(0,1);
      domain.allOf[0].else.properties.result=account;
    }
    return {name,description:descriptions[name]+(surface==='remote'?' Public identifiers cross HTTPS to the Mainnet Read Gateway and its operator-configured RPC.':' Public identifiers reach the configured Mainnet RPC.'),
      inputSchema,outputSchema:surface==='remote'?{type:'object',anyOf:[domain,structuredClone(gate)]}:domain,
      annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}};
  });
}

// Independent of the transport, with the same shape AND semantic gate embedded in Lite.
export function isMainnetReadDomainResponse(name,args,body,{mainnetLocal=false}={}){
  if(!MAINNET_READ_OPERATIONS.includes(name))return false;
  const shape=listMainnetReadTools({mainnetLocal}).find(t=>t.name===name).outputSchema;
  const pre=preflightMainnetRead(name,args);
  if(!pre.ok && (body?.error?.code!==pre.code || body?.usage?.rpc_calls!==0))return false;
  return mainnetDomainMatches(shape,name,pre.ok?pre.target:null,body);
}
