import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { getProfileDescriptor } from "../packages/ams/dist/index.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const modules = join(root, "packages", "modules");
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const node = (args, cwd = root) => {
  const r = spawnSync(process.execPath, args, {cwd, encoding:"utf8", timeout:30_000, maxBuffer:1_048_576});
  assert.ifError(r.error); return r;
};
const ok = (r) => { assert.equal(r.status,0,r.stderr); return JSON.parse(r.stdout); };
const rejected = (r, code) => { assert.notEqual(r.status,0); assert.match(r.stderr,new RegExp(code)); };
const scaffold = (slug) => node(["scripts/mdk.mjs","scaffold",slug]);
const slug = () => `mdk-proof-${randomBytes(8).toString("hex")}`;

test("M06.3b-01 scaffold refuses traversal, invalid names, existing modules and wrong cwd", () => {
  const reference = join(modules,"fixture-catalog","src","index.ts");
  const original = sha(readFileSync(reference));
  for (const bad of ["../escape","../../escape","a/b","a\\b","A-Name","a--b","a-","a\n","--flag","a".repeat(41)]) {
    rejected(scaffold(bad),"INVALID_MODULE_SLUG");
  }
  rejected(scaffold("fixture-catalog"),"TARGET_EXISTS");
  assert.equal(sha(readFileSync(reference)),original);
  rejected(node([join(root,"scripts","mdk.mjs"),"scaffold",slug()],modules),"RUN_FROM_REPOSITORY_ROOT");
});

test("M06.3b-02 existing symbolic target does not get overwritten or followed", () => {
  const name = slug(), target = join(modules,name), external = mkdtempSync(join(tmpdir(),"aisn-mdk-target-"));
  try {
    const sentinel = join(external,"sentinel.txt"); writeFileSync(sentinel,"unchanged");
    symlinkSync(external,target,"dir");
    rejected(scaffold(name),"TARGET_EXISTS");
    assert.ok(lstatSync(target).isSymbolicLink());
    assert.deepEqual(readdirSync(external),["sentinel.txt"]);
    assert.equal(readFileSync(sentinel,"utf8"),"unchanged");
  } finally { rmSync(target,{force:true}); rmSync(external,{recursive:true,force:true}); }
});

