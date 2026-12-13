#!/usr/bin/env bash
# Supplemental candidate checks only; root build / legacy tests run separately.
set -euo pipefail
shopt -s nullglob
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
if [[ "$(id -u)" == 0 ]]; then
  echo 'STOP: ordinary candidate checks must not run as root' >&2
  exit 2
fi
failures=0
run() {
  printf 'RUN:'
  printf ' %q' "$@"
  printf '\n'
  if "$@"; then :; else
    printf 'FAILED: %s\n' "$*" >&2
    failures=$((failures+1))
  fi
}
t33=(tests/t33/*.test.mjs)
t4=(tests/t4/*.test.mjs)
py=(tests/t33/*.test.py)
if (( ${#t33[@]} == 0 || ${#t4[@]} == 0 || ${#py[@]} == 0 )); then
  echo 'STOP: missing candidate test suite' >&2
  exit 2
fi
run node scripts/generate-ams-schemas.mjs --check
run node scripts/generate-module-map.mjs --check
run node scripts/t33/m09-qualification-harness.mjs --offline
for script in scripts/reference-vertical.mjs scripts/m08-integration.mjs scripts/m10-integration.mjs packages/modules/fixture-catalog/demo.mjs; do
  run node "$script" --check
  run node "$script" --run
done
run node --test "${t33[@]}"
run node --test "${t4[@]}"
for test in "${py[@]}"; do
  run python3 -I -S "$test"
done
run python3 -I -S scripts/t33/wsl-fixture-roles.py --check
run python3 -I -S scripts/t33/wsl-proof-roles.py --check
run python3 -I -S scripts/t33/wsl-integrated-gate.py --check
run python3 -I -S scripts/t33/wsl-integrated-gate.py --f01-check
run python3 -I -S scripts/t33/wsl-vig-gate.py --check
run python3 -I -S scripts/t33/wsl-vig-gate.py --live-check
run python3 -I -S scripts/t33/wsl-rootfs-gate.py --check
run python3 -I -S scripts/t33/resource-gate.py --check
run python3 -I -S scripts/t33/qualification-preflight.py --self-test
run python3 -I -S scripts/t33/qualification-preflight.py --check
run python3 -I -S scripts/t33/m09-runtime-adapter.py --check
run python3 -I -S scripts/t33/m09-runtime-supervisor.py --check
run python3 -I -S scripts/t33/m09-qualification-preflight.py --check
run python3 -I -S scripts/t33/m09-cell-driver.py --check
if (( failures != 0 )); then
  printf 'RELEASE_OFFLINE_SUPPLEMENTAL FAIL; failed_commands=%d; protected qualification NOT_RUN; runtime admission DENIED\n' "$failures" >&2
  exit 1
fi
echo 'RELEASE_OFFLINE_SUPPLEMENTAL PASS; fixture/static only; protected qualification NOT_RUN; runtime admission DENIED'
