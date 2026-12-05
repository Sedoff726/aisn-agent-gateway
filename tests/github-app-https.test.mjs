import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createGitHubHttps} from '../packages/github-app/https.mjs';
import {main} from '../packages/github-app/doctor.mjs';
import {API_ORIGIN,API_VERSION,REPOSITORY,tokenRequest} from '../packages/github-app/auth.mjs';
const installationId='12', appId='34';
const base=API_ORIGIN+'/repos/'+REPOSITORY.full_name;
const credential='ghs_'+'x'.repeat(40);
const jwt='aaa.bbb.ccc';
const request=(method,url,cred,body)=>({method,url,redirect:'error',headers:{Accept:'application/vnd.github+json','X-GitHub-Api-Version':API_VERSION,Authorization:'Bearer '+cred,...(body?{'Content-Type':'application/json'}:{})},...(body?{body}:{})});
const mint=request('POST',API_ORIGIN+tokenRequest(installationId).path,jwt,tokenRequest(installationId).body);
const resp=(status,body,ct='application/json; charset=utf-8')=>({status:0,stdout:(body===undefined?'':JSON.stringify(body))+'\n'+status+'\n'+ct});
test('transport consent and fixed method route scope, reject elevated mint and redirects',async()=>{
 let calls=0;const run=()=>{calls++;return resp(201,{})};
 assert.throws(()=>createGitHubHttps({installationId,run}),/EXPLICIT_OWNER_APPROVAL_REQUIRED/);
 const t=createGitHubHttps({approved:true,installationId,run});
 for(const req of [{...mint,url:'https://evil.example'},{...mint,redirect:'follow'},{...mint,body:{repository_ids:[1],permissions:{contents:'read',pull_requests:'read'}}},{...mint,body:{repository_ids:[REPOSITORY.id],permissions:{contents:'write',pull_requests:'read'}}},request('POST',base+'/pulls',credential,{})]){
    await assert.rejects(t(req),/GITHUB_HTTPS_BOUNDARY/);
 }
 assert.equal(calls,0);
 await t(mint);await assert.rejects(t(mint),/GITHUB_HTTPS_BOUNDARY/);
 assert.equal(calls,1);
});
test('real CLI orchestration with mock curl: 4 calls, credentials only stdin, no output token',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'aisn-app-e2-'));
 const calls=[],events=[];
 try{
  const file=join(dir,'key.pem');const pair=generateKeyPairSync('rsa',{modulusLength:2048});writeFileSync(file,pair.privateKey.export({type:'pkcs8',format:'pem'}),{mode:0o600});
  const run=(cmd,args,opt)=>{
    assert.equal(cmd,'curl');assert(args.includes('--config')&&args[0]==='-q');assert(!args.includes('--location'));assert(!args.join(' ').includes(credential));assert(!args.join(' ').includes('api.github.com'));
    assert(opt.input.includes('Authorization: Bearer '));assert(opt.input.includes('https://api.github.com/'));assert(!opt.input.includes('PRIVATE KEY'));
    calls.push(opt.input);
    if(calls.length===1)return resp(201,{token:credential,expires_at:new Date(Date.now()+3500e3).toISOString(),permissions:{contents:'read',pull_requests:'read',metadata:'read'},repositories:[{id:REPOSITORY.id,full_name:REPOSITORY.full_name}]});
    assert(opt.input.includes(credential));
    if(calls.length===2)return resp(200,{id:REPOSITORY.id,full_name:REPOSITORY.full_name,default_branch:'main',private:false});
    if(calls.length===3)return resp(200,{ref:'refs/heads/main',object:{type:'commit',sha:'a'.repeat(40)}});
    return resp(204,undefined,'');
  };
  await assert.rejects(main([], {run}),/USAGE/);assert.equal(calls.length,0);
  const r=await main(['--approve-read-only','--app-id',appId,'--installation-id',installationId,'--key-file',file],{run,report:(...x)=>events.push(x)});
  assert.equal(calls.length,4);assert.equal(events.length,4);assert.equal(r.token_revoked,true);assert(!JSON.stringify(r).includes(credential));
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('403 non-JSON stops attempt; no hidden retry and no response disclosure',async()=>{
 let calls=0;const t=createGitHubHttps({installationId,approved:true,run:()=>{calls++;return {status:0,stdout:'<private error>\n403\ntext/html'};}});
 assert.deepEqual(await t(mint),{status:403});await assert.rejects(t(mint),/GITHUB_HTTPS_BOUNDARY/);assert.equal(calls,1);
});
