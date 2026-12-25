import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createEphemeralSource,isEphemeralBinding} from '../packages/local-connections/ephemeral-source.mjs';
import {validateConnectionProfile,createConnectionTransport,testConnection} from '../packages/local-connections/transport.mjs';
import {makeProfile,addProfile,resolveCredential} from '../packages/local-connections/registry.mjs';
import {MAINNET_GENESIS} from '../packages/sdk/dist/mainnet-read.js';

const a={origin:'https://red.example.invalid:9443',path:'/api/v1',scope:'read'},b={origin:'https://blue.example.invalid',path:'/solana/mainnet/',scope:'read'};
const token='test-'+randomUUID()+'%+&=#';
const genesis=()=>Response.json({jsonrpc:'2.0',id:1,result:MAINNET_GENESIS});
for(const [i,auth] of ['none','bearer','x-api-key','query-url'].entries()){
  test('private source: reviewed '+auth+' auth placement; identity-only; cleanup',async()=>{
    const fields=i%2?a:b;
    const s=createEphemeralSource({...fields,auth}),p=s.binding,copy=JSON.parse(JSON.stringify(p));
    assert.equal(isEphemeralBinding(p),true);assert.equal(isEphemeralBinding(copy),false);
    assert.deepEqual(s.readBinding(),p);assert.equal(validateConnectionProfile(p),true);
    assert.throws(()=>validateConnectionProfile(copy));assert.throws(()=>makeProfile(p),/INVALID_SOURCE/);
    assert.throws(()=>createConnectionTransport({profile:p,service:'synthetic-read-v1'}));
    assert.throws(()=>s.resolveBound(copy));let requests=0;
    if(auth!=='none'){assert.throws(()=>s.resolveBound(p));s.provideSecret(token);}
    assert.equal(JSON.stringify(s).includes(token),false);
    const out=await testConnection({profile:p,confirmed:true,resolveCredential:s.resolveBound,fetcher:async(url,init)=>{
      requests++;const base=fields.origin+fields.path,headers={'content-type':'application/json'};
      if(auth==='query-url'){
        assert.ok(url===base+'?api-key='+encodeURIComponent(token));
        assert.ok(new URL(url).searchParams.size===1&&new URL(url).searchParams.get('api-key')===token);
      }else assert.equal(url,base);
      if(auth==='bearer')headers.authorization='Bearer '+token;
      if(auth==='x-api-key')headers['x-api-key']=token;
      assert.ok(JSON.stringify(init.headers)===JSON.stringify(headers));assert.equal(init.redirect,'error');return genesis();
    }});
    assert.equal(out.ok,true);assert.equal(requests,1);
    s.close();s.close();assert.equal(s.readBinding(),null);assert.equal(isEphemeralBinding(p),false);
    assert.throws(()=>s.resolveBound(p));assert.throws(()=>s.provideSecret(token));assert.throws(()=>validateConnectionProfile(p));
  });
}
test('private source: closed public vocabulary rejects unsupported service, auth or placement, before obtaining key',()=>{
  let getterCalls=0;
  for(const options of [
    {auth:'custom'},{auth:'path'},{headers:{foo:'bar'}},{headerName:'x-other'},{queryName:'token'},
    {scope:'send'},{adapter:'synthetic-read-v1'},{network:'devnet'},{source:'env'},{credentialRef:'user'},
    {origin:'http://unit.invalid'},{origin:'https://{token}.invalid'},{origin:'https://a:b@unit.invalid'},
    {origin:'https://unit.invalid?api-key=abc'},{path:'/tenant-key-secret'},{path:'/api/v1?foo=x'},
    {path:'/v1/{key}'},{path:'//unexpected.invalid/rpc'},{path:'/%2e%2e/'}
  ])assert.throws(()=>createEphemeralSource({...a,auth:'bearer',...options}));
  assert.throws(()=>createEphemeralSource({...a,get auth(){getterCalls++;return 'none';}}));
  assert.equal(getterCalls,0);
});
test('private source: invalid token or repeated injection closes source; cannot persist ephemeral binding to LC01',async()=>{
  for(const key of ['',null,'0x'+'ab'.repeat(32),'[1,2]','https://other.invalid','sniff\r\nheader','a b','abc\n','ü','a'.repeat(2049)]){
    const s=createEphemeralSource({...a,auth:'bearer'});assert.throws(()=>s.provideSecret(key));assert.equal(s.readBinding(),null);
  }
  const s=createEphemeralSource({...a,auth:'x-api-key'});s.provideSecret(token);assert.throws(()=>s.provideSecret('another-token'));
  assert.equal(s.readBinding(),null);assert.throws(()=>s.resolveBound(s.binding));
  const home=await mkdtemp(join(tmpdir(),'ac05-ephemeral-registry-'));
  try{
    const origin=createEphemeralSource({...a,auth:'bearer'});
    await assert.rejects(addProfile(origin.binding,{env:{HOME:home,AISN_CONNECTIONS_DIR:join(home,'local')}}),/INVALID_SOURCE/);
    assert.deepEqual(await readdir(home),[]);origin.close();
  }finally{await rm(home,{recursive:true,force:true});}
});
test('private source: legacy query-url still takes a bound full URL, with no change in placement', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'ac05-ephemeral-legacy-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const env={AISN_CONNECTIONS_DIR:join(dir,'state')},url=a.origin+a.path+'?api-key=stub%2B%26';
  const p=await addProfile({...a,auth:'query-url',alias:'legacy'},{env});env[p.credentialRef]=url;
  let calls=0;
  const r=await testConnection({profile:p,confirmed:true,resolveCredential:q=>resolveCredential(q,{env}),
    fetcher:async(u)=>{calls++;assert.equal(u,url);return genesis();}});
  assert.equal(r.ok,true);assert.equal(calls,1);
});
