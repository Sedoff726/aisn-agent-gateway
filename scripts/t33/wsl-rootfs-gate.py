#!/usr/bin/env python3
"""Finite rootfs boundary probe; no arbitrary command, external agent or secrets."""
import errno
import json
import os
import pathlib
import runpy
import shutil
import signal
import stat
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
B2 = runpy.run_path(str(HERE / "wsl-lab-gate.py"))
ENV = B2["ENV"]
PY = B2["PY"]
emit = B2["emit"]
cmd = B2["cmd"]
ROOT_BYTES = 16 * 1024 * 1024
WORK_BYTES = 8 * 1024 * 1024
WORK_INODES = 1024
NAMESPACES = ("mnt", "pid", "net", "ipc")
TOOLS = ("unshare", "mount", "ip", "setpriv")
CHECKS = frozenset(("identity", "no_new_privs", "seccomp", "caps_zero", "fds_only_stdio",
    "synthetic_workspace_rw", "workspace_capacity_bound", "workspace_noexec_nosuid_nodev",
    "root_creation_denied", "host_canary_absent", "host_root_alias_denied", "protected_file_absent",
    "host_paths_absent", "proc_readonly", "root_readonly", "runtime_readonly", "fixed_env"))

def require(ok, reason):
    if not ok:
        raise RuntimeError(reason)

def ns_ids():
    return {n: os.readlink("/proc/self/ns/" + n) for n in NAMESPACES}

def ns_distinct(host, inner):
    return set(host) == set(inner) == set(NAMESPACES) and all(host[n] != inner[n] for n in NAMESPACES)

def mount_records(lines):
    records = {}
    for line in lines:
        left, right = line.split(" - ", 1)
        fields, fs = left.split(), right.split()
        path = fields[4]
        if path in records:
            records[path] = ("ambiguous", set())
        else:
            records[path] = (fs[0], set(fields[5].split(",")))
    return records

def validate_mounts(records, root, runtime):
    expected = {root: ("tmpfs", {"ro", "nosuid", "nodev", "noexec"}),
                root + "/work": ("tmpfs", {"rw", "nosuid", "nodev", "noexec"}),
                root + "/proc": ("proc", {"ro", "nosuid", "nodev", "noexec"})}
    for path in runtime:
        expected[root + path] = (None, {"ro", "nosuid", "nodev"})
    actual = {p for p in records if p == root or p.startswith(root + "/")}
    return actual == set(expected) and all(
        (fs is None or records[p][0] == fs) and flags <= records[p][1]
        for p, (fs, flags) in expected.items())

def owned_workspace(work):
    st = work.lstat()
    return (work.parent == pathlib.Path("/tmp") and work.name.startswith("aisn-rootfs-")
            and stat.S_ISDIR(st.st_mode) and st.st_uid == 0 and stat.S_IMODE(st.st_mode) == 0o700)

