// Linux normal-user PTY tests. Never call a remote endpoint. See fixtures/ac05-r1.
// Pinned-dependency/native gates can be enforced with AISN_AC05_R1_REQUIRE_NATIVE=1.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {existsSync,readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
const exec=promisify(execFile),here=p=>fileURLToPath(new URL(p,import.meta.url));
const supported=process.platform==='linux'&&process.getuid()!==0;
const pinned=Object.entries({'@modelcontextprotocol/server':'2.4.0','@modelcontextprotocol/core':'2.4.0',zod:'4.6.7'}).every(([p,v])=>{
 try{return JSON.parse(readFileSync(here('../node_modules/'+p+'/package.json'),'utf8')).version===v;}catch{return false;}
});
const bundle=here('../clients/aisn-mainnet-local.mjs');
const notOld=existsSync(bundle)&&createHash('sha256').update(readFileSync(bundle)).digest('hex')!=='2ee48dafa05516e570aff854f5cab60604abf3330556ca3bb7405879544d491f';
async function run(s,mode){
 let text;
 try{
  ({stdout:text}=await exec('python3',['-I','-B',here('./fixtures/ac05-r1/pty-check.py'),process.execPath,s,mode],
    {timeout:14000,maxBuffer:16384,env:{PATH:process.env.PATH,LANG:'C',...(process.env.TMPDIR?{TMPDIR:process.env.TMPDIR}:{})}}));
 }catch(e){assert.fail(s+' / '+mode+' '+(e.stdout?.trim()||'fixture/process unavailable (no transcript emitted)'));}
 const r=JSON.parse(text);assert.equal(r.checks,'PASS');assert.equal(r.case,s);assert.equal(r.transport,mode);
}
for(const s of ['bearer','header','none','query','profile','profile-query','decline','approval-eof','approval-int','key-eof','key-int',
 'key-control','key-invalid','tty-lost','no-tty','profile-disabled','invalid-auth','invalid-origin','self-approval','ambiguous',
 'redirect','wrong-genesis','ttl','temporary','protocol-eof','approval-term','ready-int','profile-missing','restart']){
 test('R1-02 real operator PTY, separate fixture protocol: '+s,{skip:!supported&&'needs Linux, normal UID'},async()=>{await run(s,'fixture');if(s==='profile')await run('profile-deny','fixture');});
}
for(const mode of ['full','standalone']){
 const unavailable=(!supported&&'requires Linux/normal UID')||(mode==='full'&&!pinned&&'HOLD_NOT_RUN: pinned MCP SDK unavailable')||
    (mode==='standalone'&&!notOld&&'GENERATED_HOLD: prior bundle is not an R1 launcher');
 const mandatory=process.env.AISN_AC05_R1_REQUIRE_NATIVE==='1';
 test('R1-03 actual '+mode+' MCP initialize/list/inspect, synthetic HTTPS transport only',{
   skip:!mandatory&&unavailable||false
 },async()=>{
   assert.ok(!unavailable,String(unavailable));await run('query',mode);
 });
}
