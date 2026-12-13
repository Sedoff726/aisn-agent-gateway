#!/usr/bin/env python3
"""Fixed finite cgroup v2 resource probes; never provisions or modifies a parent."""
import json
import os
import pathlib
import secrets
import select
import signal
import stat
import subprocess
import sys
import time

ROOT = pathlib.Path("/sys/fs/cgroup")
PARENT = ROOT / "aisn-lab"
REQUIRED = {"cpu", "memory", "pids", "io"}
PY = "/usr/bin/python3"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C", "HOME": "/"}
MEMORY = 64 * 1024 * 1024
LIMITS = {"cpu.max": "25000 100000", "memory.max": str(MEMORY),
          "memory.swap.max": "0", "memory.oom.group": "1", "pids.max": "1"}
WORKERS = {
    "cpu": "import time\nend=time.monotonic()+1.2\nwhile time.monotonic()<end: pass\nprint('CPU_DONE')",
    # One attempted fork, not a fork loop; unexpected child immediately exits.
    "pids": """import errno,os
try: child=os.fork()
except OSError as e:
    if e.errno!=errno.EAGAIN: raise
    print('PID_DENIED')
else:
    if child==0: os._exit(0)
    os.waitpid(child,0)
    raise SystemExit(4)""",
    # Maximum 80 MiB of deliberate allocation, confined to a 64 MiB leaf.
    "memory": """import os
chunks=[]
for i in range(80):
    b=bytearray(1024*1024)
    for j in range(0,len(b),4096): b[j]=1
    chunks.append(b)
print('MEMORY_UNEXPECTED')""",
    "deadline": "import time\nprint('DEADLINE_READY',flush=True)\ntime.sleep(10)",
}

class Blocked(RuntimeError):
    pass

def need(ok, detail):
    if not ok:
        raise Blocked(detail)

def emit(tag, **fields):
    print(tag, json.dumps(fields, sort_keys=True), flush=True)

def read(p):
    return p.read_text(encoding="ascii").strip()

def words(p):
    return set(read(p).split())

def counters(p):
    result = {}
    for line in read(p).splitlines():
        key, value = line.split()
        if key in result: raise ValueError("duplicate counter")
        result[key] = int(value)
    return result

def mount_ok(lines):
    # Reject a different mount or a nested overmount at the reserved path.
    mounts = []
    for line in lines:
        left, right = line.split(" - ",1)
        fields = left.split()
        path = fields[4]
        if path == str(ROOT):
            mounts.append(right.split()[0]=="cgroup2" and fields[3]=="/")
        elif path == str(PARENT) or path.startswith(str(PARENT)+"/"):
            return False
    return mounts == [True]

def inventory(root, parent):
    try:
        controllers = words(root/"cgroup.controllers")
        enabled = words(root/"cgroup.subtree_control")
        result = {"root_disabled": sorted(REQUIRED-enabled),
                  "root_missing": sorted(REQUIRED-controllers)}
        if not parent.exists():
            return {**result, "status": "BLOCKED", "reason": "DEDICATED_PARENT_ABSENT"}
        if parent.is_symlink() or parent.resolve()!=parent:
            return {**result, "status":"BLOCKED", "reason":"UNSAFE_PARENT_PATH"}
        local = words(parent/"cgroup.controllers")
        active = words(parent/"cgroup.subtree_control")
        result.update(parent_disabled=sorted(REQUIRED-active), parent_missing=sorted(REQUIRED-local))
        if REQUIRED-local or REQUIRED-active or REQUIRED-enabled:
            return {**result, "status":"BLOCKED", "reason":"CONTROLLER_DELEGATION_MISSING"}
        if read(parent/"cgroup.type")!="domain" or read(parent/"cgroup.procs") or counters(parent/"cgroup.events").get("populated")!=0 or any(p.is_dir() for p in parent.iterdir()):
            return {**result, "status":"BLOCKED", "reason":"PARENT_NOT_EMPTY_DOMAIN"}
        return {**result, "status":"CANDIDATE_ONLY", "reason":"OWNER_AND_MOUNT_CHECK_REQUIRED"}
    except (OSError,ValueError):
        return {"status":"BLOCKED", "reason":"CGROUP_INVENTORY_UNAVAILABLE"}

def write_leaf(leaf, name, value):
    # Only caller-created leaf, never parent controllers or configuration.
    need(leaf.parent==PARENT and leaf.name.startswith("probe-") and leaf.is_dir() and not leaf.is_symlink(), "invalid owned leaf")
    need(name in {*LIMITS,"cgroup.procs","cgroup.kill"}, "invalid leaf operation")
    (leaf/name).write_text(str(value)+"\n", encoding="ascii")

def wait_empty(leaf):
    end=time.monotonic()+3
    while time.monotonic()<end:
        if counters(leaf/"cgroup.events").get("populated")==0 and not read(leaf/"cgroup.procs"):
            return True
        time.sleep(.025)
    return False

def verify_leaf(leaf):
    for name,value in LIMITS.items():
        write_leaf(leaf,name,value)
        need(read(leaf/name)==value, "limit readback "+name)
    need((leaf/"cgroup.kill").is_file(), "cgroup.kill unavailable")

def success(kind, rc, out, before, after, timed_out):
    if kind=="cpu":
        return not timed_out and rc==0 and out.strip()=="CPU_DONE" and after["nr_throttled"]>before["nr_throttled"]
    if kind=="pids":
        return not timed_out and rc==0 and out.strip()=="PID_DENIED" and after["max"]>before["max"]
    if kind=="memory":
        return not timed_out and rc==-signal.SIGKILL and all(after[k]>before[k] for k in ("max","oom","oom_kill"))
    if kind=="deadline":
        return timed_out and rc==-signal.SIGKILL and not out.strip()
    return False

