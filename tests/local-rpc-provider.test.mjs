import test from 'node:test';
import assert from 'node:assert/strict';
import {localGateway,invoke} from '../packages/transport/tools.mjs';
import {DEVNET,GENESIS} from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';
test('agent-owned local provider stays local, validates Devnet and never calls AISN cloud',async()=>{
  const old=process.env.AISN_RPC_URL,original=globalThis.fetch;
  const endpoint='https://owned-provider.invalid/devnet?token=fixture-agent-secret';
  try{
    process.env.AISN_RPC_URL=endpoint;
    const mock=f.mock({getAccountInfo:f.account(f.system)});
    globalThis.fetch=mock.fetcher;
    const result=await invoke(localGateway(),'inspect',{schema_version:1,network:DEVNET,target:f.address});
    assert.equal(result.status,'ok');assert.deepEqual(mock.calls.map(c=>c.url),[endpoint,endpoint]);
    assert.ok(!JSON.stringify(result).includes('fixture-agent-secret'));
    const bad=f.mock({getGenesisHash:'wrong'});globalThis.fetch=bad.fetcher;
    const denied=await invoke(localGateway(),'inspect',{schema_version:1,network:DEVNET,target:f.address});
    assert.equal(denied.error.code,'NETWORK_MISMATCH');assert.deepEqual(bad.calls.map(c=>c.method),['getGenesisHash']);
  }finally{globalThis.fetch=original;if(old===undefined)delete process.env.AISN_RPC_URL;else process.env.AISN_RPC_URL=old;}
});
