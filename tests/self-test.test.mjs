import test from 'node:test';
import assert from 'node:assert/strict';
import {Gateway,DEVNET,decode58,encode58} from '../packages/sdk/dist/index.js';
import {mock,account,prog,key,key2,signature,address} from './fixtures/rpc.mjs';
const base={schema_version:1,network:DEVNET};
const challenge='ab'.repeat(16);
const program=key2;
const blockhash=encode58(Buffer.alloc(32,9));
function record(){return {slot:123,version:'legacy',transaction:{signatures:[signature],message:{accountKeys:[{pubkey:key,signer:true,writable:true},{pubkey:program,signer:false,writable:false}],instructions:[{programId:program,accounts:[key],data:encode58(Buffer.from('0001'+challenge,'hex'))}]}},meta:{err:null,innerInstructions:[],fee:5000,preBalances:[10000,1],postBalances:[5000,1],logMessages:[`Program ${program} invoke [1]`,`Program log: AISN_SELF_TEST_V1 signer=${key} version=1 challenge=${challenge}`,`Program ${program} consumed 200 of 200000 compute units`,`Program ${program} success`]}};}
const setup=routes=>{const m=mock(routes);return {g:new Gateway({programId:program,fetcher:m.fetcher}),calls:m.calls};};
test('WP03B no deployment: both operations fail closed without RPC',async()=>{const m=mock();const g=new Gateway({fetcher:m.fetcher});for(const [op,req] of [['build_self_test',{fee_payer:key}],['verify_self_test',{signature}]]){const r=await g.run(op,{...base,...req});assert.equal(r.error.code,'DEPLOYMENT_NOT_CONFIGURED');}assert.equal(m.calls.length,0);});
test('WP03B unsigned legacy builder has one canonical instruction and no signing',async()=>{const {g,calls}=setup({getAccountInfo:account(prog),getLatestBlockhash:{context:{slot:100},value:{blockhash,lastValidBlockHeight:234}}});const r=await g.run('build_self_test',{...base,fee_payer:key});assert.equal(r.status,'ok');const v=r.result;assert.equal(v.signed,false);assert.equal(v.submitted,false);assert.equal(v.last_valid_block_height,'234');assert.match(v.challenge,/^[0-9a-f]{32}$/);const m=Buffer.from(v.message_base64,'base64'),wire=Buffer.from(v.transaction_base64,'base64');assert.deepEqual(wire,Buffer.concat([Buffer.from([1]),Buffer.alloc(64),m]));assert.deepEqual(m,Buffer.concat([Buffer.from([1,0,1,2]),Buffer.from(decode58(key)),Buffer.from(decode58(program)),Buffer.from(decode58(blockhash)),Buffer.from([1,1,1,0,18,0,1]),Buffer.from(v.challenge,'hex')]));assert.deepEqual(calls.map(x=>x.method),['getGenesisHash','getAccountInfo','getLatestBlockhash']);const next=await g.run('build_self_test',{...base,fee_payer:key});assert.notEqual(next.result.challenge,v.challenge);});
test('WP03B builder rejects malicious fields, network mismatch, non-executable program',async()=>{const {g,calls}=setup({getAccountInfo:account({...prog,executable:false})});assert.equal((await g.run('build_self_test',{...base,fee_payer:key,program_id:address})).error.code,'INVALID_INPUT');assert.equal(calls.length,0);assert.equal((await g.run('build_self_test',{...base,network:'solana-mainnet',fee_payer:key})).error.code,'NETWORK_FORBIDDEN');assert.equal(calls.length,0);assert.equal((await g.run('build_self_test',{...base,fee_payer:key})).error.code,'UNSUPPORTED_PROGRAM');const m=setup({getGenesisHash:'wrong'});assert.equal((await m.g.run('build_self_test',{...base,fee_payer:key})).error.code,'NETWORK_MISMATCH');assert.equal(m.calls.length,1);});
test('WP03B verifier checks finalized commitment and canonical event',async()=>{const {g,calls}=setup({getTransaction:record()});const r=await g.run('verify_self_test',{...base,signature,expected_signer:key,expected_challenge:challenge});assert.equal(r.status,'ok');assert.equal(r.result.challenge,challenge);assert.equal(r.result.agent_identity_verified,false);assert.equal(r.evidence.commitment,'finalized');assert.equal(calls[1].params[1].commitment,'finalized');});
test('WP03B verifier fails closed for mismatched or spoofed evidence',async()=>{for(const mutate of [r=>r.meta.err={InstructionError:[0,'InvalidInstructionData']},r=>r.transaction.message.instructions[0].programId=address,r=>r.transaction.message.accountKeys[0].signer=false,r=>r.meta.logMessages.unshift('Program '+address+' invoke [1]'),r=>r.meta.logMessages[1]+=' fake',r=>r.meta.logMessages.pop(),r=>r.meta.innerInstructions=[{index:0,instructions:[]}],r=>r.meta.postBalances[1]++,r=>r.transaction.signatures[0]='wrong',r=>r.transaction.message.instructions.push(r.transaction.message.instructions[0]),r=>r.version=0]){const rec=record();mutate(rec);const {g}=setup({getTransaction:rec});assert.equal((await g.run('verify_self_test',{...base,signature})).error.code,'SELF_TEST_NOT_VERIFIED');}});
test('WP03B verifier rejects absent transaction or unexpected challenge',async()=>{assert.equal((await setup({getTransaction:null}).g.run('verify_self_test',{...base,signature})).error.code,'NOT_FOUND');assert.equal((await setup({getTransaction:record()}).g.run('verify_self_test',{...base,signature,expected_challenge:'cd'.repeat(16)})).error.code,'SELF_TEST_NOT_VERIFIED');});

