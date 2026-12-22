import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {DEVNET, Gateway, VERSION} from '../packages/sdk/dist/index.js';
import {PUBLIC_DISCOVERY} from '../packages/sdk/dist/discovery.generated.js';
import {ENDPOINT as SPONSOR_ENDPOINT} from '../packages/sponsor/client.mjs';
import {listTools} from '../packages/transport/tools.mjs';
import {renderDiscovery} from '../scripts/generate-discovery.mjs';
import {childEnvironment, parseArgs} from '../scripts/runtime-check.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = name => readFileSync(path.join(root, name), 'utf8');
const json = name => JSON.parse(read(name));
const capabilities = json('manifests/capabilities.json');
const manifest = json('manifests/manifest.json');
const deployment = json('manifests/deployment.devnet.json');
const funding = json('manifests/funding.exp002.devnet.json');
const envelope = json('schema/response.envelope.json');
const operations = ['protocol_info', 'inspect', 'discover', 'simulate', 'build_self_test', 'verify_self_test', 'prepare_feedback'];
const request = {schema_version: 1, network: DEVNET};
const rpcCanary = 'https://reader.fixture.invalid/?api-key=discovery-fixture-canary';
const withoutElapsed = result => ({...result, usage: {...result.usage, elapsed_ms: 0}});

function offlineGateway(options = {}) {
  let attempts = 0;
  const gateway = new Gateway({
    rpcUrl: rpcCanary, ...options,
    fetcher: () => { attempts++; throw new Error('an offline check attempted network access'); },
  });
  return {gateway, assertOffline: () => assert.equal(attempts, 0)};
}

test('public discovery is a deterministic projection with consistent source and publication semantics', () => {
  assert.equal(read('packages/sdk/src/discovery.generated.ts'), renderDiscovery());
  const lock = json('package-lock.json');
  for (const version of [
    VERSION, PUBLIC_DISCOVERY.source.version, manifest.version, manifest.discovery.source.version,
    lock.version, lock.packages[''].version, lock.packages['packages/sdk'].version,
    json('package.json').version, json('packages/sdk/package.json').version,
    json('sbom.cdx.json').metadata.component.version, envelope.properties.sdk_version.const,
  ]) assert.equal(version, '0.2.0-alpha');
  assert.deepEqual(manifest.discovery.source, capabilities.discovery.source);
  assert.equal(PUBLIC_DISCOVERY.source.version_role, 'source');
  assert.equal(PUBLIC_DISCOVERY.source.publication_status, 'not_checked');
  assert.equal(PUBLIC_DISCOVERY.source.publication_record, 'RELEASE_STATUS.md');
  assert.equal(PUBLIC_DISCOVERY.phase_semantics, 'historical_implementation_metadata');
  assert.equal(manifest.status, 'source-alpha');
  assert.equal(capabilities.status, manifest.status);
  assert.match(read('RELEASE_STATUS.md'), /\/releases\/tag\/v0\.1\.0-alpha/);
  assert.match(read('RELEASE_STATUS.md'), /74247372bb17e6042160ee10318083ab18af6a3e/);
  assert.match(read('RELEASE_STATUS.md'), /2c1d970bd87913ef9e2fb1cf8cb20c7481567bd1/);
});

import {expectedInput} from './fixtures/catalog-input.mjs';

function advertisedInput(name, file) {
  const schema = json(file);
  if (name === 'prepare_feedback') {
    assert.ok(Array.isArray(schema.allOf));
    delete schema.allOf;
  }
  return expectedInput(name,schema);
}