def probe(kind):
    leaf=PARENT/("probe-"+secrets.token_hex(8))
    leaf.mkdir(mode=0o700)
    p=None
    ok=False
    cleanup=False
    out=""
    before=after={}
    timed_out=False
    try:
        verify_leaf(leaf)
        metric={"cpu":"cpu.stat","pids":"pids.events","memory":"memory.events.local"}.get(kind)
        before=counters(leaf/metric) if metric else {}
        # Attach before exec; trusted fixed worker cannot start if attach fails.
        def attach():
            write_leaf(leaf,"cgroup.procs",os.getpid())
            need(str(os.getpid()) in words(leaf/"cgroup.procs"), "child membership")
        p=subprocess.Popen([PY,"-I","-S","-c",WORKERS[kind]],cwd="/",env=ENV,
                           stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                           close_fds=True,text=True,preexec_fn=attach)
        if kind=="deadline":
            need(select.select([p.stdout],[],[],4)[0] and p.stdout.readline().strip()=="DEADLINE_READY", "deadline worker not ready")
        try:
            out,err=p.communicate(timeout=.4 if kind=="deadline" else 8)
        except subprocess.TimeoutExpired:
            timed_out=True
            write_leaf(leaf,"cgroup.kill","1")
            out,err=p.communicate(timeout=3)
        after=counters(leaf/metric) if metric else {}
        ok=success(kind,p.returncode,out,before,after,timed_out) and wait_empty(leaf)
    finally:
        if p is not None and p.poll() is None:
            write_leaf(leaf,"cgroup.kill","1")
            p.wait(timeout=3)
        if not wait_empty(leaf):
            write_leaf(leaf,"cgroup.kill","1")
        need(wait_empty(leaf),"owned leaf not empty; retained for owner inspection")
        leaf.rmdir()
        cleanup=not leaf.exists()
    emit("RESOURCE_SCENARIO",scenario=kind,status="PROBE_PASS" if ok and cleanup else "FAIL",
         counter_before=before,counter_after=after,exit_code=p.returncode if p else None,
         watchdog_timeout=timed_out,cleanup_ok=cleanup)
    return ok and cleanup

def parent_snapshot():
    return {str(p):read(p) for base in (ROOT,PARENT)
            for p in (base/"cgroup.subtree_control",base/"cgroup.controllers")}

def capacity():
    # Keep even the bounded probe away from a tight host/parent budget.
    avail=next(int(l.split()[1])*1024 for l in pathlib.Path("/proc/meminfo").read_text().splitlines() if l.startswith("MemAvailable:"))
    need(avail>=256*1024*1024,"host memory headroom")
    for base in (ROOT,PARENT):
        if (base/"memory.max").is_file():
            limit=read(base/"memory.max")
            if limit!="max":
                need(int(limit)-int(read(base/"memory.current"))>=128*1024*1024,"parent memory headroom")
        if (base/"pids.max").is_file():
            limit=read(base/"pids.max")
            if limit!="max":
                need(int(limit)-int(read(base/"pids.current"))>=8,"parent PID headroom")

def main():
    if sys.argv[1:]==["--check"]:
        emit("RESOURCE_PREFLIGHT",**inventory(ROOT,PARENT),host_policy_changes=0,
             resource_stress="NOT_RUN",full_qualification="NOT_RUN")
        return 0
    need(sys.argv[1:]==["--probe"],"usage: --check | --probe")
    need(sys.platform.startswith("linux") and os.geteuid()==0,"explicit owner root probe required")
    state=inventory(ROOT,PARENT)
    need(state["status"]=="CANDIDATE_ONLY",state)
    need(mount_ok(pathlib.Path("/proc/self/mountinfo").read_text().splitlines()),"reserved cgroup mount not verified")
    st=PARENT.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode & 0o022,"parent owner/mode")
    capacity()
    def interrupt(*_):
        raise KeyboardInterrupt
    for sig in (signal.SIGTERM,signal.SIGHUP):
        signal.signal(sig,interrupt)
    parent_before=parent_snapshot()
    passed=[]
    try:
        for kind in ("pids","cpu","memory","deadline"):
            need(probe(kind),"resource probe failed: "+kind)
            passed.append(kind)
    finally:
        unchanged=parent_snapshot()==parent_before
        clean=inventory(ROOT,PARENT)["status"]=="CANDIDATE_ONLY"
        emit("RESOURCE_GATE",status="PARTIAL_PROBE_PASS" if len(passed)==4 and unchanged and clean else "BLOCKED_OR_FAILED",
             passed=passed,cleanup_ok=clean,parent_policy_unchanged=unchanged,io_enforcement="NOT_RUN",
             integrated_rootfs="NOT_RUN",full_qualification="NOT_RUN",authority="UNVERIFIED",
             production_operations=0,host_policy_changes=0)
    return 0 if len(passed)==4 and unchanged and clean else 2

if __name__=="__main__":
    try:
        raise SystemExit(main())
    except (Blocked,OSError,ValueError,subprocess.SubprocessError,KeyboardInterrupt) as e:
        emit("RESOURCE_STOP",status="BLOCKED_OR_FAILED",reason=str(e),
             full_qualification="NOT_RUN",production_operations=0,host_policy_changes=0)
        raise SystemExit(2)
