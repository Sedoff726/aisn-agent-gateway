import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Gateway } from '../packages/sdk/dist/index.js';
import * as f from './fixtures/rpc.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const file = p => readFileSync(path.join(root,p),'utf8');
const sha = p => createHash('sha256').update(readFileSync(path.join(root,p))).digest('hex');
const entry = ['README.md','SKILL.md','skills/aisn-agent-gateway/SKILL.md'];
const guide = 'docs/AGENT_FIRST_CONTACT_v1.md';
const section = p => file(p).split('## First read in one HTTPS request\n')[1].split('\n## ')[0];
const readArgs = p => JSON.parse(section(p).match(/--data '([^']+)'/)[1]);
const fixation = JSON.parse(file('tests/fixtures/aisn-lite-ac04-provenance.json')).records.find(v => v.name==='T1_05_inspect');

test('AC05 A01: documented public scope, mirror, optional routes and local links',()=>{
  assert.equal(file(entry[1]),file(entry[2]));
  const docs = ['README.md','AGENTS.md', ...entry.slice(1), guide,'docs/AISN_LITE.md'];
  for(const d of docs){
    for(const [,u] of file(d).matchAll(/\]\(([^ )]+)\)/g)){
      if (u.includes('://')||u.startsWith('#')) continue;
      assert.ok(existsSync(path.resolve(root,path.dirname(d),u.split('#')[0])),d+': '+u);
    }
  }
  for(const p of entry.slice(0,2))assert.match(file(p),/AISN Lite v0\.1\.2/);
  const capabilities=JSON.parse(file('manifests/capabilities.json')).capabilities;
  assert.equal(capabilities.length,7);
  for(const op of capabilities) assert.ok(existsSync(path.join(root,op.input_schema)));
  assert.equal(JSON.parse(file('server.json')).remotes.length,1);
  assert.match(file(guide),/Not present on the public hosted Gateway/);
  assert.match(file(guide),/None is required for a public read/);
});

test('AC05 A02: optional local artifact has an immutable source ref and an exact content pin',()=>{
  const doc=file('docs/AISN_LITE.md');
  assert.match(doc,/5c7551c5e59ad2d3ad85a03a586ece90bd4dc616\/clients\/aisn-lite\.mjs/);
  assert.ok(doc.includes(sha('clients/aisn-lite.mjs')));
  assert.match(doc,/Do not restart the host automatically/);
  for(const p of entry) {
    assert.equal(section(p),section(entry[0]));
    assert.equal((section(p).match(/curl -q/g)||[]).length,1);
    assert.deepEqual(readArgs(p), JSON.parse(file(fixation.request.path)));
  }
});

test('AC05 A03: example semantics bound to pinned historical bytes, not a current reading',()=>{
  for(const x of [fixation.request,fixation.response])assert.equal(sha(x.path),x.sha256);
  const h=JSON.parse(file(fixation.response.path));
  assert.equal(h.status,'partial');assert.equal(h.result.address,readArgs(entry[0]).target);
  assert.equal(h.result.type,'program');assert.equal(h.result.loader,'native');
  assert.equal(h.result.lamports,'1');assert.equal(h.result.executable,true);
  assert.ok(h.warnings.includes('IDL_UNAVAILABLE'));assert.equal(h.usage.rpc_calls,2);
  assert.deepEqual(h.evidence.slots,[533835655]);assert.equal(h.evidence.commitment,'confirmed');
  assert.ok(file(guide).includes(String(h.evidence.slots[0])));assert.match(file(guide),/not\*\* a fresh balance/);
});

test('AC05 A03: same documented input may yield partial, ok or error in the actual SDK; no network',async()=>{
  const bytes=Buffer.from('system_program');
  const native={owner:'NativeLoader1111111111111111111111111111111',executable:true,lamports:1,space:bytes.length,data:f.binary(bytes)};
  for(const [object,want] of [[native,'partial'],[f.system,'ok'],[null,'error']]){
    const mock=f.mock({getAccountInfo:f.account(object)});
    const g=new Gateway({rpcUrl:'https://mock.invalid/',fetcher:mock.fetcher,retries:0});
    const reply=await g.run('inspect',readArgs(entry[0]));
    assert.equal(reply.status,want);assert.deepEqual(mock.calls.map(c=>c.method),['getGenesisHash','getAccountInfo']);
    assert.equal(reply.usage.rpc_calls,2);assert.deepEqual(reply.evidence.slots,[100]);
    if(want==='partial'){assert.equal(reply.result.loader,'native');assert.ok(reply.warnings.includes('IDL_UNAVAILABLE'));}
    if(want==='ok'){assert.equal(reply.result.type,'system_account');assert.deepEqual(reply.warnings,[]);}
    if(want==='error'){assert.equal(reply.error.code,'NOT_FOUND');assert.equal(reply.result,null);}
  }
});