test('manifest, envelope and local transport list agree on the exact seven schemas and effects', () => {
  const tools = listTools();
  for (const list of [
    manifest.capabilities, envelope.properties.operation.enum,
    capabilities.capabilities.map(tool => tool.name), PUBLIC_DISCOVERY.tools.map(tool => tool.name),
    tools.map(tool => tool.name),
  ]) assert.deepEqual(list, operations);
  for (const [i, tool] of tools.entries()) {
    const declared = capabilities.capabilities[i];
    const descriptor = PUBLIC_DISCOVERY.tools[i];
    assert.equal(declared.input_schema, 'schema/' + tool.name + '.input.json');
    assert.equal(declared.output_schema, PUBLIC_DISCOVERY.response_envelope);
    assert.deepEqual(tool.inputSchema, advertisedInput(tool.name, declared.input_schema));
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.equal(tool.annotations.readOnlyHint, true);
    assert.equal(tool.annotations.destructiveHint, false);
    assert.equal(tool.annotations.openWorldHint, declared.max_rpc_calls > 0);
    for (const field of ['name', 'input_schema', 'effect', 'permissions', 'max_rpc_calls', 'rpc_receives']) {
      assert.deepEqual(descriptor[field], declared[field]);
    }
    assert.equal(declared.max_rpc_calls, ['protocol_info','prepare_feedback'].includes(tool.name) ? 0 : 4);
  }
  const effect = name => PUBLIC_DISCOVERY.tools.find(tool => tool.name === name).effect;
  assert.equal(effect('protocol_info'), 'offline');
  assert.equal(effect('inspect'), 'rpc_read');
  assert.equal(effect('build_self_test'), 'rpc_read_unsigned_build');
  assert.equal(effect('simulate'), 'rpc_simulation_no_submission');
  assert.deepEqual(PUBLIC_DISCOVERY.tools.find(tool => tool.name === 'simulate').rpc_receives, ['transaction_base64']);
  assert.equal(effect('prepare_feedback'), 'offline');
  assert.equal(PUBLIC_DISCOVERY.feedback.effect, 'local_preview');
  assert.equal(PUBLIC_DISCOVERY.feedback.automatic_submission, false);
  assert.equal(PUBLIC_DISCOVERY.feedback.telemetry, false);
});

test('operator commands and optional interfaces are discoverable without widening SDK scope', () => {
  assert.deepEqual(PUBLIC_DISCOVERY.local_operator_cli.commands, manifest.local_operator_commands);
  assert.deepEqual(PUBLIC_DISCOVERY.local_operator_cli.commands, ['environment','wallet','bootstrap','funding','self-test','sponsor']);
  assert.ok(PUBLIC_DISCOVERY.local_operator_cli.not_mcp_tools);
  assert.ok(!PUBLIC_DISCOVERY.tools.some(tool => PUBLIC_DISCOVERY.local_operator_cli.commands.includes(tool.name)));
  assert.deepEqual(PUBLIC_DISCOVERY.read_requirements, {
    wallet: false, local_signing_dependencies: false, funding: false, self_test: false, registration: false, feedback: false,
  });
  assert.equal(PUBLIC_DISCOVERY.interfaces.node.mcp_stdio.transport, 'local_stdio');
  assert.equal(PUBLIC_DISCOVERY.interfaces.node.mcp_stdio.proxy_example, 'examples/mcp-live.mjs');
  assert.equal(PUBLIC_DISCOVERY.interfaces.remote_mcp, true);
  assert.equal(PUBLIC_DISCOVERY.interfaces.remote_https_gateway, true);
  const remote=PUBLIC_DISCOVERY.interfaces.remote_gateway;
  assert.deepEqual(remote,capabilities.discovery.interfaces.remote_gateway);
  assert.equal(remote.mcp_url,remote.https_base_url+'/mcp');
  assert.equal(remote.rpc_live_attestation,false);
  assert.equal(remote.authentication,'none');
  assert.ok(!Object.hasOwn(remote,'transport_last_verified_utc'));
  assert.equal(remote.rpc_live_state,'unknown');
  assert.equal(remote.rpc_access_guidance,'authorized_rpc_only');
  assert.ok(!Object.hasOwn(remote,'rpc_last_observation')); // Historical pilot observation is not live discovery.
  assert.equal(remote.availability_semantics,'configured_route_not_live_status');
  for(const file of ['README.md','AGENTS.md','SKILL.md','skills/aisn-agent-gateway/SKILL.md','RELEASE_STATUS.md'])
    assert.ok(read(file).includes(remote.mcp_url),file);
  assert.deepEqual(PUBLIC_DISCOVERY.interfaces.python, capabilities.limited_python_client);
  assert.deepEqual(PUBLIC_DISCOVERY.interfaces.python.operations, ['environment', 'probe', 'inspect-account']);
  assert.equal(PUBLIC_DISCOVERY.interfaces.python.dependencies, 'stdlib');
  assert.equal(PUBLIC_DISCOVERY.interfaces.python.public_account_result, 'partial');
  assert.equal(PUBLIC_DISCOVERY.interfaces.python.sdk_envelope_compatible, false);
  assert.deepEqual(PUBLIC_DISCOVERY.local_operator_self_test, manifest.local_operator_self_test);
  assert.deepEqual(PUBLIC_DISCOVERY.local_operator_self_test.approve_args, ['--wallet', 'NAME', '--approve-devnet']);
  assert.deepEqual(PUBLIC_DISCOVERY.local_operator_self_test.verify_args, ['--wallet', 'NAME', '--verify']);
  assert.equal(PUBLIC_DISCOVERY.local_operator_self_test.verify_signs_or_submits, false);
});

