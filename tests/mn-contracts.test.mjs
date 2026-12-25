import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/server/validators/ajv';
import {listTools} from '../packages/transport/core.mjs';
import {MAINNET_READ_OPERATIONS,MAINNET_READ_GATE_CODES,mainnetReadDiscovery,isMainnetReadRequest,listMainnetReadTools} from '../packages/transport/mainnet-read-contract.mjs';
import manifest from '../manifests/capabilities.mainnet-read.json' with {type:'json'};
const json=path=>JSON.parse(readFileSync(new URL(path,import.meta.url)));
const ajv=new AjvJsonSchemaValidator(), check=s=>{const validate=ajv.getValidator(s);return v=>validate(v).valid;};
const address='11111111111111111111111111111111';
const good={network:'solana-mainnet',schema_version:1,target:address};
test('separate read catalog agrees with manifest; remains absent from the default catalog',()=>{
  assert.equal(manifest.enabled_by_default,false);assert.equal(manifest.simulation,false);
  assert.deepEqual(MAINNET_READ_OPERATIONS,['inspect','discover']);
  assert.deepEqual(mainnetReadDiscovery().capabilities.map(c=>c.name),MAINNET_READ_OPERATIONS);
  for(const surface of ['local','remote']){
    const legacy=listTools({surface});assert.equal(legacy.length,7);
    for(const t of legacy)assert.equal(t.inputSchema.properties.network.const,'solana-devnet');
    const tools=listMainnetReadTools({surface});
    for(const c of manifest.capabilities){
      const t=tools.find(t=>t.name===c.name);
      const canonical=json('../'+c.input_schema);
      for(const [k,p] of Object.entries(t.inputSchema.properties)){const {description,...shape}=p;assert.deepEqual(shape,canonical.properties[k]);}
      const domain=surface==='remote'?t.outputSchema.anyOf[0]:t.outputSchema;
      assert.deepEqual(domain.properties.network,{const:'solana-mainnet'});
      assert.equal(t.annotations.readOnlyHint,true);assert.equal(t.annotations.destructiveHint,false);
    }
    tools[0].inputSchema.properties.network.const='devnet';assert.equal(listMainnetReadTools({surface})[0].inputSchema.properties.network.const,'solana-mainnet');
  }
  const d=mainnetReadDiscovery();d.capabilities.length=0;assert.equal(mainnetReadDiscovery().capabilities.length,2);
  assert.throws(()=>listMainnetReadTools({surface:'stage'}));
});
test('schema and shared preflight agree on basic shape; decoded widths enforce additional domain constraints',()=>{
  for(const {name,inputSchema} of listMainnetReadTools()){
    const valid=check(inputSchema);
    for(const v of [good,{...good,network:'solana-devnet'},{...good,network:null},{...good,network:undefined},
      {target:address,schema_version:1},{...good,schema_version:2},{...good,target:'0'},{...good,target:'1'.repeat(89)},
      {...good,detail:'compact'},{...good,detail:'full'},{...good,target_type:'auto'},{...good,target_type:'all'},
      {...good,provider:'external'},{...good,rpcUrl:'local'},{...good,transaction_base64:'AA=='},
      {...good,commitment:'finalized'},[],null,{},''])assert.equal(isMainnetReadRequest(name,v),valid(v),name+' '+JSON.stringify(v));
  }
  for(const {name,inputSchema} of listMainnetReadTools()){
    const wrongWidth={...good,target:'1'.repeat(44)};
    assert.equal(check(inputSchema)(wrongWidth),true);assert.equal(isMainnetReadRequest(name,wrongWidth),false);
  }
  for(const name of ['simulate','build_self_test','prepare_feedback','constructor','__proto__'])assert.equal(isMainnetReadRequest(name,good),false);
  assert.equal(isMainnetReadRequest('inspect',Object.create(good)),false);
  assert.equal(isMainnetReadRequest('inspect',{...good,get target(){throw new Error('do not read accessor');}}),false);
});
test('Mainnet output: synthesized envelope shapes, not live mainnet proof; local/remote schema rejects cross-network and leaked gate detail',()=>{
  for(const {name,outputSchema} of listMainnetReadTools()){
    const remote=check(listMainnetReadTools({surface:'remote'}).find(t=>t.name===name).outputSchema),local=check(outputSchema);
    const old=json('./fixtures/'+(name==='inspect'?'aisn-lite-T1_05_inspect':'aisn-lite-T3_06_discover')+'.response.json');
    const v={...old,network:'solana-mainnet'};
    for(const ok of [local,remote]){assert.equal(ok(v),true);assert.equal(ok(old),false);assert.equal(ok({...v,operation:name==='discover'?'inspect':'discover'}),false);
      assert.equal(ok({...v,result:{}}),false);assert.equal(ok({...v,evidence:{...v.evidence,rpc_methods:['simulateTransaction']}}),false);}
    if(name==='discover')for(const validate of [remote,local])assert.equal(validate({...v,evidence:{...v.evidence,rpc_methods:['getGenesisHash','getTransaction']}}),false);
    for(const code of MAINNET_READ_GATE_CODES){const denial={schema_version:1,status:'error',error:{code}};
      assert.equal(local(denial),false);assert.equal(remote(denial),true);assert.equal(remote({...denial,raw:'sensitive'}),false);}
    assert.equal(remote({schema_version:1,status:'error',error:{code:'SENT'}}),false);
  }
});
test('static module, schema bytes and emitted catalogs match separate read-only profile pins',async()=>{
  const {checkContractPins}=await import('../scripts/check-mainnet-read-contract.mjs');
  checkContractPins();
});
test('actual SDK inspect transaction with fixture transport satisfies both surfaces; malformed optional block_time never validates',async()=>{
  const {Gateway,MAINNET,MAINNET_GENESIS}=await import('../packages/sdk/dist/index.js');
  const f=await import('./fixtures/rpc.mjs');
  for(const time of [1700000000,null,undefined]){
    const transport=f.mock({getGenesisHash:MAINNET_GENESIS,getTransaction:{...f.tx('legacy'),...(time!==undefined?{blockTime:time}:{})}});
    const g=new Gateway({network:MAINNET,rpcUrl:'https://mn.invalid',fetcher:transport.fetcher});
    const result=await g.run('inspect',{...good,target:f.signature});
    assert.notEqual(result.status,'error');assert.equal(result.result.block_time,time??null);assert.equal(result.network,'solana-mainnet');
    for(const surface of ['local','remote']){
      const valid=check(listMainnetReadTools({surface})[0].outputSchema);assert.equal(valid(result),true);
      for(const block_time of ['0',-1,1.5,Number.MAX_SAFE_INTEGER+1])
        assert.equal(valid({...result,result:{...result.result,block_time}}),false);
    }
  }
});
