# Public Mainnet Read module (offline candidate)

This static module composes the existing SDK's explicit Mainnet Read profile.
The separate public capability contract is in manifests/capabilities.mainnet-read.json.
It is not a dynamically loaded AMS reference fixture or an admitted M09 module.
AMS shape validation and the synthetic reference registry remain unmodified; no
protected-runtime authority or independent effect verification is asserted.

Only inspect/discover are part of this candidate. No simulation, send, custody,
signing, wallet or sponsor action. The caller supplies an explicit approved
HTTPS provider; environment switches belong to the transport. The default local
and hosted Devnet surfaces remain separate. Hosted integration is on HOLD until
actual source and deployment are bound; configuration does not prove availability.
