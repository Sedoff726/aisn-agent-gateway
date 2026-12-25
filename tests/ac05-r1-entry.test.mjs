// Source entries/denials only; these tests are NOT the generated Lite or an
// MCP SDK handshake. Legacy public discovery is not modified.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtempSync,mkdirSync,readdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const root=fileURLToPath(new URL('../',import.meta.url));
const run=(entry,args,home)=>spawnSync(process.execPath,[join(root,entry),...args],
  {cwd:home,env:{HOME:home,AISN_CONNECTIONS_DIR:join(home,'registry')},encoding:'utf8',timeout:4500,
   input:'{"jsonrpc":"2.0","id":1,"method":"approve","params":{"confirm":true}}\n'});
for(const entry of ['aisn','clients/src/mn02-entry.mjs']){
  test(entry+' explicit AC05 operator help, no-route and self-consent denials without filesystem changes',()=>{
    const home=mkdtempSync(join(tmpdir(),'aisn-entry-'));
    try{
      mkdirSync(join(home,'registry'),{mode:0o700});
      const show=run(entry,['connections','session','--help'],home);
      assert.equal(show.status,0);assert.match(show.stdout,/connections session/);assert.match(show.stdout,/No key in argv/);
      const base=['connections','session','--origin','https://fixture.invalid','--path','/rpc','--auth','none'];
      for(const args of [base,[...base,'--yes'],[...base,'--profile','example']]){
        const v=run(entry,args,home);assert.equal(v.status,2);assert.equal(v.stdout,'');assert.doesNotMatch(v.stderr,/fixture\.invalid/);
      }
      assert.deepEqual(readdirSync(join(home,'registry')),[]);
    }finally{rmSync(home,{recursive:true,force:true});}
  });
}
test('only private SDK entry exports the explicit runner; legacy/public SDK has no issuer/launcher',async()=>{
  const sdk=await import('../packages/sdk/dist/index.js'),priv=await import('../packages/sdk/local-connections.mjs');
  assert.equal(typeof priv.runOperatorSession,'function');
  for(const key of ['runOperatorSession','createRegisteredLeaseAuthority','terminalLeaseApproval'])assert.ok(!(key in sdk));
});