test('R23-B canonical legacy proof rejects contradictory explicit key sources',async()=>{
 for(const [index,source] of [[0,'lookupTable'],[1,'lookupTable'],[0,null],[1,'unknown']]){
  const rec=record();rec.transaction.message.accountKeys[index].source=source;
  const r=await setup({getTransaction:rec}).g.run('verify_self_test',{...base,signature});
  assert.equal(r.status,'error');assert.equal(r.error.code,'SELF_TEST_NOT_VERIFIED');assert.equal(r.result,null);
 }
 const rec=record();for(const k of rec.transaction.message.accountKeys)k.source='transaction';
 assert.equal((await setup({getTransaction:rec}).g.run('verify_self_test',{...base,signature})).status,'ok');
});

test('build_self_test rejects local input errors before genesis and retains deployment precedence',async()=>{
  for(const [programId,input,code] of [
    [program,{fee_payer:program},'INVALID_INPUT'],
    [undefined,{fee_payer:program},'DEPLOYMENT_NOT_CONFIGURED'],
    [program,{fee_payer:'0'},'INVALID_INPUT'],
    [program,{fee_payer:key,extra:true},'INVALID_INPUT'],
    [program,{fee_payer:key,network:'solana-mainnet'},'NETWORK_FORBIDDEN'],
  ]){
    const spy=mock();
    const g=new Gateway({programId,fetcher:spy.fetcher});
    const r=await g.run('build_self_test',{...base,...input});
    assert.equal(r.status,'error');
    assert.equal(r.error.code,code);
    if(programId && input.fee_payer===program)
      assert.equal(r.error.message,'Fee payer cannot equal program ID.');
    assert.equal(r.result,null);
    assert.equal(r.usage.rpc_calls,0);
    assert.deepEqual(r.evidence.rpc_methods,[]);
    assert.deepEqual(r.evidence.slots,[]);
    assert.deepEqual(spy.calls,[]);
  }
  const {g,calls}=setup({getGenesisHash:'wrong-genesis'});
  const mismatch=await g.run('build_self_test',{...base,fee_payer:key});
  assert.equal(mismatch.error.code,'NETWORK_MISMATCH');
  assert.deepEqual(calls.map(x=>x.method),['getGenesisHash']);
});
