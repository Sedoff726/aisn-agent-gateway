import { parseInputJson } from '../sdk/dist/rpc-json.js';
import { localMainnetReadGateway } from '../transport/mainnet-read-local.mjs';
import { listMainnetReadTools } from '../transport/mainnet-read-contract.mjs';
const usage='Usage: aisn mainnet-read tools | inspect TARGET | discover ADDRESS | <inspect|discover> --stdin\nExplicit opt-in: AISN_MAINNET_READ_ENABLED=1 and operator-approved AISN_MAINNET_RPC_URL. No signing or submission.';
async function readInput(stream){
 let size=0;const parts=[];
 for await(const chunk of stream){size+=chunk.length;if(size>16384){stream.destroy();return null}parts.push(chunk)}
 try{return parseInputJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts)))}catch{return null}
}
export async function main(args=process.argv.slice(3),{env=process.env,stdin=process.stdin,stdout=console.log,stderr=console.error,fetcher}={}){
 const [op,value,...rest]=args;
 if(!op||op==='--help'||op==='help'){stdout(usage);return 0}
 if(op==='tools'&&value===undefined){stdout(JSON.stringify(listMainnetReadTools({surface:'local'})));return 0}
 if(!['inspect','discover'].includes(op)||rest.length||typeof value!=='string'||(value.startsWith('--')&&value!=='--stdin')){stderr(usage);return 2}
 const request=value==='--stdin'?await readInput(stdin):{schema_version:1,network:'solana-mainnet',target:value};
 if(!request||request.network!=='solana-mainnet'){stderr('Expected explicit solana-mainnet input.');return 2}
 let gateway;
 try{gateway=localMainnetReadGateway({env,fetcher})}catch(e){stderr(['MAINNET_READ_DISABLED','MAINNET_RPC_NOT_CONFIGURED'].includes(e?.message)?e.message:'INVALID_MAINNET_RPC_CONFIGURATION');return 2}
 try{const r=await gateway.run(op,request);stdout(JSON.stringify(r));return r.status==='error'?1:0}catch{stderr('MAINNET_READ_FAILED');return 2}
}
