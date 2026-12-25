#!/usr/bin/env python3
"""Mainnet-only convenience frontend to the adjacent, pinned AISN Lite Node client.

No direct RPC, remote endpoint configuration, npm or Python package install.
Both files must be kept in the shipped relative layout. In the offline candidate
CLI the route is unbound and cannot send a network request. Legacy aisn_read.py
remains independent, stdlib-only, and Devnet-only.
"""
import argparse
import json
from pathlib import Path
import subprocess
import sys

LITE = Path(__file__).resolve().parents[1] / "aisn-lite-networks.mjs"
NETWORK = "solana-mainnet"

def read(operation, network, target):
    if (network != NETWORK or operation not in ("inspect", "discover") or
            not isinstance(target, str) or not 1 <= len(target) <= 88 or
            any(c not in "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz" for c in target)):
        return {"source":"aisn-python-mainnet","status":"error","error":{"code":"INVALID_INPUT"}}
    frames = [
        {"id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},
            "clientInfo":{"name":"aisn-python-mainnet","version":"0.2.0-mn01.0"}}},
        {"method":"notifications/initialized"},
        {"id":2,"method":"tools/call","params":{"name":operation,"arguments":{
            "schema_version":1,"network":NETWORK,"target":target}}},
    ]
    content = "".join(json.dumps(dict(jsonrpc="2.0", **f))+"\n" for f in frames)
    try:
        # Never pass stdin, inherited NODE_OPTIONS, proxies, endpoints or secrets to the child.
        # PATH is used only to locate the local Node executable like the normal stdio client.
        import shutil
        node = shutil.which("node")
        if not node:
            raise OSError("NODE_UNAVAILABLE")
        session = subprocess.run([node, str(LITE)], input=content, capture_output=True,
                                 timeout=27, text=True, encoding="utf-8", check=True, env={})
        hello, response = (json.loads(row) for row in session.stdout.splitlines())
        if (hello.get("id") != 1 or hello["result"]["serverInfo"]["version"] != "0.2.0-mn01.0"
                or response.get("id") != 2 or response["jsonrpc"] != "2.0"):
            raise ValueError("UNEXPECTED_LITE_RESPONSE")
        return response["result"]["structuredContent"]
    except (OSError, KeyError, TypeError, ValueError, subprocess.SubprocessError):
        return {"source":"aisn-python-mainnet","status":"error","error":{"code":"LITE_UNAVAILABLE"}}

if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("operation", choices=("inspect","discover"))
    p.add_argument("--network", required=True, choices=(NETWORK,))
    p.add_argument("target")
    a = p.parse_args()
    result = read(a.operation,a.network,a.target)
    print(json.dumps(result, separators=(",",":")))
    sys.exit({"ok":0,"partial":2}.get(result.get("status"),1))
