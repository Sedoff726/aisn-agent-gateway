#!/usr/bin/env python3
"""Read-only qualification inventory for the M09 route. No privileged launch."""
import json
import os
import pathlib
import runpy
import shutil
import socket
import sys

HERE=pathlib.Path(__file__).resolve().parent
R=runpy.run_path(str(HERE/"resource-gate.py"))
REQUIRED=("unshare","mount","ip","setpriv")
FLAGS={"authority":"UNVERIFIED","verdict":"UNKNOWN","coverage":"UNPROVEN",
       "protected_qualification":"NOT_RUN","live_execution":"NOT_RUN",
       "runtime_admission":"DENIED","host_policy_changes":0,
       "production_operations":0}

def inventory():
    resources=R["inventory"](R["ROOT"],R["PARENT"])
    tools={x:bool(shutil.which(x,path=R["ENV"]["PATH"])) for x in REQUIRED}
    process_channel={"pidfd_api":hasattr(os,"pidfd_open"),
                     "credential_api":all(hasattr(socket,n) for n in ("SOCK_SEQPACKET","SO_PASSCRED","SCM_CREDENTIALS","MSG_CMSG_CLOEXEC")),
                     "qualification":"NOT_RUN"}
    blockers=[]
    if resources["status"]!="CANDIDATE_ONLY":
        blockers.append(resources["reason"])
    if not all(tools.values()):blockers.append("REQUIRED_TOOLS_UNAVAILABLE")
    if not process_channel["pidfd_api"] or not process_channel["credential_api"]:blockers.append("PROCESS_CHANNEL_API_UNAVAILABLE")
    if os.uname().machine!="x86_64":blockers.append("UNSUPPORTED_FILTER_ABI")
    # Capability presence cannot certify actual namespace, ACL, cgroup, TLS,
    # resource stress or the exact role execution. A prior M05 PASS is not
    # accepted as input; this function reads inventory only.
    blockers.extend(("INDEPENDENT_RUNTIME_REFERENCE_NOT_APPROVED","NATIVE_CLOSURE_NOT_PINNED","SIGNED_OWNER_REFERENCE_NOT_INSTALLED",
                     "ROOT_INSTALLED_BOOTSTRAP_NOT_QUALIFIED","EVIDENCE_CUSTODY_NOT_QUALIFIED",
                     "INSTANCE_BOUND_ADMISSION_NOT_QUALIFIED","INDEPENDENT_REVIEW_NOT_COMPLETED","M09_PROTECTED_PIPELINE_NOT_RUN",
                     "SAME_CELL_OBSERVATION_NOT_RUN","SAME_CELL_NEGATIVE_SCENARIOS_NOT_RUN","SAME_CELL_NEGATIVE_CUSTODY_NOT_QUALIFIED","SAME_CELL_FAULT_SCENARIOS_NOT_RUN","SAME_CELL_FAULT_CUSTODY_NOT_QUALIFIED","SAME_CELL_LOW_CAP_RESOURCE_NOT_RUN","OPERATIONAL_RESOURCE_LIMITS_NOT_QUALIFIED","SAME_CELL_TMPFS_SCOPE_NOT_RUN","BLOCK_DEVICE_IO_ENFORCEMENT_NOT_QUALIFIED","INTEGRATED_ROOTFS_RESOURCE_IO_NOT_RUN","PARALLEL_CELL_ISOLATION_NOT_RUN","PAIR_ACL_MARKER_ISOLATION_NOT_RUN","PAIR_WIRE_IDENTITY_NOT_RUN","PAIR_ROLE_NETWORK_MATRIX_NOT_RUN","FIXED_SUITE_NOT_RUN","LIVE_PROVIDER_NOT_RUN"))
    return {**FLAGS,"status":"INVENTORY_ONLY","resource_inventory":resources,
            "tools":tools,"process_channel":process_channel,"blockers":blockers}

def main():
    if sys.argv[1:]!=["--check"]:
        print("Usage: m09-qualification-preflight.py --check (read-only)",file=sys.stderr)
        return 2
    print("M09_QUALIFICATION_PREFLIGHT "+json.dumps(inventory(),sort_keys=True))
    return 0
if __name__=="__main__":
    sys.exit(main())
