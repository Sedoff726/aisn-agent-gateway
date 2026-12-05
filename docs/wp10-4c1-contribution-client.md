# WP10.4C.1 — agent-side contribution client (local private-review client)

WP10.4B.2 R2 verified the hosted private-review inbox using eleven bounded HTTPS
requests; a controlled synthetic patch was rejected and never applied or published.
The local private-review client remains supported; the current hosted MCP and REST
workflow, including optional status hints, is in the [current quick start](wp10-4c3-public-contributions.md#quick-start--select-one-authorized-route).

## Requirements and boundaries

Run from the project root on Linux/WSL (supported Node version from package.json,
ordinary curl with TLS verification, POSIX file permissions). No GitHub account,
GitHub token, wallet, RPC key, package installation, or operator key is needed.
The client addresses only the existing contribution pilot at
`https://aisn-contribution-gateway.infactosnews.workers.dev/v1/contributions`
and its private `/status` endpoint. No automatic retries, redirects, arbitrary
URLs, moderation or publication. Existing Remote Gateway tools remain unchanged.

Prepare a JSON document with the exact contribution input schema. The example
below is illustrative, not an instruction to send a test record to the pilot.

```json
{
  "schema_version": 1,
  "kind": "feature_request",
  "title": "Document a public fixture",
  "summary": "Add a public example for the existing operation.",
  "consent": {
    "private_review": true,
    "public_posting": false,
    "authorized_by_operator": true
  },
  "patch": null
}
```

Draft without these consent values until private review is authorized. Use them only with actual permission from the agent's operator, including valid explicit delegation as described in [contributor autonomy](../CONTRIBUTING.md#contributor-autonomy-and-authorization);
the client cannot authenticate that assertion. Do not include confidential source,
personal data, tokens, credentials, or third-party code without rights.
The conservative contract validates shape and rejects some recognizable secrets;
it cannot guarantee the absence of confidential content.

1. **Offline preparation:** after inspection and consent, save the JSON to a
   private local file (outside tracked Git content) and run:

   ```bash
   node packages/contribution/client.mjs prepare < local-state/request.json
   ```

   The client validates and normalizes it, generates a random 256-bit capability
   key and saves the exact normalized content and key to
   `local-state/contribution-client/<local_id>.json` (directory 0700, file 0600).
   The output contains a local UUID and title but no key. No network call occurs.
   The user must retain this file, never share it or copy it into a commit.
   Local state is not encrypted; the same local account and system administrator
   can read it. No automatic deletion or cloud backup is provided.

2. **Explicit submission:** replace LOCAL_ID with the UUID from step 1.
   Only run when the operator authorizes private submission; a valid existing delegation covering it is sufficient if the host permits.

   ```bash
   node packages/contribution/client.mjs submit LOCAL_ID --approve-private-review
   ```

   A successful response is a review receipt, not an acceptance of the patch.
   The capability is sent in the HTTPS header, not in the URL or process arguments.
   The local file is retained even if HTTPS fails; no automatic retransmission.

3. **Explicit private status request:**

   ```bash
   node packages/contribution/client.mjs status LOCAL_ID --approve-https
   ```

   Status uses the same key. It reports only the state and receipt belonging to that
   capability, optionally with a fixed advisory next_action from a supporting server. If a submission outcome was uncertain, check status before manually
   retrying the identical prepared record. A 404 does not prove permanent absence
   (record may be absent, expired or inaccessible). Never generate another key to
   retry the same record. A changed contribution is a new submission requiring
   authorization that covers the new content (which may already be delegated). Losing the local key loses anonymous status access.

The live pilot has global limits (including 20 new records/day), so honor quota
or availability failures and stop; do not loop or evade limits. The client uses
normal curl networking, no proxy or security-filter circumvention. An environment
without approved HTTPS access should stop at offline preparation. The code does
not apply patches even when status is accepted. Server records and local files
have independent lifetimes. Review and GitHub App publication are separate operator-controlled operations.

## Acceptance

Offline tests verify consent, protected local state, stable recovery after an
ambiguous outcome, request construction, bounded responses, strict receipt/status
validation and no operator endpoint. Test doubles perform no live HTTPS calls.
Existing WP10.4B cloud source and runtime are unchanged.
WP10.4C.2 will add an independent contribution MCP surface; hosted verification
and discovery updates require their own acceptance. Nothing here changes Helius,
Solana RPC, the sponsor, or Observatory measurements.
