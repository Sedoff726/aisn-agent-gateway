# WP10.3B — REST Worker candidate, offline only

No deployment, external RPC, signer, custody, funding calls or remote MCP endpoint. Uses the accepted shared transport core. The Worker export has **no quota binding and cannot make RPC calls**. The injected reservation and RPC functions are an internal test seam; they are not supplied by request bodies or environment. WP10.3D must provide strict durable admission before any live RPC. The initial Wrangler configuration disables workers.dev, preview URLs and observability; no route or credential is configured. Do not deploy.

## Routes and contract

- GET /health: local readiness and fixed version/network; not remote live health/chain attestation.
- GET /v1/capabilities: seven tools with exact shared schemas, remote descriptions, availability and data notice. MCP is not available yet.
- POST /v1/tools/{operation}: bounded application/json; SDK v1 envelope on a parsed tool invocation, including tool errors. Transport errors are HTTP 400/403/404/405/408/413/415/429/503/500 with fixed codes. No CORS wildcard, cache disabled.
- Deployment URL must use HTTPS and match configured AISN_REMOTE_HOST; Host if supplied and Origin if supplied must agree, no query. No arbitrary URL, forwarding headers, client credentials or path relay. For simulate and prepare_feedback explicit header AISN-Data-Consent: public-test-only acknowledges transmission; this is not proof of authorization. Do not send confidential inputs.
- Only exact operator-configured Helius Devnet URL (AISN_REMOTE_RPC_URL secret), no fallback. All five possible RPC methods already restricted by SDK; secondary guard checks endpoint, POST, call count, method order, no redirects or inbound header propagation. SDK verifies genesis before other RPC. 4 max calls, retries 0, 15s SDK deadline, 8 KiB normalized output; upstream cap remains SDK 2 MiB. Input 64 KiB streamed, strict UTF-8 JSON, five-second input deadline; 2s reservation deadline. Reserve 4 calls conservatively before execution, no refund; lack of admission refuses network operations. No production quota values approved in this stage.

## Verification

Run npm run build and node --test tests/remote-rest.test.mjs from repository root. Uses only in-process Request/Response and synthetic RPC; exercises all seven operations and denial paths. Full Node and Python suites unchanged. Does not establish workerd runtime compatibility. No Wrangler/workerd is installed in the development sandbox; if already available on owner WSL, the next gate is local bundling and local-only runtime smoke with no real secret and no public deploy. Do not install or contact Cloudflare automatically. The Wrangler config is isolated in packages/remote and has no Sponsor bindings.

Official platform reference: https://developers.cloudflare.com/workers/runtime-apis/request/ ; https://developers.cloudflare.com/workers/local-development/ ; https://developers.cloudflare.com/workers/versions-and-deployments/preview-urls/ . Local development alone does not block outbound fetch; the default Worker explicitly does.