test("M06.3b-03 scaffold -> validate pinned descriptor -> build -> explicit registration/fixture run", () => {
  const name=slug(), target=join(modules,name), rel=`packages/modules/${name}`;
  const rootFiles=["package.json","packages/core/src/index.ts","packages/ams/src/profiles.ts","schema/ams/v0.1/registry.json"];
  const before=Object.fromEntries(rootFiles.map((p)=>[p,sha(readFileSync(join(root,p)))]));
  try {
    const created=ok(scaffold(name));
    assert.deepEqual(created,{status:"CREATED",module_id:`fixture.mdk.${name}.lookup`,path:rel,
      files:["src/index.ts","tsconfig.json","fixture.mjs","demo.mjs","README.md"],registered:false,executed:false,authority:"UNVERIFIED"});
    assert.ok(!existsSync(join(target,"dist")));
    const filePins=Object.fromEntries(created.files.map((p)=>[p,sha(readFileSync(join(target,p)))]));
    rejected(scaffold(name),"TARGET_EXISTS");
    for (const [p,pin] of Object.entries(filePins)) assert.equal(sha(readFileSync(join(target,p))),pin);
    assert.deepEqual(ok(node([`${rel}/fixture.mjs`,"--check"])),{status:"VALID",authority:"UNVERIFIED"});
    assert.ok(!existsSync(join(target,"dist")),"metadata check did not build/import adapter");
    const description=node([`${rel}/fixture.mjs`,"--describe"]);
    const d=ok(description);
    assert.equal(description.stdout,node([`${rel}/fixture.mjs`,"--describe"]).stdout);
    assert.equal(d.manifest.module.module_id,created.module_id);
    assert.equal(d.manifest.module.module_digest,filePins["src/index.ts"]);
    assert.deepEqual(d.profile,getProfileDescriptor("fixture-catalog-lookup/0.1"));
    assert.equal(d.contract.budget.hard_max_rpc_dispatch_attempts,0);
    assert.equal(d.authority,"UNVERIFIED");
    // Pin drift stops before executing any module. Restore the exact generated source.
    const file=join(target,"src","index.ts"), source=readFileSync(file);
    writeFileSync(file,Buffer.concat([source,Buffer.from("\n// drift\n")]));
    rejected(node([`${rel}/fixture.mjs`,"--check"]),"MODULE_MISMATCH");
    writeFileSync(file,source);
    const built=node(["node_modules/typescript/bin/tsc","-p",rel]);
    assert.equal(built.status,0,built.stderr+built.stdout);
    const build=ok(node(["scripts/mdk.mjs","build-check",name]));
    const entry=join(target,"dist","index.js"),original=readFileSync(entry);
    writeFileSync(entry,'throw Error("ENTRY_MUST_NOT_EXECUTE");\n');
    rejected(node([`${rel}/demo.mjs`,"--check"]),"Use --run");
    rejected(node([`${rel}/demo.mjs`,"--run","--build-sha256",build.sha256]),"BUILD_PIN_MISMATCH");
    assert.doesNotMatch(node([`${rel}/demo.mjs`,"--run","--build-sha256",build.sha256]).stderr,/ENTRY_MUST_NOT_EXECUTE/);
    writeFileSync(entry,original);
    const result=ok(node([`${rel}/demo.mjs`,"--run","--build-sha256",build.sha256]));
    assert.deepEqual(result,{status:"UNVERIFIED_RESULT",authority:"UNVERIFIED",module_id:created.module_id,
      profile:"fixture-catalog-lookup/0.1",value:{item_code:"item-alpha",display_name:"Synthetic Alpha",units_available:7},observations:3,production_operations:0});
    for (const [p,pin] of Object.entries(before)) assert.equal(sha(readFileSync(join(root,p))),pin);
  } finally { rmSync(target,{recursive:true,force:true}); }
});

test("R19 ESM plain URL cache cannot substitute measured entry; second build rejected", () => {
  const name=slug(),target=join(modules,name),rel=`packages/modules/${name}`;
  try{
    ok(scaffold(name));
    const built=node(["node_modules/typescript/bin/tsc","-p",rel]);assert.equal(built.status,0,built.stderr);
    const code=`
      import assert from 'node:assert/strict';
      import {writeFileSync} from 'node:fs';
      import {resolve} from 'node:path';
      import {pathToFileURL} from 'node:url';
      import {captureLocalBuild,verifyLocalBuild,importMeasuredEntry} from './packages/mdk/build-provenance.mjs';
      const root=process.cwd(),slug=process.argv[1],entry=resolve(root,'packages/modules',slug,'dist/index.js');
      writeFileSync(entry,'export const revision=0;');
      assert.equal((await import(pathToFileURL(entry).href)).revision,0);
      writeFileSync(entry,'export const revision=1;');
      const one=captureLocalBuild(root,slug),a=verifyLocalBuild(root,slug,one.sha256);
      assert.equal((await importMeasuredEntry(root,a)).revision,1);
      writeFileSync(entry,'export const revision=2;');
      const two=captureLocalBuild(root,slug),b=verifyLocalBuild(root,slug,two.sha256);
      assert.notEqual(one.sha256,two.sha256);
      await assert.rejects(importMeasuredEntry(root,b),/MEASURED_ENTRY_PROCESS_USED/);
      const alias=await import('./packages/mdk/build-provenance.mjs?different-helper-url');
      await assert.rejects(alias.importMeasuredEntry(root,b),/MEASURED_ENTRY_PROCESS_USED/);
      console.log(JSON.stringify({status:'PASS'}));
    `;
    assert.equal(ok(node(["--input-type=module","-e",code,name])).status,"PASS");
  }finally{rmSync(target,{recursive:true,force:true});}
});
