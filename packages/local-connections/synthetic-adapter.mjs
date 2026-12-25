// Reviewed, inert extension example; it cannot select a Solana connection or run native code.
// No discovery registration, network default or agent-facing HTTP tool.
export const syntheticAdapter=Object.freeze({
  id:'synthetic-read-v1', version:1, network:'synthetic-local', protocol:'json-rpc/2',
  auth:Object.freeze(['none','bearer']), scopes:Object.freeze(['read']), probe:'fixture.version',
  operations:Object.freeze({version:Object.freeze(['fixture.version'])}),
  ceilings:Object.freeze({version:1}),
  checkProbe:value=>value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===1 && value.version===1,
});