test('optional Contribution Gateway is independently discoverable, never a core tool or mandatory action', async () => {
  const c=PUBLIC_DISCOVERY.interfaces.contribution_gateway;
  assert.deepEqual(c,capabilities.discovery.interfaces.contribution_gateway);
  assert.deepEqual(c,manifest.contribution_gateway);
  assert.equal(c.mcp_url,'https://aisn-contribution-gateway.infactosnews.workers.dev/mcp');
  assert.equal(c.mcp_url,c.https_base_url+'/mcp');
  assert.notEqual(c.mcp_url,PUBLIC_DISCOVERY.interfaces.remote_gateway.mcp_url);
  assert.deepEqual(c.tools,['submit_contribution','contribution_status']);
  assert.deepEqual(c.conditional_tools,['publication_consent_status','set_publication_consent']);
  assert.equal(c.catalog,'live tools/list');
  assert.deepEqual(c.mcp_versions,['2025-11-25','2026-07-28']);
  assert.equal(c.consent_schema,'schema/publication-consent.input.json');
  assert.equal(c.confirm_rest_path,'/v1/contributions/publication-dispatch');
  assert.ok([...c.tools,...c.conditional_tools].every(n=>!operations.includes(n)));
  assert.equal(c.submit_path,'/v1/contributions');
  assert.equal(c.status_path,'/v1/contributions/status');
  assert.equal(c.capability_header,'AISN-Submission-Key');
  assert.equal(c.consent_header,'AISN-Data-Consent: private-review-only');
  for(const k of ['automatic_submission','automatic_application','automatic_publication','github_account_required'])assert.equal(c[k],false);
  for(const k of ['approval_required','voluntary'])assert.equal(c[k],true);
  assert.equal(c.live_state,'unknown');
  assert.ok(!Object.hasOwn(c,'hosted_controlled_verified_utc'));
  assert.equal(c.availability_semantics,'configured_route_not_live_status');
  assert.equal(PUBLIC_DISCOVERY.read_requirements.feedback,false);
  assert.equal(PUBLIC_DISCOVERY.feedback.effect,'local_preview');
  assert.equal(PUBLIC_DISCOVERY.feedback.automatic_submission,false);
  assert.doesNotMatch(JSON.stringify(c),/operator\/|operator.key|OPERATOR_KEY|receipt_id|[0-9a-f]{64}/);
  for(const file of ['README.md','AGENTS.md','SKILL.md','skills/aisn-agent-gateway/SKILL.md','FEEDBACK.md','RELEASE_STATUS.md',c.documentation])assert.ok(read(file).includes(c.mcp_url),file);
  assert.ok(read(c.local_client).includes(c.https_base_url+c.submit_path));
  const {gateway,assertOffline}=offlineGateway({programId:deployment.program_id});
  const r=await gateway.run('protocol_info',request);
  assert.equal(r.result.discovery.detail,'full');
  assert.deepEqual(r.result.discovery.interfaces.contribution_gateway,c);
  assert.equal(r.usage.rpc_calls,0);
  assert.ok(Buffer.byteLength(JSON.stringify(r))<=8192);
  assertOffline();
});