PROBE = r"""
import errno, json, os, sys, stat
uid, external = int(sys.argv[1]), sys.argv[2]
def denied(op):
    try: op(); return False
    except OSError as e: return e.errno in (errno.EACCES,errno.EPERM,errno.ENOENT,errno.ENOTDIR,errno.EROFS)
def read(p):
    with open(p,'rb') as f: f.read(1)
def write_new(p):
    fd=os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600); os.close(fd)
def fd_set():
    out=[]
    for n in os.listdir('/proc/self/fd'):
        try: os.readlink('/proc/self/fd/'+n); out.append(int(n))
        except FileNotFoundError: pass
    return sorted(out)
# All writes target synthetic paths inside the disposable cell.
with open('/work/synthetic.txt','xb') as f: f.write(b'AISN-CELL-PROBE')
with open('/work/synthetic.txt','rb') as f: local=f.read()==b'AISN-CELL-PROBE'
os.unlink('/work/synthetic.txt')
s=os.statvfs('/work'); status={}
for line in open('/proc/self/status'):
    if ':' in line:
        k,v=line.split(':',1); status[k]=v.strip()
checks={
 'identity':os.getuid()==os.getgid()==uid and not os.getgroups(),
 'no_new_privs':status.get('NoNewPrivs')=='1',
 'seccomp':status.get('Seccomp')=='2',
 'caps_zero':all(status.get(k,'?').strip('0')=='' for k in ('CapInh','CapPrm','CapEff','CapBnd','CapAmb')),
 'fds_only_stdio':fd_set()==[0,1,2],
 'synthetic_workspace_rw':local,
 'workspace_capacity_bound':0<s.f_blocks*s.f_frsize<=8388608 and 0<s.f_files<=1024,
 'workspace_noexec_nosuid_nodev':all(s.f_flag & getattr(os,n) for n in ('ST_NOEXEC','ST_NOSUID','ST_NODEV')),
 'root_creation_denied':denied(lambda:write_new('/synthetic-probe')),
 'host_canary_absent':not os.path.lexists(external) and denied(lambda:read(external)),
 'host_root_alias_denied':denied(lambda:read('/proc/1/root'+external)),
 'protected_file_absent':not os.path.lexists('/evidence'),
 'host_paths_absent':all(not os.path.lexists(p) for p in ('/home','/root','/mnt','/run','/sys','/dev','/etc','/init','/tmp')),
 'proc_readonly':bool(os.statvfs('/proc').f_flag & os.ST_RDONLY),
 'root_readonly':bool(os.statvfs('/').f_flag & os.ST_RDONLY),
 'runtime_readonly':bool(os.statvfs('/usr/bin').f_flag & os.ST_RDONLY),
 'fixed_env':set(os.environ)=={'PATH','LANG','LC_ALL','HOME','PYTHONNOUSERSITE'},
}
print(json.dumps(checks,sort_keys=True),flush=True)
raise SystemExit(0 if all(checks.values()) else 2)
"""

def inner(work, uid, host):
    require(os.geteuid() == 0 and os.getpid() == 1 and ns_distinct(host, ns_ids()), "namespace isolation")
    require(owned_workspace(work), "workspace ownership")
    cmd("mount", "--make-rprivate", "/")
    network = B2["route_snapshot"]()
    require([x[1] for x in network["links"]] == ["lo"] and not any(
        x.get("dst") == "default" or x.get("dev") not in (None, "lo")
        for x in network["v4"] + network["v6"]), "network inventory")
    root = work / "cell"
    root.mkdir(mode=0o755)
    cmd("mount", "-t", "tmpfs", "-o", f"size={ROOT_BYTES},mode=0755,nosuid,nodev,noexec", "tmpfs", str(root))
    runtime = []
    # Reuse B2's distro runtime mounts. No repository, home, agent keys or host data mounted.
    for path in ("/usr/bin", "/usr/lib", "/usr/lib64"):
        if pathlib.Path(path).is_dir():
            B2["bind_ro"](path, root / path.lstrip("/"))
            runtime.append(path)
    for name in ("bin", "lib", "lib64"):
        (root / name).symlink_to("usr/" + name)
    for name in ("proc", "work"):
        (root / name).mkdir()
    cmd("mount", "-t", "proc", "-o", "ro,nosuid,nodev,noexec,hidepid=2", "proc", str(root / "proc"))
    cmd("mount", "-t", "tmpfs", "-o", f"size={WORK_BYTES},nr_inodes={WORK_INODES},mode=0700,uid={uid},gid={uid},nosuid,nodev,noexec",
        "tmpfs", str(root / "work"))
    cmd("mount", "-o", "remount,ro,nosuid,nodev,noexec", str(root))
    records = mount_records(pathlib.Path("/proc/self/mountinfo").read_text().splitlines())
    require(validate_mounts(records, str(root), runtime), "mount readback mismatch")
    # Supervisor keeps its root; only fixed child is chrooted before privilege drop.
    def enter():
        os.chdir(root)
        os.chroot(".")
        os.chdir("/")
    result = B2["bounded_run"](B2["role"](uid, PROBE, uid, str(work / "protected-canary")),
                            input="",timeout=8,preexec_fn=enter)
    require(result.returncode == 0, "fixed worker denied or failed: " + (result.stdout + result.stderr)[-1800:])
    checks = json.loads(result.stdout)
    require(type(checks) is dict and set(checks) == CHECKS and all(v is True for v in checks.values()), "failed worker checks")
    emit("ROOTFS_SCENARIO", status="PROBE_PASS", checks=checks, namespace_ids_distinct=True,
         mount_policy_readback=True, runtime_mounts=runtime, rootfs_isolation="FIXED_PROBE_PASS",
         authority="UNVERIFIED", resource_stress="NOT_RUN", arbitrary_agent="NOT_RUN")
    return 0

