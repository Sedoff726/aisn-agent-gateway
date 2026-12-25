// Build-time, read-only offline provenance check (no dynamic module activation).
// --print prints values for independent owner review. Never rewrites pins.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import spec from '../manifests/capabilities.mainnet-read.json' with {type:'json'};
import {listMainnetReadTools} from '../packages/transport/mainnet-read-contract.mjs';
const paths=Object.freeze([
  'schema/mainnet-read/inspect.input.json','schema/mainnet-read/discover.input.json','schema/mainnet-read/response.envelope.json',
  'packages/transport/mainnet-read-contract.mjs','packages/transport/mainnet-read-response.mjs','packages/modules/mainnet-read/index.mjs',
]);
const sha=data=>createHash('sha256').update(data).digest('hex');
export function contractPins(){
  return {
    file_bytes_sha256:Object.fromEntries(paths.map(path=>[path,sha(readFileSync(new URL('../'+path,import.meta.url)))])),
    tool_arrays_compact_json_sha256:Object.fromEntries(['local','remote'].map(surface=>[surface,sha(JSON.stringify(listMainnetReadTools({surface})))])),
  };
}
export function checkContractPins(){
  assert.deepEqual(contractPins(),spec.contract_pins);
  assert.equal(spec.entrypoint.module,'packages/modules/mainnet-read/index.mjs');
  assert.equal(spec.entrypoint.factory,'createMainnetReadGateway');
  assert.equal(spec.network,'solana-mainnet');assert.equal(spec.profile,'public_read');assert.equal(spec.enabled_by_default,false);
  assert.deepEqual(spec.capabilities.map(c=>c.name),['inspect','discover']);
  assert.equal(spec.protected_authority,'NONE');
}
if(process.argv[1]&&pathToFileURL(resolve(process.argv[1])).href===import.meta.url){
  if(process.argv.length===3&&process.argv[2]==='--print')console.log(JSON.stringify(contractPins(),null,2));
  else if(process.argv.length===2){checkContractPins();console.log('PASS: offline Mainnet Read module, schema and tool-array pins (not deployment/qualification proof).');}
  else throw new Error('Usage: node scripts/check-mainnet-read-contract.mjs [--print]');
}