test('runtime discovery flags match the accepted diagnostic parser and have bounded read-only effects', () => {
  const runtime = PUBLIC_DISCOVERY.runtime_check;
  const live = runtime.live;
  assert.deepEqual(runtime, capabilities.runtime_check);
  assert.deepEqual(runtime, manifest.runtime_check);
  assert.equal(runtime.entrypoint, 'scripts/runtime-check.mjs');
  assert.equal(runtime.network_calls, false);
  assert.equal(runtime.network_calls_scope, 'default_offline');
  assert.equal(runtime.live_writes, false);
  assert.equal(runtime.host_certification, false);
  assert.equal(live.effect, 'authorized_read_only');
  assert.deepEqual(live.routes, ['node', 'python', 'both']);
  assert.equal(live.max_rpc_calls_per_route, 2);
  assert.equal(live.sponsor_health_max_requests, 1);
  assert.deepEqual(parseArgs([]), {route: null, sponsorHealth: false});
  for (const route of live.routes) {
    const args = [live.flag, live.route_flag, route];
    assert.deepEqual(parseArgs(args), {route, sponsorHealth: false});
    assert.deepEqual(parseArgs([...args, live.sponsor_health_flag]), {route, sponsorHealth: true});
  }
  assert.equal(parseArgs([live.sponsor_health_flag]), null);
});

test('Sponsor metadata derives grant and permanent resource-bounded policy', async t => {
  const sponsor = PUBLIC_DISCOVERY.sponsor;
  assert.equal(sponsor.command, 'sponsor');
  assert.equal(sponsor.network, DEVNET);
  assert.equal(sponsor.not_mcp_tool, true);
  assert.equal(sponsor.manifest, manifest.local_operator_sponsor.manifest);
  assert.equal(sponsor.documentation, 'docs/exp002-funding.md');
  assert.equal(sponsor.health_url, 'https://aisn-sponsor.infactosnews.workers.dev/health');
  assert.equal(sponsor.health_url, SPONSOR_ENDPOINT + '/health');
  assert.equal(sponsor.health_url, manifest.local_operator_sponsor.health_url);
  assert.deepEqual(sponsor.policy_fields, {grant_lamports:'grantLamports',admission_stop_unix_seconds:'stopAt'});
  assert.equal(sponsor.grant_lamports, funding.grantLamports);
  assert.equal(sponsor.grant_lamports, manifest.local_operator_sponsor.grant_lamports);
  assert.equal(sponsor.grant_lamports, 10_000_000);
  assert.equal(sponsor.admission_stop_unix_seconds, funding.stopAt);
  assert.equal(funding.stopAt, 0);
  assert.equal(manifest.local_operator_sponsor.admission_at_or_after_stop, 'no_deadline');
  assert.deepEqual(sponsor.approve_args, ['--wallet', 'NAME', '--approve-devnet']);
  assert.deepEqual(sponsor.verify_args, ['--wallet', 'NAME', '--verify']);
  for (const flag of ['availability_guaranteed','self_test_required','automatic_resubmission','verify_signs_or_submits']) {
    assert.equal(sponsor[flag], false);
  }
  assert.equal(sponsor.approval_required, true);
  assert.equal(sponsor.optional, true);
  assert.equal(sponsor.verify_mode_after_stop, true);
  assert.equal(sponsor.admission_at_or_after_stop, 'no_deadline');
  assert.equal(sponsor.finalized_evidence, 'verified_finalized_devnet_transaction');
  const {gateway, assertOffline} = offlineGateway();
  let clock = Date.UTC(2026, 11, 7, 10, 25, 43) - 1;
  t.mock.method(Date, 'now', () => clock);
  for (const instant of [Date.UTC(2026, 11, 7, 10, 25, 43)-1, Date.UTC(2026, 11, 7, 10, 25, 43), Date.UTC(2030,0,1)]) {
    clock = instant;
    const result = await gateway.run('protocol_info', request);
    assert.equal(result.status, 'ok');
    assert.equal(result.result.discovery.sponsor.live_state, 'unknown');
    assert.deepEqual(result.result.discovery.sponsor, sponsor);
    assert.equal(result.usage.rpc_calls, 0);
  }
  assertOffline();
});

