import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from '@solana/web3.js';

// Deliberately hard-coded loopback. No user wallet files, environment RPC, or Devnet writes.
const url = 'http://127.0.0.1:18899';
const connection = new Connection(url, {commitment:'confirmed', disableRetryOnRateLimit:true});
const programId = new PublicKey(process.argv[2]);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const marker = 'Program log: AISN_SELF_TEST_V1 ';
async function poll(fn, name, budget=60000) {
  const until = Date.now()+budget;
  let last;
  while (Date.now()<until) {
    try { const result = await fn(); if(result) return result; } catch(e) {last=e;}
    await sleep(500);
  }
  throw new Error(`${name} timed out${last ? ': '+last.message : ''}`);
}
const account = await poll(async () => {
  const a = await connection.getAccountInfo(programId,'confirmed');
  return a?.executable ? a : null;
}, 'ephemeral local program');
assert.equal(account.executable,true);
const payer1 = await Keypair.generate(), payer2 = await Keypair.generate();
for (const payer of [payer1,payer2]) {
  await connection.requestAirdrop(payer.publicKey, 1_000_000_000);
  await poll(async()=> (await connection.getBalance(payer.publicKey,'confirmed')) >= 1_000_000_000, 'local funding');
}
const payload = challenge => Buffer.concat([Buffer.from([0,1]),challenge]);
const meta = (payer, signed=true) => ({pubkey:payer.publicKey,isSigner:signed,isWritable:false});
function instruction(data, keys) {return new TransactionInstruction({programId,keys,data});}
async function tx(payer, ix) {
  const {blockhash,lastValidBlockHeight} = await connection.getLatestBlockhash('confirmed');
  return new Transaction({feePayer:payer.publicKey,blockhash,lastValidBlockHeight}).add(ix);
}
for (const payer of [payer1,payer2]) {
  const challenge=randomBytes(16);
  const t=await tx(payer,instruction(payload(challenge),[meta(payer)]));
  await t.sign(payer);
  const signature=await connection.sendRawTransaction(await t.serialize(), {skipPreflight:false,maxRetries:0});
  const record=await poll(()=>connection.getTransaction(signature,{commitment:'finalized',maxSupportedTransactionVersion:0}),'finalized local self-test');
  assert.equal(record.meta.err,null);
  const logs=record.meta.logMessages;
  assert.ok(logs.includes(`Program ${programId.toBase58()} invoke [1]`));
  assert.ok(logs.includes(`Program ${programId.toBase58()} success`));
  assert.deepEqual(logs.filter(s=>s.startsWith(marker)), [`${marker}signer=${payer.publicKey.toBase58()} version=1 challenge=${challenge.toString('hex')}`]);
  assert.equal(record.meta.preBalances[0]-record.meta.postBalances[0],record.meta.fee);
  assert.deepEqual(record.meta.preBalances.slice(1),record.meta.postBalances.slice(1));
  assert.ok(!record.meta.innerInstructions?.some(x=>x.instructions.length));
  console.log(`PASS T12 local finalized signer=${payer.publicKey.toBase58()} signature=${signature} fee_lamports=${record.meta.fee}`);
}
function assertInstructionError(actual, expected, name) {
  // v3 RPC decodes the instruction index as bigint. Custom codes may
  // be bigint or number; accept only the exact expected integer value.
  const code = typeof expected === 'object' &&
    typeof actual?.InstructionError?.[1]?.Custom === 'bigint'
    ? {Custom: BigInt(expected.Custom)} : expected;
  assert.deepEqual(actual, {InstructionError:[0n, code]}, name);
}
const d=payload(randomBytes(16));
const badOp=Buffer.from(d);badOp[0]=1;
const badVersion=Buffer.from(d);badVersion[1]=2;
for (const [name,data,keys,expected] of [
  ['short challenge',d.subarray(0,17),[meta(payer1)],'InvalidInstructionData'],
  ['long challenge',Buffer.concat([d,Buffer.from([0])]),[meta(payer1)],'InvalidInstructionData'],
  ['unknown opcode',badOp,[meta(payer1)],'InvalidInstructionData'],
  ['unsupported version',badVersion,[meta(payer1)],{Custom:1}],
  ['no signer',d,[meta(payer2,false)],'MissingRequiredSignature'],
  ['zero accounts',d,[],{Custom:2}],
  ['extra account',d,[meta(payer1),meta(payer2,false)],{Custom:2}],
]) {
  const t=await tx(payer1,instruction(data,keys));
  const {value}=await connection.simulateTransaction(t,[payer1]);
  assertInstructionError(value.err,expected,name);
  assert.ok(value.logs?.includes(`Program ${programId.toBase58()} invoke [1]`),name);
  assert.ok(!value.logs?.some(s=>s.startsWith(marker)),name);
  console.log(`PASS T13 local runtime rejection: ${name}`);
}
console.log('LOCAL VALIDATOR: 2 finalized positive cases, 7 negative runtime simulations PASS');
