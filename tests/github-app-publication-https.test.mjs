import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublicationHttps} from '../packages/github-app/publication-https.mjs';
const token='ghs_'+'x'.repeat(40),base='a'.repeat(40),root='/repos/Sedoff726/aisn-agent-gateway';
const diff='diff --git a/docs/t.md b/docs/t.md\n--- a/docs/t.md\n+++ b/docs/t.md\n@@ -1 +1 @@\n-old\n+new\n';
const ok=body=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}});
const request=(method,path,body)=>({method,path:root+path,redirect:'error',...(body===undefined?{}:{body})});
const create=(fetcher,opts={})=>createPublicationHttps({approved:true,token,baseCommit:base,diff,fetcher,...opts});
test('E4C1 pinned fetch, bounded timeout, only ephemeral authorization, no other credentials',async()=>{
  let count=0;
  const call=create(async(url,opts)=>{
    count++;assert.equal(url,'https://api.github.com'+root+'/git/ref/heads/main');
    assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer '+token);assert.equal(opts.headers['X-GitHub-Api-Version'],'2026-03-10');assert.ok(opts.signal);
    assert.equal(opts.headers.Cookie,undefined);assert.equal(opts.body,undefined);
    return ok({ref:'refs/heads/main'});
  });
  assert.deepEqual(await call(request('GET','/git/ref/heads/main')),{status:200,body:{ref:'refs/heads/main'}});
  assert.equal(count,1);
  assert.throws(()=>create(()=>assert.fail(),{approved:false}),/GITHUB_TRANSPORT_NOT_AUTHORIZED/);
  assert.throws(()=>create(()=>assert.fail(),{token:'ghp_'+'x'.repeat(40)}),/GITHUB_TRANSPORT_NOT_AUTHORIZED/);
});
test('E4C1 deny unpinned route, main updates, arbitrary tree/path, non-draft or reordered writes',async()=>{
  for(const r of [
    {method:'GET',path:'/repos/Other/repo',redirect:'error'},
    request('PATCH','/git/refs/heads/main',{sha:base,force:true}),
    request('POST','/git/refs',{ref:'refs/heads/main',sha:base}),
    request('POST','/git/trees',{base_tree:base,tree:[{path:'.github/workflows/ci.yml',type:'blob',mode:'100644',sha:base}]}),
    request('POST','/pulls',{head:'main',base:'main',draft:false}),
    request('POST','/git/commits',{message:'AISN reviewed contribution [skip ci]',tree:base,parents:[base]}),
    request('GET','/git/commits/'+'b'.repeat(40)),
    {method:'GET',path:root+'?redirect=https://example.invalid',redirect:'error'}
  ])await assert.rejects(create(()=>assert.fail('unexpected fetch'))(r),/GITHUB_(ROUTE_FORBIDDEN|WRITE_ORDER)/);
});
test('E4C1 deny credential echo, redirects, oversized and non-JSON responses; no retries',async()=>{
  for(const response of [
    ok({token}),
    new Response('',{status:302,headers:{location:'https://example.invalid'}}),
    new Response('x'.repeat(1048577),{status:200,headers:{'content-type':'application/json'}}),
    new Response('<html>',{status:200,headers:{'content-type':'text/html'}})
  ]){
    let n=0;const call=create(async()=>{n++;return response;});
    try{const r=await call(request('GET',''));assert.equal(r.status,302);assert.equal(r.body,undefined);}catch(e){assert.doesNotMatch(e.message,new RegExp(token));}
    await assert.rejects(call(request('GET','')),/GITHUB_TRANSPORT_LIMIT/);assert.equal(n,1);
  }
});
test('E4C1 12-file and 40-request budgets before excess outbound',async()=>{
  const many=Array.from({length:13},(_,i)=>diff.replaceAll('t.md','t'+i+'.md')).join('');
  assert.throws(()=>create(()=>assert.fail(),{diff:many}),/PILOT_FILE_LIMIT/);
  let n=0;const call=create(async()=>{n++;return ok({});});
  for(let i=0;i<40;i++)await call(request('GET',''));
  await assert.rejects(call(request('GET','')),/GITHUB_TRANSPORT_LIMIT/);assert.equal(n,40);
});
