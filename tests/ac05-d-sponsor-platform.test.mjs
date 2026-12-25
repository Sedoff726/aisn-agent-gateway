import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../aisn', import.meta.url));
// Choose a synthetic platform in the child only. A tripwire on HOME and fetch
// distinguishes an early capability denial from a later missing-wallet failure.
function run(platform, args) {
  const code = `import os from 'node:os';
    Object.defineProperty(process,'platform',{value:${JSON.stringify(platform)}});
    os.homedir=()=>{throw Error('UNEXPECTED_HOME_ACCESS')};
    globalThis.fetch=()=>{throw Error('UNEXPECTED_NETWORK')};`;
  const child = spawnSync(process.execPath, ['--import','data:text/javascript,'+
    encodeURIComponent(code), cli, 'sponsor', ...args], {encoding:'utf8',timeout:5000,
    env:{PATH:process.env.PATH}});
  assert.equal(child.stderr,''); return [child.status,JSON.parse(child.stdout)];
}
test('AC05-D02: non-Linux sponsor mutation and verification refuse before wallet, HOME or network',()=>{
  for (const host of ['darwin','freebsd','win32']) for (const flag of ['--approve-devnet','--verify']) {
    const [exit,r]=run(host,['--wallet','default',flag]);
    assert.equal(exit,1); assert.equal(r.code,'UNSUPPORTED_SECURE_STORAGE',host+' '+flag);
  }
});
test('AC05-D02: offline help works on unsupported platforms; missing approval cannot enter the wallet path',()=>{
  for (const host of ['linux','darwin','win32']) {
    const [ok,r]=run(host,['--help']);assert.equal(ok,0);assert.equal(r.network,'solana-devnet');
    const [exit,d]=run(host,['--wallet','default']);assert.equal(exit,1);assert.equal(d.code,'OPERATOR_APPROVAL_REQUIRED');
  }
});
test('AC05-D02: alternative approved funding refuses unqualified OS before wallet HOME, RPC config, or transport',()=>{
  const address='11111111111111111111111111111111';
  for(const platform of ['darwin','win32'])for(const args of [
    ['funding','cdp',address,'--approve'],['funding','rpc',address,'1000','--approve'],
    ['bootstrap','--network','solana-devnet','--funding','cdp','--approve-funding'],
    ['bootstrap','--network','solana-devnet','--funding','rpc','--approve-funding']]){
    const js=`import os from 'node:os';Object.defineProperty(process,'platform',{value:${JSON.stringify(platform)}});
      os.homedir=()=>{throw Error('UNEXPECTED_HOME_ACCESS')};globalThis.fetch=()=>{throw Error('UNEXPECTED_NETWORK')}`;
    const child=spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(js),cli,...args],
      {encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH}});
    assert.equal(child.status,1);assert.equal(JSON.parse(child.stdout).error.code,'UNSUPPORTED_SECURE_STORAGE',platform+' '+args[0]);
  }
});
