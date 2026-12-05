// Independent hosted, stateless MCP adapter. Same inbox and quota as REST.
import {Server,createMcpHandler} from '@modelcontextprotocol/server';
import schema from '../../../schema/contribution.input.json' with {type:'json'};
import {ContributionError,normalizeSubmission} from '../contract.mjs';
import {body} from '../handler.mjs';
import consentSchema from '../../../schema/publication-consent.input.json' with {type:'json'};
import {validateConsentDecision} from '../publication-consent.mjs';
import {error,fail,tokenOK} from './policy.mjs';

const MAX_MCP_BODY=65536;
const methods=new Set(['server/discover','initialize','notifications/initialized','ping','tools/list','tools/call']);
const tools=[
  {name:'submit_contribution',description:'Voluntarily send an authorized private-review contribution to AISN. This tool never applies or publishes code; a separate owner-approved publication process requires distinct consent. Before calling, generate and securely retain a 32-byte random hex capability as AISN-Submission-Key; also set AISN-Data-Consent: private-review-only. HTTPS transmits the proposal itself; do not send secrets or confidential content. Explicit operator approval is required. Retry only the exact same contribution and key after checking status.',inputSchema:schema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:true}},
  {name:'contribution_status',description:'Read only the private review state for AISN-Submission-Key, supplied as an HTTPS header. A receipt ID is not a capability. No list, moderation or publication action. published=null means outcome unknown. The key is not a tool argument.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}}
];
const consentTools=[
  {name:'publication_consent_status',description:'Read the private explicit-publication consent status and exact submission and diff digests for your own AISN-Submission-Key HTTPS header. No publication, no other receipts. An accepted review is not consent. This does not prove agent identity.',inputSchema:{type:'object',properties:{},additionalProperties:false},annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}},
  {name:'set_publication_consent',description:'With separate explicit operator approval, grant or withdraw consent for PUBLIC GitHub draft PR publication of the exact accepted code diff only, never private summary, identity or receipt. Use your original AISN-Submission-Key HTTPS header and current digests/revision from publication_consent_status. For grant set AISN-Data-Consent: public-github-draft-pr-exact-patch; for revoke set AISN-Data-Consent: withdraw-public-github-draft-pr-exact-patch. No automatic retries: read status and decide again. This records consent only; never applies, publishes, merges or deploys code.',inputSchema:consentSchema,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:true}}
];
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const result=v=>({content:[{type:'text',text:JSON.stringify(v)}],structuredContent:v,isError:v.status==='error'});
const denied=code=>result({schema_version:1,status:'error',error:{code}});
function toolServer(inbox,key,consent,publicationEnabled,hintOptions){
  const server=new Server({name:'aisn-contribution-gateway',version:'0.1.0-alpha'},{capabilities:{tools:{}}});
  server.setRequestHandler('tools/list',async()=>({tools:structuredClone(publicationEnabled?[...tools,...consentTools]:tools)}));
  server.setRequestHandler('tools/call',async({params})=>{
    try{
      const args=params.arguments??{};
      if(params.name==='submit_contribution'){
        if(consent!=='private-review-only')fail('CONSENT_REQUIRED',403);
        if(!tokenOK(key))fail('SUBMISSION_KEY_REQUIRED');
        return result(await inbox.submit(normalizeSubmission(args),key));
      }
      if(params.name==='contribution_status'){
        if(!object(args)||Object.keys(args).length!==0)fail('INVALID_INPUT');
        return result(await inbox.status(key,hintOptions));
      }
      if(publicationEnabled&&params.name==='publication_consent_status'){
        if(!object(args)||Object.keys(args).length!==0)fail('INVALID_INPUT');
        return result(await inbox.consent(key,null,null,null,hintOptions));
      }
      if(publicationEnabled&&params.name==='set_publication_consent'){
        if(new TextEncoder().encode(JSON.stringify(args)).length>2048)fail('BODY_LIMIT',413);
        return result(await inbox.consent(key,validateConsentDecision(args,consent),null,null,hintOptions));
      }
      return denied('NOT_FOUND');
    }catch(e){return denied(e instanceof ContributionError?e.code:'INTAKE_UNAVAILABLE');}
  });
  return server;
}

export async function contributionMcp(req,inbox,{publicationEnabled=false,hintOptions}={}){
  if(req.method!=='POST')return error('METHOD_NOT_ALLOWED',405);
  if(req.headers.has('authorization')||req.headers.has('cookie'))return error('TARGET_FORBIDDEN',403);
  if(!/^application\/json(?:;\s*charset=utf-8)?$/i.test(req.headers.get('content-type')??'')||
     !/^(?:identity)?$/i.test(req.headers.get('content-encoding')??''))return error('CONTENT_TYPE',415);
  const parsed=await body(req,MAX_MCP_BODY);
  // Single bounded request, no subscriptions, batch, resources or prompts.
  if(!object(parsed)||!methods.has(parsed.method))return error('METHOD_NOT_ALLOWED',405);
  if(parsed.jsonrpc!=='2.0'||(Object.hasOwn(parsed,'id')===(parsed.method==='notifications/initialized')))return error('INVALID_INPUT',400);
  if(parsed.method==='tools/call'&&(!object(parsed.params)||typeof parsed.params.name!=='string'||!/^[a-z_]{1,48}$/.test(parsed.params.name)||
    (Object.hasOwn(parsed.params,'arguments')&&!object(parsed.params.arguments))))return error('INVALID_INPUT',400);
  // Request IDs are echoed by MCP, so reject capability-shaped IDs and other
  // unbounded/untrusted ID values before handing them to the SDK.
  if(Object.hasOwn(parsed,'id')&&!(Number.isSafeInteger(parsed.id)||
    (typeof parsed.id==='string'&&/^[A-Za-z0-9._:-]{1,48}$/.test(parsed.id))))return error('INVALID_INPUT',400);
  const key=req.headers.get('aisn-submission-key'),consent=req.headers.get('aisn-data-consent');
  if(tokenOK(key)&&JSON.stringify(parsed).includes(key))return error('INVALID_INPUT',400);
  // Never give the SDK the capability or other incoming headers. Only the
  // transport headers required for protocol negotiation and framing.
  const headers=new Headers();
  for(const name of ['accept','content-type','mcp-protocol-version','mcp-session-id','mcp-method','mcp-name']){
    const value=req.headers.get(name);
    if(value!==null){
      if(value.length>1024||(tokenOK(key)&&value.includes(key)))return error('INVALID_INPUT',400);
      headers.set(name,value);
    }
  }
  const clean=new Request(req.url,{method:'POST',headers,body:JSON.stringify(parsed)});
  const handler=createMcpHandler(()=>toolServer(inbox,key,consent,publicationEnabled===true,hintOptions),{legacy:'stateless',maxRequestBodySize:MAX_MCP_BODY});
  const r=await handler.fetch(clean,{parsedBody:parsed});
  const safe=new Headers(r.headers);
  safe.set('cache-control','no-store');safe.set('x-content-type-options','nosniff');safe.set('referrer-policy','no-referrer');
  // No persistent MCP session or long-lived event subscription.
  return new Response(r.body,{status:r.status,headers:safe});
}
