import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,verify} from 'node:crypto';
import {mkdtempSync,writeFileSync,chmodSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readAppPrivateKey,createAppJwt,tokenRequest,validateReadToken,readOnlyDoctor,REPOSITORY,API_ORIGIN,API_VERSION} from '../packages/github-app/auth.mjs';
const keys=generateKeyPairSync('rsa',{modulusLength:2048});
const pem=keys.privateKey.export({type:'pkcs8',format:'pem'});
const now=1800000000, appId='12345', installationId='67890', secret='ghs_'+ 'a'.repeat(40);
const token=()=>({token:secret,expires_at:new Date((now+3600)*1000).toISOString(),permissions:{contents:'read',pull_requests:'read',metadata:'read'},repositories:[{id:REPOSITORY.id,full_name:REPOSITORY.full_name}]});
const input={approved:true,appId,installationId,privateKey:pem,now};
test('RS256 signed locally, lifetime and fixed numeric App id',()=>{
 const jwt=createAppJwt({appId,privateKey:pem,now});
 const [h,p,s]=jwt.split('.');
 assert.deepEqual(JSON.parse(Buffer.from(h,'base64url')),{alg:'RS256',typ:'JWT'});
 assert.deepEqual(JSON.parse(Buffer.from(p,'base64url')),{iss:appId,iat:now-60,exp:now+480});
 assert(verify('RSA-SHA256',Buffer.from(h+'.'+p),keys.publicKey,Buffer.from(s,'base64url')));
 assert.throws(()=>createAppJwt({appId:'../secret',privateKey:pem,now}),/INVALID_APP_INPUT/);
 assert.throws(()=>createAppJwt({appId,privateKey:'bad',now}),/INVALID_RSA_KEY/);
});
test('private key read requires owner/private regular file, no symlink',()=>{
 const dir=mkdtempSync(join(tmpdir(),'aisn-app-'));
 try{
   const path=join(dir,'app.pem');writeFileSync(path,pem,{mode:0o600});
   assert.equal(readAppPrivateKey(path).toString(),pem);
   chmodSync(path,0o644);assert.throws(()=>readAppPrivateKey(path),/UNSAFE_PRIVATE_KEY/);
   chmodSync(path,0o600);const link=join(dir,'link');symlinkSync(path,link);
   assert.throws(()=>readAppPrivateKey(link),/PRIVATE_KEY_UNAVAILABLE/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
test('fixed repository scope and read-only permission; fail closed on excess/missing scope',()=>{
 assert.deepEqual(tokenRequest(installationId),{method:'POST',path:'/app/installations/67890/access_tokens',body:{repository_ids:[REPOSITORY.id],permissions:{contents:'read',pull_requests:'read'}}});
 assert.throws(()=>tokenRequest('1/../../repos'));
 assert.equal(validateReadToken(token(),now).token,secret);
 for(const change of [
 {permissions:{contents:'write',pull_requests:'read'}},{permissions:{contents:'read',pull_requests:'read',actions:'read'}},
 {repositories:[]},{repositories:[{id:1,full_name:REPOSITORY.full_name}]},{repositories:[{id:REPOSITORY.id,full_name:'elsewhere/repo'}]},
 {expires_at:new Date((now-1)*1000).toISOString()},{expires_at:new Date((now+4000)*1000).toISOString()},{token:'invalid\nAuthorization: x'}]){
   assert.throws(()=>validateReadToken({...token(),...change},now));
 }
});
function mock({badRepo=false,failRevoke=false}={}){
 const calls=[];const transport=async r=>{
   calls.push(r);assert(r.url.startsWith(API_ORIGIN+'/'));assert.equal(r.redirect,'error');assert.equal(r.headers['X-GitHub-Api-Version'],API_VERSION);
   if(calls.length===1){assert.equal(r.method,'POST');assert.deepEqual(r.body,tokenRequest(installationId).body);return {status:201,body:token()};}
   assert.equal(r.headers.Authorization,'Bearer '+secret);
   if(r.method==='DELETE')return {status:failRevoke?500:204};
   if(r.url.endsWith('/git/ref/heads/main'))return {status:200,body:{ref:'refs/heads/main',object:{type:'commit',sha:'a'.repeat(40)}}};
   return {status:200,body:{id:badRepo?1:REPOSITORY.id,full_name:REPOSITORY.full_name,default_branch:'main',private:false}};
 };return {calls,transport};
}
test('zero network by default; explicit injected transport can only mint/read/revoke',async()=>{
 const {calls,transport}=mock();
 await assert.rejects(readOnlyDoctor({...input,approved:false,transport}),/EXPLICIT_OWNER_APPROVAL_REQUIRED/);assert.equal(calls.length,0);
 await assert.rejects(readOnlyDoctor(input),/NO_APPROVED_TRANSPORT/);
 const result=await readOnlyDoctor({...input,transport});
 assert.deepEqual(calls.map(r=>[r.method,r.url]),[['POST',API_ORIGIN+'/app/installations/67890/access_tokens'],['GET',API_ORIGIN+'/repos/'+REPOSITORY.full_name],['GET',API_ORIGIN+'/repos/'+REPOSITORY.full_name+'/git/ref/heads/main'],['DELETE',API_ORIGIN+'/installation/token']]);
 assert.equal(result.token_revoked,true);assert.equal(result.repo_write,false);assert.equal(result.publication,false);assert(!JSON.stringify(result).includes(secret));
});
test('repository mismatch revokes token; uncertain revocation stops, no retries',async()=>{
 const a=mock({badRepo:true});await assert.rejects(readOnlyDoctor({...input,transport:a.transport}),/REPOSITORY_MISMATCH/);
 assert.deepEqual(a.calls.map(r=>r.method),['POST','GET','DELETE']);
 const b=mock({failRevoke:true});await assert.rejects(readOnlyDoctor({...input,transport:b.transport}),/TOKEN_REVOCATION_UNVERIFIED/);
 assert.equal(b.calls.length,4);
});

test('over-scoped minted token is revoked without repository access',async()=>{
 const calls=[];
 const transport=async r=>{calls.push(r.method);return r.method==='POST'?{status:201,body:{...token(),permissions:{contents:'write',pull_requests:'read'}}}:{status:204};};
 await assert.rejects(readOnlyDoctor({...input,transport}),/TOKEN_PERMISSIONS_MISMATCH/);
 assert.deepEqual(calls,['POST','DELETE']);
});
