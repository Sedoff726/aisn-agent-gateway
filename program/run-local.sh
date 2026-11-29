#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
export PATH="$HOME/.cargo/bin:$HOME/.local/share/solana/install/active_release/bin:$PATH"
for command in cargo rustc solana-test-validator node npm timeout; do command -v "$command" >/dev/null; done
rustc --version
cargo --version
solana-test-validator --version
cargo build-sbf --version
# Keep generated locks; never claim reproduction before the first actual resolution.
if [[ ! -f Cargo.lock ]]; then cargo generate-lockfile; fi
cargo test --locked
cargo build-sbf -- --locked
so="$PWD/target/deploy/aisn_self_test.so"
test -s "$so"
sha256sum "$so" ../idl/aisn-self-test.native.v1.json Cargo.lock
(
  cd local-tests
  if [[ ! -f package-lock.json ]]; then
    npm install --package-lock-only --ignore-scripts --no-audit --no-fund
  fi
  npm ci --ignore-scripts --no-audit --no-fund
)
# Use a new program address, never any user's keypair. The secret is discarded in memory.
program_id=$(cd local-tests && node --input-type=module -e 'import {Keypair} from "@solana/web3.js"; console.log((await Keypair.generate()).publicKey.toBase58())')
# Ensure the RPC, websocket and faucet ports are not occupied before launching.
node --input-type=module <<'JS'
import net from 'node:net';
for (const port of [18899,18900,19900]) {
  await new Promise((resolve,reject)=>{
    const s=net.createServer();s.once('error',reject);s.listen(port,'127.0.0.1',()=>s.close(resolve));
  });
}
JS
umask 077
mkdir -p local-evidence
work=$(mktemp -d)
pid=''
cleanup() {
  local status=$?
  trap - EXIT
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  if [[ -f "$work/validator.log" ]]; then cp "$work/validator.log" local-evidence/validator.log; fi
  rm -rf -- "$work"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
solana-test-validator --ledger "$work/ledger" --bind-address 127.0.0.1 --rpc-port 18899 --faucet-port 19900 --bpf-program "$program_id" "$so" > "$work/validator.log" 2>&1 &
pid=$!
# No public RPC; no persistent ledger or external wallet; timeout covers SDK calls.
timeout --kill-after=5s 240s node local-tests/validator.mjs "$program_id" | tee local-evidence/test-result.txt
kill -0 "$pid"
echo "WP03A LOCAL VALIDATOR PASS; Devnet remains NOT_RUN"
