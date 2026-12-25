// Shared catalog and invocation boundary. Only Web-standard APIs; no fs, env or stdio.
import { outputSchema } from './output-schema.mjs';
import { Gateway } from '../sdk/dist/index.js';
import protocolInfo from '../../schema/protocol_info.input.json' with { type: 'json' };
import inspect from '../../schema/inspect.input.json' with { type: 'json' };
import discover from '../../schema/discover.input.json' with { type: 'json' };
import simulate from '../../schema/simulate.input.json' with { type: 'json' };
import buildSelfTest from '../../schema/build_self_test.input.json' with { type: 'json' };
import verifySelfTest from '../../schema/verify_self_test.input.json' with { type: 'json' };
import prepareFeedback from '../../schema/prepare_feedback.input.json' with { type: 'json' };

// Some catalog importers reject root composition. Keep the full schema for
// domain validation and advertise only its unconditional shape.
const {allOf: feedbackConditions, ...feedbackInput} = prepareFeedback;
const feedbackRules = ' SECURITY returns private routing only. Send only schema_version, network, type and optionally sdk_version or public_posting_consent. Omit all details, even null. Other types require operation, goal_summary, expected and actual.';

const purpose = Object.freeze({
  protocol_info:'Check capabilities, version, deployment configuration and safety policy. No RPC; not a current availability test.',
  inspect:'Read compact account or transaction evidence for a public Devnet address or signature; unsupported details may be partial.',
  discover:'Read loader, upgrade authority and IDL status for one executable Devnet program address; not a program search. An unavailable IDL is reported as partial.',
  simulate:'Simulate authorized serialized legacy/v0 Devnet test bytes. Read execution_status and untrusted logs. The RPC replaces the blockhash and skips signature verification; never signs or submits.',
  build_self_test:'Build unsigned canonical Devnet self-test bytes for a public fee payer. Returns a challenge and transaction; never signs or submits. A separate submission would create a public event.',
  verify_self_test:'Check finalized canonical self-test evidence by Devnet signature, optionally matching signer and challenge. Verifies transaction evidence, not agent identity.',
  prepare_feedback:'Create a redacted voluntary feedback preview; no publication or RPC.'+feedbackRules,
});
const rpcTools=new Set(['inspect','discover','simulate','build_self_test','verify_self_test']);
const description=(name,remote)=>purpose[name]+(rpcTools.has(name)
  ? (remote?' Route: HTTPS to Gateway, then Gateway-configured Devnet RPC.':' Public inputs reach the configured Devnet RPC.')
  :remote&&name==='prepare_feedback'?' Input crosses HTTPS to the Gateway; omit private material.'
  :name==='prepare_feedback'?' Local only.':'');
export const instructions = Object.freeze({
  local:'Solana Devnet only. Use inspect for public accounts or transactions, discover for one program. No wallet, funding or self-test is needed for reads. RPC tools send inputs to the configured endpoint. Nothing signs or submits. Interpret status with evidence and warnings; partial is not complete proof.',
  remote:'Hosted Solana Devnet Gateway. Use inspect for public accounts or transactions, discover for one program. No wallet, funding or self-test is needed for reads. Public inputs cross HTTPS; RPC tools forward them subject to quota and consent. Nothing signs or submits. Check status, evidence and warnings; partial is not complete proof.',
});
const argumentHelp={
  target:'Public base58 Devnet address or transaction signature.',target_type:'Use auto unless the identifier kind is known.',detail:'Only the compact result is supported.',
  transaction_base64:'Base64 wire transaction; use only authorized public test bytes.',fee_payer:'Public key only; no wallet secret.',
  signature:'Public transaction signature to verify.',expected_signer:'Optional public signer to match.',expected_challenge:'Optional 16-byte challenge in lowercase hex.',
  type:'Report category; SECURITY accepts no descriptive fields.',operation:'Gateway operation the report concerns.',goal_summary:'Short redacted goal.',expected:'Expected behavior.',actual:'Observed behavior.',
  public_posting_consent:'Does not publish or authorize posting.',repro:'Optional public fixture ID and redacted steps.',sdk_version:'SDK version used for this report.',
  error_code:'Observed Gateway domain code, if any.',suggested_capability:'Optional public feature suggestion.',agent_model:'Optional model label, not an identifier.',
};
function describedInput(name,schema){
  const copy=structuredClone(schema);
  for(const [key,prop] of Object.entries(copy.properties)){
    const help=name==='discover'&&key==='target'?'Public base58 address of one executable Devnet program.':argumentHelp[key];
    if(help)prop.description=help;
  }
  return copy;
}

export const operations = Object.freeze(['protocol_info','inspect','discover','simulate','build_self_test','verify_self_test','prepare_feedback']);
const schemas = {protocol_info:protocolInfo, inspect, discover, simulate, build_self_test:buildSelfTest, verify_self_test:verifySelfTest, prepare_feedback:feedbackInput};
// Snapshot imported schemas once; callers receive independent mutable copies.
const catalog = operations.map(name => ({
  name, description:description(name,false), inputSchema:describedInput(name,schemas[name]), outputSchema:outputSchema(name),
  annotations:{readOnlyHint:true, destructiveHint:false, openWorldHint:rpcTools.has(name)}
}));

export function listTools({surface='local'}={}) {
  if (!['local','remote'].includes(surface)) throw new Error('Unknown tool catalog surface');
  const tools=structuredClone(catalog);
  if(surface==='remote') for(const tool of tools){
    tool.description=description(tool.name,true);
    // Preview has no RPC/mutation, but its supplied text reaches the remote Gateway.
    if(tool.name==='prepare_feedback')tool.annotations.openWorldHint=true;
    tool.outputSchema=outputSchema(tool.name,'remote');
  }
  return tools;
}

// Deployment and options are trusted operator inputs, never tool arguments.
// Remote adapters must supply their own explicit RPC policy and guarded fetcher.
export function createGatewayFromManifest(m, options={}) {
  if(!m||m.schema_version!==1||m.network!=='solana-devnet'||!['not_deployed','deployed'].includes(m.status)||(m.status==='not_deployed'&&m.program_id!==null)||(m.status==='deployed'&&(typeof m.program_id!=='string'||!m.deployment_signature||!m.deployment_epoch)))throw new Error('Invalid deployment manifest');
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(k=>!['rpcUrl','fetcher','timeoutMs','maxCalls','retries','maxResponseBytes'].includes(k)))throw new Error('Invalid gateway options');
  return new Gateway({...options,...(m.status==='deployed'?{programId:m.program_id}:{})});
}
export async function invoke(gateway, name, args) {
  if (!operations.includes(name)) throw new Error('Unknown tool');
  return gateway.run(name,args);
}
export function asMcpResult(envelope) { return {content:[{type:'text',text:JSON.stringify(envelope)}],structuredContent:envelope,isError:envelope.status==='error'}; }
