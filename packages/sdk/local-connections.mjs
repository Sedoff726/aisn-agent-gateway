// Explicit trusted-operator API in a built AISN Full workspace, not a standalone npm distribution.
// Never expose credential resolution, transport construction or registry admin as MCP tools.
export {selectedLocalSurface as openLocalSession} from '../local-connections/session.mjs';
export {readProfile,resolveCredential} from '../local-connections/registry.mjs';
export {createConnectionTransport,testConnection} from '../local-connections/transport.mjs';

// AC05: opt-in, trusted process only; not a persisted profile or MCP tool.
export {createLocalLeaseAuthority,createRegisteredLeaseAuthority,AC05_LEASE_CONTRACT} from '../local-connections/lease.mjs';
export {terminalLeaseApproval} from '../local-connections/lease-approval.mjs';

// User-operated runner; serve is a trusted host adapter, not model input.
export {runOperatorSession} from '../local-connections/operator-launcher.mjs';
