// Developer smoke runner; production CLI/MCP are WP02.
import { Gateway, DEVNET } from '../sdk/dist/index.js';
const [operation, value, ...rest] = process.argv.slice(2);
if(rest.length||!['protocol_info','inspect','discover','simulate'].includes(operation)|| (operation==='protocol_info' ? value!==undefined : !value)){
 console.error('Usage: node packages/cli/smoke.mjs protocol_info | inspect ADDRESS_OR_SIGNATURE | discover ADDRESS | simulate BASE64'); process.exitCode=2;
}else{
 try {
 const gateway=new Gateway(process.env.AISN_RPC_URL?{rpcUrl:process.env.AISN_RPC_URL}:{});
 const request={schema_version:1,network:DEVNET,...(operation==='protocol_info'?{}:operation==='simulate'?{transaction_base64:value}:{target:value})};
 const result=await gateway.run(operation,request);console.log(JSON.stringify(result));if(result.status==='error')process.exitCode=1;
 }catch{console.error('Invalid local configuration or unexpected runner error.');process.exitCode=2;}
}