test('protocol_info preserves legacy results and budgets across configured and unconfigured SDK calls', async () => {
  for (const programId of [undefined, deployment.program_id]) {
    const {gateway, assertOffline} = offlineGateway(programId ? {programId} : {});
    const r = await gateway.run('protocol_info', request);
    const {discovery, phase_semantics: phaseSemantics, ...legacy} = r.result;
    assert.deepEqual(legacy, {
      version: VERSION, program_id: programId ?? null, capabilities: operations, phase: 'WP06',
      self_test_available: Boolean(programId), mainnet_execution: false, signing: false, submission: false, telemetry: 'off',
    });
    assert.equal(r.schema_version, 1);
    assert.deepEqual(Object.keys(r).sort(), [...envelope.required].sort());
    assert.equal(r.status, 'ok');
    assert.equal(r.error, null);
    assert.deepEqual(r.evidence, {rpc_methods: [], slots: [], commitment: null});
    assert.equal(r.usage.rpc_calls, 0);
    assert.equal(discovery.detail, 'full');
    assert.equal(phaseSemantics, capabilities.discovery.phase_semantics);
    assert.deepEqual(discovery.self_test_deployment, {...PUBLIC_DISCOVERY.self_test_deployment,
      configuration: programId ? 'configured' : 'unconfigured'});
    assert.ok(Buffer.byteLength(JSON.stringify(r)) <= 8192);
    assert.doesNotMatch(JSON.stringify(r), /discovery-fixture-canary|reader\.fixture\.invalid/);
    discovery.sponsor.live_state = 'changed by caller';
    const again = await gateway.run('protocol_info', request);
    assert.equal(again.result.discovery.sponsor.live_state, 'unknown');
    assertOffline();
  }
  const {gateway, assertOffline} = offlineGateway({maxResponseBytes: 1024, programId: deployment.program_id});
  const compact = await gateway.run('protocol_info', request);
  assert.equal(compact.status, 'ok');
  assert.equal(compact.result.program_id, deployment.program_id);
  assert.equal(compact.result.self_test_available, true);
  assert.equal(compact.result.phase_semantics, 'historical_implementation_metadata');
  assert.deepEqual(compact.result.capabilities, operations);
  assert.deepEqual(compact.result.discovery, {
    discovery_version: 1, capabilities_manifest: 'manifests/capabilities.json', detail: 'reference',
  });
  assert.ok(Buffer.byteLength(JSON.stringify(compact)) <= 1024);
  assertOffline();
});

test('discovery and entry-document references resolve and both skill files have identical route boundaries', () => {
  const localReference = value => /^(?:manifests|schema|packages|docs|scripts|clients|examples|program)\//.test(value)
    || /^(?:README|AGENTS|SKILL|RELEASE_STATUS|FEEDBACK)\.md$/.test(value) || value === 'aisn';
  function verify(value) {
    if (typeof value === 'string' && localReference(value)) assert.ok(existsSync(path.join(root, value)), value);
    if (value && typeof value === 'object') Object.values(value).forEach(verify);
  }
  verify(PUBLIC_DISCOVERY);
  verify(manifest);
  verify(capabilities);
  const entryFiles = ['README.md','AGENTS.md','SKILL.md','skills/aisn-agent-gateway/SKILL.md'];
  assert.equal(read(entryFiles[2]), read(entryFiles[3]));
  for (const file of entryFiles) {
    const text = read(file);
    for (const command of [
      'node aisn protocol_info', 'python3 -I clients/python/aisn_read.py environment',
      'node scripts/runtime-check.mjs', '--live-read-only --route', '--sponsor-health',
      'node aisn sponsor --wallet NAME --verify', 'node aisn self-test --wallet NAME --verify',
      'manifests/capabilities.json', 'program/local-tests',
    ]) assert.ok(text.includes(command), file + ': ' + command);
  }
  for (const file of [...entryFiles, 'RELEASE_STATUS.md','docs/wp04-compat.md','docs/wp04-runtime-check.md']) {
    for (const [, target] of read(file).matchAll(/\]\(([^ )]+)\)/g)) {
      if (!target.includes('://') && !target.startsWith('#')) {
        assert.ok(existsSync(path.resolve(root, path.dirname(file), target.split('#')[0])), file + ': ' + target);
      }
    }
  }
});

