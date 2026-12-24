#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'node:fs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const readJson = path => JSON.parse(read(path));
const { $schema, title, ...envelope } = readJson('schema/response.envelope.json');
const methods = envelope.properties.evidence.properties.rpc_methods.items.enum;
const errors = envelope.properties.error.anyOf.find(x => x.type === 'object').properties.code.enum;
const targets = {
  inspect: 'Compact account or transaction data returned by Gateway. Identifiers, type and detail depend on the target.',
  discover: 'Public program metadata returned by Gateway. Deployment and IDL details are present only when available.',
};
const contract = Object.fromEntries(Object.entries(targets).map(([operation, description]) => {
  const shape = structuredClone(envelope);
  shape.properties.operation = { const: operation };
  shape.properties.result.description = description;
  for (const field of [shape.properties.evidence.properties.slots.items, ...Object.values(shape.properties.usage.properties)]) {
    if (!Object.hasOwn(field, 'maximum')) field.maximum = Number.MAX_SAFE_INTEGER;
  }
  return [operation, shape];
}));
const values = {
  LITE_ENVELOPES: contract,
  SDK_VERSION: envelope.properties.sdk_version.const,
  RPC_METHODS: methods,
  DOMAIN_CODES: errors,
};
const start = '// BEGIN GENERATED LITE OUTPUT CONTRACT';
const stop = '// END GENERATED LITE OUTPUT CONTRACT';
const source = read('clients/aisn-lite.mjs');
const a = source.indexOf(start), b = source.indexOf(stop);
if (a < 0 || b <= a || source.lastIndexOf(start) !== a || source.lastIndexOf(stop) !== b) {
  throw Error('Expected exactly one generated contract block');
}
const generated = start + '\n' + Object.entries(values).map(([name,value]) =>
  'const ' + name + ' = ' + JSON.stringify(value) + ';').join('\n') + '\n' + stop;
const result = source.slice(0,a) + generated + source.slice(b+stop.length);
if (process.argv.length === 2 || process.argv[2] === '--check' && process.argv.length === 3) {
  if (result !== source) {
    console.error('Lite contract is stale. Run node scripts/generate-lite-output-schema.mjs --write');
    process.exitCode = 1;
  }
} else if (process.argv[2] === '--write' && process.argv.length === 3) {
  writeFileSync(new URL('../clients/aisn-lite.mjs',import.meta.url),result);
} else {
  throw Error('Use --check or --write');
}
