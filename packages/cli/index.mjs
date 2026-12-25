#!/usr/bin/env node
import { DEVNET } from '../sdk/dist/index.js';
import { parseInputJson } from '../sdk/dist/rpc-json.js';
import { operations, listTools, localGateway, invoke } from '../transport/tools.mjs';
const usage = 'Usage: aisn protocol_info | inspect TARGET | discover ADDRESS | simulate BASE64 | build_self_test PAYER | verify_self_test SIGNATURE | prepare_feedback --stdin | <operation> --stdin | tools | --help\n--stdin reads a bounded JSON request; prefer it for serialized transactions.';
async function readInput() {
  let size=0;const parts=[];for await(const chunk of process.stdin){size+=chunk.length;if(size>16384) {process.stdin.destroy();return null;}parts.push(chunk);}
  try{return parseInputJson(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Buffer.concat(parts)));}catch{return null;}
}
async function main() {
  const [name,value,...rest]=process.argv.slice(2);
  if(name==='--help'||name==='help'||!name){console.log(usage);return;}
  if(name==='tools'&&value===undefined){console.log(JSON.stringify(listTools()));return;}
  if(!operations.includes(name)||rest.length||(name==='prepare_feedback'&&value!=='--stdin')||(value!=='--stdin'&&(name==='protocol_info'?value!==undefined:!value||value.startsWith('--')))){console.error(usage);process.exitCode=2;return;}
  const req=value==='--stdin'?await readInput():{schema_version:1,network:DEVNET,...(name==='protocol_info'?{}:name==='simulate'?{transaction_base64:value}:name==='build_self_test'?{fee_payer:value}:name==='verify_self_test'?{signature:value}:{target:value})};
  const result=await invoke(localGateway(),name,req);console.log(JSON.stringify(result));if(result.status==='error')process.exitCode=1;
}
main().catch(()=>{console.error('Invalid local configuration or unexpected CLI failure.');process.exitCode=2;});
