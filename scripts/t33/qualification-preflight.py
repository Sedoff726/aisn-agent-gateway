#!/usr/bin/env python3
"""Read-only Linux capability inventory. Never qualifies a host or mutates cgroups."""
import json
import pathlib
import sys

REQUIRED = frozenset(("cpu", "memory", "pids", "io"))
ROOT = pathlib.Path("/sys/fs/cgroup")

def classify(controllers, enabled):
    if controllers is None or enabled is None:
        return "BLOCKED_OR_UNAVAILABLE", None, None
    missing = sorted(REQUIRED - controllers)
    disabled = sorted(REQUIRED - enabled)
    if missing or disabled:
        return "BLOCKED_PARENT_POLICY", missing, disabled
    # Capability presence is not delegation, ownership, or actual limits enforcement.
    return "NOT_ESTABLISHED", missing, disabled

def read_words(path):
    try:
        # Fixed kernel pseudo-files only; no paths supplied by callers.
        with path.open("r", encoding="ascii") as f:
            value = f.read(4097)
            if len(value) > 4096:
                return None
        return set(value.split())
    except (OSError, UnicodeError):
        return None

def self_test():
    assert classify(None, None)[0] == "BLOCKED_OR_UNAVAILABLE"
    assert classify(REQUIRED, set()) == ("BLOCKED_PARENT_POLICY", [], sorted(REQUIRED))
    assert classify(REQUIRED - {"io"}, REQUIRED - {"io"}) == ("BLOCKED_PARENT_POLICY", ["io"], ["io"])
    assert classify(REQUIRED, REQUIRED) == ("NOT_ESTABLISHED", [], [])
    print("B5B_PREFLIGHT_SELF_TEST PASS")

def main():
    if sys.argv[1:] == ["--self-test"]:
        self_test()
        return 0
    if sys.argv[1:] != ["--check"]:
        print("Usage: qualification-preflight.py --check | --self-test", file=sys.stderr)
        return 2
    if not sys.platform.startswith("linux"):
        controllers = enabled = None
    else:
        controllers = read_words(ROOT / "cgroup.controllers")
        enabled = read_words(ROOT / "cgroup.subtree_control")
    state, missing, disabled = classify(controllers, enabled)
    print("B5B_HOST_PREFLIGHT " + json.dumps({
        "root_cgroup_controller_inventory": state,
        "missing_controllers": missing,
        "disabled_at_parent": disabled,
        "delegated_subtree": "NOT_ESTABLISHED",
        "rootfs_isolation": "NOT_RUN",
        "resource_stress": "NOT_RUN",
        "full_qualification": "NOT_RUN",
        "host_policy_changes": 0,
        "production_operations": 0,
        "status": "INVENTORY_ONLY",
    }, sort_keys=True))
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
