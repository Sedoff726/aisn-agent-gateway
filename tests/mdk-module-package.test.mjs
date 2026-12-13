import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,randomBytes } from 'node:crypto';
import { readFileSync,writeFileSync,mkdirSync,rmSync,symlinkSync,linkSync,chmodSync,existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { exportModulePackage,verifyModulePackage,readPackageInput,MAX_PACKAGE_BYTES } from '../packages/mdk/module-package.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
const cli=(args,input)=>{const r=spawnSync(process.execPath,['scripts/mdk.mjs',...args],{input,timeout:30000,maxBuffer:1048576});assert.ifError(r.error);return r;};
const check=(args,input)=>{const r=cli(args,input);assert.equal(r.status,0,r.stderr.toString());return r.stdout;};
function starter(t){
  const slug='mdk-package-'+randomBytes(8).toString('hex'),dir='packages/modules/'+slug;
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  check(['scaffold',slug]);return {slug,dir};
}
const pack=slug=>check(['package',slug,'--license','Apache-2.0','--confirm-rights']);
function rehash(value){const {bundle_sha256,...core}=value;return Buffer.from(JSON.stringify({...core,bundle_sha256:sha(JSON.stringify(core))})+'\n');}
test('M10.2 actual scaffold to deterministic exact package and bounded offline check',t=>{
  const {slug,dir}=starter(t),raw=pack(slug),obj=JSON.parse(raw);
  assert.deepEqual(pack(slug),raw);assert.deepEqual(exportModulePackage(process.cwd(),slug,'Apache-2.0',true),raw);
  assert.equal(obj.module_id,`fixture.mdk.${slug}.lookup`);assert.equal(obj.files.length,5);
  for(const f of obj.files){assert.deepEqual(Buffer.from(f.content),readFileSync(dir+'/'+f.path));assert.equal(f.sha256,sha(f.content));}
  assert.equal(obj.source_sha256,sha(readFileSync(dir+'/src/index.ts')));
  const result=JSON.parse(check(['package-check'],raw));assert.deepEqual(result,verifyModulePackage(raw));
  assert.equal(result.status,'PACKAGE_BYTES_VALID');assert.equal(result.authority,'UNVERIFIED');assert.equal(result.execution,'NOT_RUN');
  assert.equal(result.publication_consent,'NOT_GRANTED');assert.equal(result.bridge_submission,'NOT_PREPARED');
  assert.ok(!JSON.stringify(result).includes('export const'));assert.ok(!existsSync(dir+'/dist'));
});
test('M10.2 rights must be explicit, only supported declarations; no license written',t=>{
  const {slug,dir}=starter(t);
  for(const args of [['package',slug],['package',slug,'--license','Apache-2.0'],['package',slug,'--license','Invalid','--confirm-rights'],['package','../escape','--license','MIT','--confirm-rights']]){
    const r=cli(args);assert.equal(r.status,2);assert.equal(r.stdout.length,0);
  }
  assert.throws(()=>exportModulePackage(process.cwd(),slug,'MIT',false));
  const result=JSON.parse(check(['package',slug,'--license','MIT','--confirm-rights']));
  assert.equal(result.license,'MIT');assert.equal(result.rights_assertion,'EXPORTER_DECLARATION_ONLY');
  assert.ok(!existsSync(dir+'/LICENSE'));
});
test('M10.2 exact whitelist omits private files and refuses symlink/hardlink/exec',t=>{
  const {slug,dir}=starter(t),original=pack(slug);
  mkdirSync(dir+'/dist');writeFileSync(dir+'/dist/data','private-unscanned');writeFileSync(dir+'/.env','private-unscanned');
  assert.deepEqual(pack(slug),original);
  const target=dir+'/README.md',copy=dir+'/outside',body=readFileSync(target);
  writeFileSync(copy,body);rmSync(target);symlinkSync('outside',target);
  assert.equal(cli(['package',slug,'--license','Apache-2.0','--confirm-rights']).status,2);
  rmSync(target);linkSync(copy,target);assert.equal(cli(['package',slug,'--license','Apache-2.0','--confirm-rights']).status,2);
  rmSync(target);writeFileSync(target,body);chmodSync(target,0o755);
  assert.equal(cli(['package',slug,'--license','Apache-2.0','--confirm-rights']).status,2);
});
test('M10.2 source pin, exact profile, config, credentials and text bound fail closed',t=>{
  const {slug,dir}=starter(t),source=dir+'/src/index.ts',fixture=dir+'/fixture.mjs',before=readFileSync(source,'utf8');
  writeFileSync(source,before+'// drift\n');assert.throws(()=>pack(slug));
  writeFileSync(fixture,readFileSync(fixture,'utf8').replace(sha(before),sha(before+'// drift\n')));assert.ok(pack(slug).length);
  const config=dir+'/tsconfig.json',cfg=readFileSync(config,'utf8');writeFileSync(config,cfg.replace('./dist','/tmp'));assert.throws(()=>pack(slug));writeFileSync(config,cfg);
  const readme=dir+'/README.md',body=readFileSync(readme,'utf8');
  for(const extra of ['\n-----BEGIN PRIVATE KEY-----\n','\n'+'x'.repeat(12288)+'\n','\n\x00\n']){
    writeFileSync(readme,body+extra);const r=cli(['package',slug,'--license','Apache-2.0','--confirm-rights']);assert.equal(r.status,2);assert.equal(r.stdout.length,0);
  }
});
test('M10.2 untrusted package canonical encoding, exact fields and rehashed tampering',t=>{
  const {slug}=starter(t),raw=pack(slug);
  const variants=[Buffer.from(JSON.stringify(JSON.parse(raw),null,2)+'\n'),Buffer.from(raw.toString().replace('"format":','"format":"duplicate","format":')),Buffer.from([0xff])];
  for(const mutate of [
    o=>o.files[0].content+='altered\n',
    o=>o.files[0].path='../README.md',
    o=>o.files.push(o.files[0]),
    o=>o.module_id='fixture.mdk.other.lookup',
    o=>o.review='APPROVED',
    o=>{o.files[4].content='{}\n';o.files[4].sha256=sha(o.files[4].content);},
    o=>{o.files[3].content+='// drift\n';o.files[3].sha256=sha(o.files[3].content);o.source_sha256=o.files[3].sha256;},
  ]){const o=JSON.parse(raw);mutate(o);variants.push(rehash(o));}
  for(const bad of variants)assert.throws(()=>verifyModulePackage(bad));
  const tampered=JSON.parse(raw);tampered.bundle_sha256='0'.repeat(64);assert.throws(()=>verifyModulePackage(Buffer.from(JSON.stringify(tampered)+'\n')));
  assert.equal(cli(['package-check'],Buffer.alloc(MAX_PACKAGE_BYTES+1,0x20)).status,2);
});
test('M10.2 package verifier has no loader, build or network dependency',t=>{
  const {slug,dir}=starter(t);
  // A deliberately hostile string in a demo is inert input, not a loaded module.
  writeFileSync(dir+'/demo.mjs','throw Error("MUST_NOT_RUN");\n');
  const raw=pack(slug);assert.equal(verifyModulePackage(raw).execution,'NOT_RUN');
  const r=spawnSync(process.execPath,['--input-type=module','-e',`import {registerHooks} from 'node:module';
    registerHooks({resolve(s,c,n){if(/^(node:)?(http|https|net|tls|dgram|dns|child_process)(\\/|$)/.test(s))throw Error('FORBIDDEN');let r=n(s,c);if(r.url.includes('/packages/modules/'))throw Error('MODULE_IMPORT');return r;}});
    let m=await import('./packages/mdk/module-package.mjs');console.log(m.verifyModulePackage(await m.readPackageInput(process.stdin)).status);`],{input:raw,encoding:'utf8',timeout:10000});
  assert.equal(r.status,0,r.stderr);assert.equal(r.stdout.trim(),'PACKAGE_BYTES_VALID');
});
test('M10.2 streaming frame bound rejects too large without decoding',async()=>{
  await assert.rejects(readPackageInput([Buffer.alloc(MAX_PACKAGE_BYTES),Buffer.from('x')]),/PACKAGE_LIMIT/);
});