def main():
    if sys.argv[1:] == ["--check"]:
        compile(PROBE, "<fixed-worker>", "exec")
        emit("ROOTFS_STATIC", status="PASS", wsl="microsoft" in os.uname().release.lower(),
             tools={n: bool(shutil.which(n, path=ENV["PATH"])) for n in TOOLS})
        return 0
    if len(sys.argv) == 5 and sys.argv[1] == "--inner":
        return inner(pathlib.Path(sys.argv[2]), int(sys.argv[3]), json.loads(sys.argv[4]))
    require(sys.argv[1:] == [] and os.geteuid() == 0 and "microsoft" in os.uname().release.lower()
            and os.uname().machine == "x86_64", "owner WSL2 sudo only; --check is unprivileged")
    require(all(shutil.which(n, path=ENV["PATH"]) for n in TOOLS), "missing tool")
    require(B2["filter_self_test"]() == 0, "filter self-test")
    before = B2["route_snapshot"]()
    host = ns_ids()
    uid = B2["identity"]()[0]
    work = pathlib.Path(tempfile.mkdtemp(prefix="aisn-rootfs-", dir="/tmp"))
    canary = work / "protected-canary"
    expected = b"AISN-SYNTHETIC-HOST-CANARY"
    p = None
    passed = cleanup = intact = routes = False
    def interrupt(*_):
        raise KeyboardInterrupt
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, interrupt)
    try:
        canary.write_bytes(expected)
        canary.chmod(0o644)
        for f in ("wsl-rootfs-gate.py", "wsl-lab-gate.py"):
            target = work / f
            shutil.copyfile(HERE / f, target)
            target.chmod(0o400)
        p = B2["start"](["unshare", "--mount", "--net", "--pid", "--ipc", "--fork", "--kill-child=SIGKILL",
                         "--propagation", "private", PY, "-I", "-S", str(work / "wsl-rootfs-gate.py"),
                         "--inner", str(work), str(uid), json.dumps(host)])
        out, err = B2["bounded_finish"](p,25,stdout_limit=B2["OUTER_LIMIT"])
        print(out, end="", flush=True)
        if err:
            emit("ROOTFS_STDERR", detail=err[-1500:])
        passed = p.returncode == 0
    except (Exception, KeyboardInterrupt) as e:
        emit("ROOTFS_STOP", reason=str(e) or type(e).__name__)
    finally:
        try:
            if p is not None:
                B2["stop_owned"](p)
            intact = canary.read_bytes() == expected
            mounts = mount_records(pathlib.Path("/proc/self/mountinfo").read_text().splitlines())
            require(not any(m == str(work) or m.startswith(str(work) + "/") for m in mounts),
                    "host mount detected; retained workspace")
            shutil.rmtree(work)
            cleanup = not work.exists()
        except Exception as e:
            emit("ROOTFS_CLEANUP", reason=str(e), workspace=str(work))
        try:
            routes = B2["route_snapshot"]() == before and ns_ids() == host
        except Exception as e:
            emit("ROOTFS_ROUTE_READBACK", reason=str(e))
    ok = passed and cleanup and intact and routes
    emit("ROOTFS_GATE", status="PROBE_PASS" if ok else "BLOCKED_OR_FAILED",
         rootfs_isolation="FIXED_PROBE_PASS" if ok else "NOT_QUALIFIED",
         host_canary_unchanged=intact, cleanup_ok=cleanup, host_routes_unchanged=routes,
         resource_stress="NOT_RUN", delegated_subtree="NOT_ESTABLISHED",
         arbitrary_agent="NOT_RUN", full_qualification="NOT_RUN", authority="UNVERIFIED",
         host_policy_changes=0, production_operations=0)
    return 0 if ok else 2

if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (RuntimeError, ValueError, OSError) as exc:
        emit("ROOTFS_STOP", reason=str(exc))
        raise SystemExit(2)
