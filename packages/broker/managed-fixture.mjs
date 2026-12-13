// Fixed synthetic catalog only. This is not an external module loader or sandbox.
// No transport, arbitrary adapter, callback, RPC or protected admission is exposed.
import {createHash,randomBytes} from 'node:crypto';
import {readFileSync,realpathSync,readdirSync,lstatSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {registerHooks} from 'node:module';
import {createApprovedModuleRegistry,approvedOperation} from '#aisn/core';
import {verifyLocalBuild} from '../mdk/build-provenance.mjs';
import {ARTIFACT_FLAGS} from '../mdk/artifact-review.mjs';

const root=realpathSync(fileURLToPath(new URL('../../',import.meta.url)));
const sha=b=>createHash('sha256').update(b).digest('hex');
const need=(v,c)=>{if(!v)throw Error(c);};
const deny=()=>({...ARTIFACT_FLAGS,status:'DENIED',code:'MANAGED_FIXTURE_DISPATCH_DENIED'});
const fixedProfile='fixture-catalog-lookup/0.1';
const fixedOperation='catalog.item.read';

async function loadFixedEntry(inputs,statement){
  const pkg=JSON.parse(inputs.packageBytes),capture=verifyLocalBuild(inputs.buildRoot,pkg.module_slug,statement.build_sha256);
  need(capture.manifest.entrypoint===statement.entrypoint&&sha(capture.entryBytes)===statement.artifact_sha256&&
    capture.entryBytes.equals(inputs.artifactBytes),'MANAGED_ENTRY_MISMATCH');
  // Compare to independent trusted host's built fixed reference. Only the
  // scaffold's exact literal module ID substitution is allowed.
  const reference=readFileSync(join(root,'packages/modules/fixture-catalog/dist/index.js'),'utf8');
  const marker='export const MODULE_ID = "fixture.catalog.lookup";';
  need(reference.split(marker).length===2&&statement.module_id==='fixture.mdk.'+pkg.module_slug+'.lookup'&&
    capture.entryBytes.equals(Buffer.from(reference.replace(marker,'export const MODULE_ID = '+JSON.stringify(statement.module_id)+';'))),'MANAGED_FIXED_TEMPLATE_REQUIRED');
  // Existing host dependencies are trusted, but must match the signed fixed
  // inventory byte-for-byte before this fixture is linked to them.
  const dependencies=capture.manifest.files.filter(r=>/^(packages\/(ams|core)\/dist\/|node_modules\/zod\/)/.test(r.path));
  need(dependencies.length>2,'MANAGED_CLOSURE_EMPTY');
  const hostPaths=[];
  function walk(rel){
    const st=lstatSync(join(root,rel));need(!st.isSymbolicLink(),'MANAGED_DEPENDENCY_LINK');
    if(st.isDirectory()){for(const n of readdirSync(join(root,rel)).sort())walk(rel+'/'+n);}
    else {need(st.isFile(),'MANAGED_DEPENDENCY_TYPE');hostPaths.push(rel);}
  }
  for(const rel of ['packages/ams/dist','packages/core/dist','node_modules/zod'])walk(rel);
  need(JSON.stringify(hostPaths.sort())===JSON.stringify(dependencies.map(r=>r.path).sort()),'MANAGED_DEPENDENCY_INVENTORY_MISMATCH');
  for(const rel of ['packages/package.json','packages/ams/package.json','packages/core/package.json','node_modules/package.json']){
    need(!existsSync(join(root,rel)),'MANAGED_UNMEASURED_PACKAGE_SCOPE');
  }
  for(const r of dependencies){
    const b=readFileSync(join(root,r.path));need(b.length===r.bytes&&sha(b)===r.sha256,'MANAGED_DEPENDENCY_MISMATCH');
  }
  need(capture.manifest.files.find(r=>r.path==='package.json')?.sha256===sha(readFileSync(join(root,'package.json'))),'MANAGED_RESOLUTION_MISMATCH');
  const url=pathToFileURL(join(inputs.buildRoot,capture.manifest.entrypoint)).href+'?fixture='+randomBytes(16).toString('hex');
  const aliases={'#aisn/ams':pathToFileURL(join(root,'packages/ams/dist/index.js')).href,
    '#aisn/core':pathToFileURL(join(root,'packages/core/dist/index.js')).href};
  const hook=registerHooks({
    resolve(specifier,context,next){
      if(specifier===url)return {url,format:'module',shortCircuit:true};
      if(context.parentURL===url){
        need(Object.hasOwn(aliases,specifier),'MANAGED_IMPORT_DENIED');
        return {url:aliases[specifier],format:'module',shortCircuit:true};
      }
      return next(specifier,context);
    },
    load(u,context,next){
      if(u===url)return {format:'module',source:Buffer.from(capture.entryBytes),shortCircuit:true};
      return next(u,context);
    }
  });
  try{return await import(url);}finally{hook.deregister();}
}

export async function runManagedFixture({registry,inputs,approvalBytes,issued}){
  try{
    // This trusted internal fixture API accepts only an exact reviewed
    // scaffold; the external runtime gate remains unconditional DENIED.
    const host={...structuredClone({...issued.host,now:undefined}),now:issued.host.now};
    const request=structuredClone(issued.request),route=structuredClone(issued.route),raw=Buffer.from(approvalBytes);
    const first=registry.review(inputs,raw);need(first.reviewed_distribution_candidate===true&&first.build_provenance==='FIXED_LOCAL_BUILD_CANDIDATE','EXACT_BUILD_REVIEW_REQUIRED');
    const statement=JSON.parse(raw).statement,allowed=host.contract.safety.operations[0];
    need(statement.profile_id===fixedProfile&&allowed.operation_kind===fixedOperation,'MANAGED_FIXTURE_SCOPE');
    const operation={kind:fixedOperation,route,permission_id:allowed.permission_id,data_class:allowed.data_classes[0],side_effect:'NONE',
      payload_bytes:Buffer.byteLength(JSON.stringify(request.input))};
    const preflight=await registry.checkOperation({inputs,approvalBytes:raw,approvedRun:host,pinnedManifest:host.manifest,request,operation,
      usage:{total_attempts:0,rpc_attempts:0,operation_attempts:0}});
    need(preflight.status==='CONTRACT_PREFLIGHT_MATCH'&&preflight.policy_checkpoint===first.policy_checkpoint,'MANAGED_FIXTURE_PREFLIGHT');
    const entry=await loadFixedEntry(inputs,statement);
    need(entry.MODULE_ID===statement.module_id&&entry.PROFILE_ID===fixedProfile,'MANAGED_FIXTURE_ID');
    const adapter=entry.createFixtureCatalogAdapter(structuredClone(host.manifest),route);
    let charged=false,recorded=false;
    const wrapped={manifest:adapter.manifest,async execute(input,ctx){
      const o=ctx.observations;
      const observations=Object.freeze({...o,attempt(kind,selected,effect){
        const matched=approvedOperation(ctx,kind,selected);
        need(kind===fixedOperation&&matched?.effectId===effect,'MANAGED_FIXTURE_OPERATION');
        const a=o.attempt(kind,selected,effect);let token,reserved=false;
        return Object.freeze({
          reserve(){need(!reserved,'DUPLICATE_RESERVATION');reserved=true;return a.reserve();},
          dispatch(ref,wireId){
            need(reserved&&!token&&!charged&&wireId===undefined,'MANAGED_FIXTURE_SINGLE_USE');
            const b=o.resolve(ref);need(b,'MANAGED_FIXTURE_REQUEST_MISSING');
            token=registry.consumeFixtureDispatch({inputs,approvalBytes:raw,context:ctx,operation:{kind,route:selected},
              requestBytes:Buffer.from(b),expectedCheckpoint:preflight.policy_checkpoint});
            charged=true;
            return a.dispatch(ref);
          },
          respond(ref,outcome,wireId){
            need(token&&!recorded&&wireId===undefined,'MANAGED_FIXTURE_RESPONSE');
            const event=a.respond(ref,outcome);
            registry.recordFixtureResponse(token);recorded=true;return event;
          }
        });
      }});
      return adapter.execute(input,Object.freeze({...ctx,observations}));
    }};
    const core=createApprovedModuleRegistry([{approvedManifest:host.manifest,adapter:wrapped}]).core;
    const result=await core.run(request,host);
    need(charged&&recorded&&result.status==='UNVERIFIED_RESULT','MANAGED_FIXTURE_NO_RESULT');
    return {...ARTIFACT_FLAGS,status:'SYNTHETIC_DISPATCH_RECORDED',result,quota_reservation:'CONSUMED',production_operations:0,external_network_calls:0};
  }catch{return deny();}
}