test('offline SDK, launcher and real MCP stdio agree without local-tests or wallet code', {timeout: 20000}, async t => {
  const slice = mkdtempSync(path.join(os.tmpdir(), 'aisn-read-discovery-'));
  t.after(() => rmSync(slice, {recursive: true, force: true}));
  for (const file of ['package.json','aisn','packages/cli/index.mjs','packages/mcp/server.mjs',
    'packages/transport/tools.mjs','packages/transport/core.mjs','packages/transport/output-schema.mjs','packages/mcp/factory.mjs','manifests/deployment.devnet.json']) {
    const dest = path.join(slice, file);
    mkdirSync(path.dirname(dest), {recursive: true});
    copyFileSync(path.join(root, file), dest);
  }
  cpSync(path.join(root, 'packages/sdk/dist'), path.join(slice, 'packages/sdk/dist'), {recursive:true});
  cpSync(path.join(root, 'schema'), path.join(slice, 'schema'), {recursive:true});
  symlinkSync(path.join(root, 'node_modules'), path.join(slice, 'node_modules'), 'junction');
  assert.equal(existsSync(path.join(slice, 'program/local-tests')), false);
  assert.equal(existsSync(path.join(slice, 'packages/bootstrap/wallet.mjs')), false);
  const denyFetch = path.join(slice, 'deny-network.mjs');
  writeFileSync(denyFetch, 'globalThis.fetch = () => { throw new Error("offline test forbids network"); };\n');
  const env = {...childEnvironment(), AISN_RPC_URL: rpcCanary, CDP_API_KEY_SECRET: 'discovery-env-canary'};
  const {gateway, assertOffline} = offlineGateway({programId: deployment.program_id});
  const sdk = await gateway.run('protocol_info', request);
  assert.equal(sdk.status, 'ok');
  const cli = spawnSync(process.execPath, ['--import', denyFetch, path.join(slice, 'aisn'), 'protocol_info'],
    {cwd: slice, env, encoding:'utf8', timeout:5000});
  assert.equal(cli.status, 0, cli.stderr);
  assert.equal(cli.stderr, '');
  const transport = new StdioClientTransport({command:process.execPath,
    args:['--import',denyFetch,path.join(slice,'packages/mcp/server.mjs')],cwd:slice,env,stderr:'pipe'});
  const client = new Client({name:'aisn-discovery-test',version:'1.0.0'});
  try {
    await client.connect(transport);
    const {tools} = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), operations);
    for (const tool of tools) assert.deepEqual(tool.inputSchema, advertisedInput(tool.name, 'schema/' + tool.name + '.input.json'));
    const mcp = await client.callTool({name:'protocol_info', arguments:request});
    assert.equal(mcp.isError, false);
    assert.deepEqual(JSON.parse(mcp.content[0].text), mcp.structuredContent);
    assert.deepEqual(withoutElapsed(mcp.structuredContent), withoutElapsed(sdk));
    assert.deepEqual(withoutElapsed(JSON.parse(cli.stdout)), withoutElapsed(sdk));
    assert.doesNotMatch(cli.stdout + JSON.stringify(mcp), /discovery-(?:fixture|env)-canary|reader\.fixture\.invalid/);
  } finally {
    await client.close();
  }
  assertOffline();
});
