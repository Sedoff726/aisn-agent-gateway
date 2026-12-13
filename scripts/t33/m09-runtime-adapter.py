#!/usr/bin/env python3
"""M09 role-launch and closed snapshot adapter. No privileged run CLI.

The future lab supervisor must own namespace/cgroup/rootfs isolation, measured
runtime pin, temporary UID reservations, pipes, process exit and cleanup.
This adapter neither qualifies the runtime nor authorizes a live request.
"""
import hashlib
import json
import os
import pathlib
import re
import runpy
import stat
import sys

HERE = pathlib.Path(__file__).resolve().parent
BASE = HERE.parents[1]
B5 = runpy.run_path(str(HERE / "wsl-integrated-gate.py"))
B2 = B5["B2"]
FILES = (
    "packages/live-read/protected-role.mjs",
    *("packages/live-read/" + n + ".mjs" for n in (
        "protected-runtime-plan", "ams-staging-admission", "durable-stage",
        "host-transport", "system-account", "independent-assessment", "instance-evidence", "staging-holder",
        "staging-checkpoint", "staging-roles")),
    "packages/broker/journal/storage-core.mjs",
    "packages/broker/journal/primitives.mjs",
    "packages/broker/collector/fixture-holdout.mjs",
    "packages/broker/collector/fixture-holdout-pipe.mjs",
    "packages/evidence/reference-verification.mjs",
    "packages/evidence/offline-assessment.mjs",
    "packages/live-read/qualification-review.mjs",
    "scripts/t33/m09-qualification-harness.mjs",
    "scripts/t33/m09-cell-fixture.mjs",
    "scripts/t33/m09-capsule-review.mjs",
    "scripts/t33/m09-instance-evaluator.mjs",
    "tests/ams/m09-lab-fixture.mjs",
    "tests/ams/fixtures.mjs",
)
TREES = ("packages/ams/dist", "packages/sdk/dist", "node_modules/zod")
IMPORTS = {"type": "module", "imports": {
    "#aisn/ams": "./packages/ams/dist/index.js",
    "#aisn/ams-object-boundary": "./packages/ams/dist/object-boundary.js",
    "#aisn/sdk": "./packages/sdk/dist/index.js"}}
ROLES = {"capture": "capture", "hold": "holder", "capture_prefix":"capture", "hold_prefix":"holder",
         "finalize":"capture", "hold_finalize":"holder", "sign": "signer",
         "publish": "holder", "read": "reader"}
DIRECTORIES = {"capture-db": "capture", "holder": "holder", "keys": "signer",
               "sign-db": "signer", "sign-hold": "signer", "sign-out": "signer",
               "hold-db": "holder", "hold-artifact": "holder",
               "read-db": "reader", "read-hold": "reader", "read-artifact": "reader",
               "eval-db":"reader","eval-hold":"reader","eval-input":"reader"}
DB = {"broker.sqlite": 64 * 1024 * 1024}
HISTORY = {"manifest.json": 4096, **{f"{n:04d}.anchor": 4096 for n in range(6)}}
PREFIX_HISTORY = {k:v for k,v in HISTORY.items() if k!="0005.anchor"}
PIPE_PHASES=("capture","hold","capture_prefix","hold_prefix","finalize","hold_finalize")
MAX_IPC = 64 * 1024

def require(ok, why):
    if not ok:
        raise RuntimeError(why)

def sha(b):
    return hashlib.sha256(b).hexdigest()

def hexpin(x):
    return isinstance(x, str) and re.fullmatch(r"[a-f0-9]{64}", x) is not None

def uidmap(ids):
    require(type(ids) is dict and set(ids) == set(ROLES.values()) and
            all(type(v) is int and 0 < v < 4294967295 for v in ids.values()) and
            len(set(ids.values())) == 4, "role identities")
    return ids

def root_path(path):
    p = pathlib.Path(path)
    require(p.is_absolute() and p.resolve(strict=True) == p and p.is_dir(),
            "unsafe root")
    return p

def private_dir(p, uid):
    s = p.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == uid and
            s.st_gid == uid and stat.S_IMODE(s.st_mode) == 0o700 and
            p.resolve(strict=True) == p, "unsafe role directory")
    return p

def provision_role_directories(root,ids):
    """Fresh root-owned container, never re-use a partial experiment."""
    require(os.geteuid()==0,"root supervisor required")
    root,ids=pathlib.Path(root),uidmap(ids)
    require(root.is_absolute() and root.parent.resolve(strict=True)==root.parent,
            "unsafe role root")
    root.mkdir(mode=0o755)
    root.chmod(0o755)
    for name,role in DIRECTORIES.items():
        p=root/name
        p.mkdir(mode=0o700)
        os.chown(p,ids[role],ids[role])
        p.chmod(0o700)
        private_dir(p,ids[role])
    return root

def canonical(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")


def file_record(p, limit, mode, *, owner=None, output=None):
    """Bounded measurement; never execute the measured bytes."""
    p=pathlib.Path(p)
    require(p.is_absolute() and p.resolve(strict=True)==p, "runtime file path")
    fd=os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        before=os.fstat(fd)
        require(stat.S_ISREG(before.st_mode) and before.st_nlink==1 and
                0<=before.st_size<=limit and not before.st_mode&0o7000,
                "unsafe runtime file")
        if owner is not None:
            require(before.st_uid==before.st_gid==owner and
                    stat.S_IMODE(before.st_mode)==mode,"unsafe runtime owner or mode")
        digest=hashlib.sha256()
        total=0
        while True:
            data=os.read(fd,min(65536,limit-total+1))
            if not data:break
            total+=len(data);require(total<=limit,"runtime file limit");digest.update(data)
            if output is not None:output.write(data)
        after=os.fstat(fd);current=p.lstat()
        def identity(st):
            return (st.st_dev,st.st_ino,st.st_size,st.st_mode,st.st_uid,st.st_gid,
                    st.st_nlink,st.st_mtime_ns,st.st_ctime_ns)
        require(total==before.st_size and identity(before)==identity(after)==identity(current),
                "runtime file changed")
        return {"sha256":digest.hexdigest(),"bytes":total,"mode":mode}
    finally:os.close(fd)


def runtime_paths():
    return {"node", "src/package.json", *("src/"+f for f in FILES)}


def allowed_runtime_file(rel):
    return rel in runtime_paths() or any(
        rel.startswith("src/"+t+"/") and pathlib.PurePosixPath(rel).suffix in
        (".js",".mjs",".cjs",".json") for t in TREES)


def validate_runtime_records(records):
    require(type(records) is dict and runtime_paths()<=records.keys() and
            all(any(k.startswith("src/"+t+"/") for k in records) for t in TREES) and
            0<len(records)<=15010,"runtime incomplete or limit")
    total=0
    for rel,row in records.items():
        require(type(rel) is str and all(re.fullmatch(r"[a-zA-Z0-9._@+-]+",x) and
                x not in (".","..") for x in rel.split("/")) and allowed_runtime_file(rel),
                "unexpected runtime file")
        require(type(row) is dict and set(row)=={"sha256","bytes","mode"} and
                hexpin(row["sha256"]) and type(row["bytes"]) is int and
                (1 if rel=="node" else 0)<=row["bytes"]<=(256*1024*1024 if rel=="node" else 4*1024*1024) and
                type(row["mode"]) is int and row["mode"]==(0o555 if rel=="node" else 0o444),
                "invalid runtime record")
        total+=row["bytes"]
    require(total<=352*1024*1024,"runtime limit")
    return sha(canonical(records))


def projected_runtime(node):
    """Unsigned candidate reference from selected source/build bytes, no staging or exec."""
    node=pathlib.Path(node)
    require(node.is_absolute() and node.resolve(strict=True)==node and
            bool(node.lstat().st_mode&0o111) and node.lstat().st_size>0,"explicit executable Node path")
    records={"node":file_record(node,256*1024*1024,0o555)}
    raw=json.dumps(IMPORTS,separators=(",",":")).encode()
    records["src/package.json"]={"sha256":sha(raw),"bytes":len(raw),"mode":0o444}
    for f in FILES:records["src/"+f]=file_record(BASE/f,4*1024*1024,0o444)
    for t in TREES:
        root=root_path(BASE/t)
        count=total=0
        for parent,dirs,names in os.walk(root,followlinks=False):
            for d in dirs:root_path(pathlib.Path(parent)/d)
            for n in names:
                p=pathlib.Path(parent)/n
                require(stat.S_ISREG(p.lstat().st_mode),"unsafe source tree")
                if p.suffix not in (".js",".mjs",".cjs",".json"):continue
                row=file_record(p,4*1024*1024,0o444)
                count+=1;total+=row["bytes"]
                require(count<=5000 and total<=32*1024*1024,"source tree limit")
                records["src/"+p.relative_to(BASE).as_posix()]=row
        require(count>0,"empty source tree")
    validate_runtime_records(records)
    return records


def runtime_records(tree, *, owner):
    """Measure exact staged records and reject extra/unsafe directories."""
    tree=root_path(tree)
    records={};dirs_seen=set();total=0
    for parent,dirs,names in os.walk(tree,followlinks=False):
        for p in (pathlib.Path(parent),*(pathlib.Path(parent)/n for n in dirs)):
            s=p.lstat()
            require(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==owner and
                    stat.S_IMODE(s.st_mode)==0o555,"unsafe runtime directory")
            dirs_seen.add(p.relative_to(tree).as_posix())
            require(len(dirs_seen)<=30000,"runtime directory limit")
        for n in names:
            p=pathlib.Path(parent)/n;rel=p.relative_to(tree).as_posix()
            require(allowed_runtime_file(rel),"unexpected runtime file")
            records[rel]=file_record(p,256*1024*1024 if rel=="node" else 4*1024*1024,
                                     0o555 if rel=="node" else 0o444,owner=owner)
            total+=records[rel]["bytes"]
            require(len(records)<=15010 and total<=352*1024*1024,"runtime limit")
    validate_runtime_records(records)
    expected_dirs={d.as_posix() for rel in records for d in pathlib.PurePosixPath(rel).parents}
    require(dirs_seen==expected_dirs,"unexpected runtime directory")
    return records


def runtime_inventory(tree):
    return validate_runtime_records(runtime_records(tree,owner=0))


def stage_runtime(tree, node, expected_pin):
    """Root-only copy; independently expected pin mandatory, never return self approval."""
    require(os.geteuid()==0 and hexpin(expected_pin),"root supervisor and expected runtime pin required")
    _stage_runtime(tree,node,expected_pin,owner=0)


def _stage_runtime(tree,node,expected_pin,*,owner):
    """Copy primitive shared with unprivileged byte-for-byte regression."""
    expected=projected_runtime(node)
    require(validate_runtime_records(expected)==expected_pin,"source runtime pin mismatch")
    tree=pathlib.Path(tree)
    require(tree.is_absolute() and tree.parent.resolve(strict=True)==tree.parent,"unsafe staging root")
    tree.mkdir(mode=0o700)
    for rel,row in sorted(expected.items()):
        dst=tree/rel;dst.parent.mkdir(parents=True,exist_ok=True)
        with dst.open("xb") as out:
            if rel=="src/package.json":
                out.write(json.dumps(IMPORTS,separators=(",",":")).encode())
            else:
                src=pathlib.Path(node) if rel=="node" else BASE/rel.removeprefix("src/")
                measured=file_record(src,256*1024*1024 if rel=="node" else 4*1024*1024,
                                     row["mode"],output=out)
                require(measured==row,"runtime changed during copy")
        dst.chmod(row["mode"])
    for parent,_,_ in os.walk(tree,topdown=False):pathlib.Path(parent).chmod(0o555)
    require(validate_runtime_records(runtime_records(tree,owner=owner))==expected_pin,"staged runtime pin mismatch")


def role_request(root, ids, handoff, plan_pin, phase, *, pipe=None, checkpoint=None, fence=None):
    root, ids = root_path(root), uidmap(ids)
    require(phase in ROLES and hexpin(plan_pin) and type(handoff) is dict, "role config")
    request = {"format":"AISN-M09-LAB-ROLE-v1", "phase":phase, "root":str(root),
               "role_uids":ids, "plan_sha256":plan_pin, "handoff":handoff}
    if phase in PIPE_PHASES:
        require(type(pipe) is dict and set(pipe)=={"inputFd","outputFd"} and
                all(type(v) is int and 3<=v<=1023 for v in pipe.values()) and
                len(set(pipe.values()))==2 and checkpoint is None, "pipe config")
        request["pipe"] = pipe
    elif phase in ("publish","read"):
        require(pipe is None and hexpin(checkpoint), "checkpoint pin")
        request["id"] = checkpoint
    else:
        require(pipe is None and checkpoint is None, "unexpected role config")
    if phase in ("finalize","hold_finalize"):
        require(type(fence) is dict and set(fence)=={"head","result_sha256","fence_sha256"} and
                hexpin(fence["result_sha256"]) and hexpin(fence["fence_sha256"]),"fence config")
        request["fence"]=fence
    else:require(fence is None,"unexpected fence")
    data = json.dumps(request, ensure_ascii=False, separators=(",",":")).encode()
    require(len(data)<=MAX_IPC, "role IPC limit")
    return data

def fixed_role_filter(phase):
    require(phase in ROLES, "role unavailable")
    code = B2["FILTER"]
    if phase not in ("capture","capture_prefix"):
        # No new AF_INET sockets in holder/signer/reader. Existing anonymous
        # pipe descriptors are the only supervisor-supplied non-stdio FDs.
        needle = "        add('socketpair',"
        require(code.count(needle)==1, "M05 filter interface mismatch")
        code = code.replace(needle, "        add('socket', ArgCmp(0, 4, 2, 0))\n"+needle)
    return code

def launch_spec(tree, runtime_pin, ids, phase, *, pipe=None):
    """Build the exact M05-style launch spec, not proof it is safe to execute."""
    ids = uidmap(ids)
    require(phase in ROLES and hexpin(runtime_pin) and runtime_inventory(tree)==runtime_pin,
            "runtime pin mismatch")
    uid = ids[ROLES[phase]]
    if phase in PIPE_PHASES:
        require(type(pipe) is dict and set(pipe)=={"inputFd","outputFd"} and
                all(type(v) is int and 3<=v<=1023 for v in pipe.values()) and
                len(set(pipe.values()))==2, "pipe config")
        fds = tuple(sorted(pipe.values()))
        require(all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in fds), "not anonymous pipe")
    else:
        require(pipe is None, "unexpected pipe")
        fds=()
    tree=pathlib.Path(tree)
    args=["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),"--clear-groups",
          "--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
          B2["PY"],"-I","-S","-c",fixed_role_filter(phase)+"\nimport sys; os.execve(sys.argv[1],sys.argv[1:],{'TZ':'UTC'})",
          str(tree/"node"),str(tree/"src/packages/live-read/protected-role.mjs")]
    return {"args":args,"cwd":"/","env":dict(B2["ENV"]),"close_fds":True,"pass_fds":fds}

def copy_closed_group(src,dst,owner,target,inventory):
    """Only after successful waitpid of the source role (supervisor obligation).
    Destination is one-shot. Partial transfer is not resumable."""
    src,dst=private_dir(src,owner),private_dir(dst,target)
    require(src!=dst and not list(dst.iterdir()) and
            {p.name for p in src.iterdir()}==set(inventory), "closed inventory mismatch")
    pins={}
    for name,limit in sorted(inventory.items()):
        require(type(name) is str and pathlib.Path(name).name==name and name not in (".",".."),
                "unsafe file name")
        # M05 exact-byte primitive checks O_NOFOLLOW, UID, 0600, single link,
        # size, exclusive output and fsync. No path chosen by an agent.
        data=B5["copy_private"](src/name,dst/name,owner,target,limit)
        s=(dst/name).lstat()
        require(s.st_gid==target and s.st_uid==target and s.st_nlink==1 and
                stat.S_IMODE(s.st_mode)==0o600 and sha((dst/name).read_bytes())==sha(data),
                "snapshot transfer mismatch")
        pins[name]=sha(data)
    fd=os.open(dst,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try: os.fsync(fd)
    finally: os.close(fd)
    return pins

def transfer_phase(root,ids,phase,checkpoint=None,*,sign_pins=None):
    """Fixed phase-to-phase copy layout; no key transfer or shared writable storage."""
    root,ids=root_path(root),uidmap(ids)
    if phase=="sign":
        require(checkpoint is None and sign_pins is None,"unexpected checkpoint")
        jobs=(("capture-db","sign-db",DB),("holder","sign-hold",HISTORY))
    else:
        require(phase in ("publish","read") and hexpin(checkpoint),"checkpoint pin")
        require(type(sign_pins) is dict and set(sign_pins)=={"sign-db","sign-hold"} and
                all(type(sign_pins[k]) is dict and set(sign_pins[k])==set(expected) and
                    all(hexpin(v) for v in sign_pins[k].values())
                    for k,expected in (("sign-db",DB),("sign-hold",HISTORY))),
                "retained sign transfer pins required")
        artifact={checkpoint+".checkpoint":24*1024}
        jobs=(("capture-db","hold-db",DB),("sign-out","hold-artifact",artifact)) if phase=="publish" else (
              ("capture-db","read-db",DB),("holder","read-hold",{**HISTORY,"latest.json":4096}),
              ("hold-artifact","read-artifact",artifact))
    pins={}
    for src,dst,inventory in jobs:
        pins[dst]=copy_closed_group(root/src,root/dst,ids[DIRECTORIES[src]],ids[DIRECTORIES[dst]],inventory)
        if sign_pins is not None and src=="capture-db":
            require(pins[dst]==sign_pins["sign-db"],"journal transfer drift")
        if sign_pins is not None and src=="holder":
            require({k:pins[dst][k] for k in HISTORY}==sign_pins["sign-hold"],"holder transfer drift")
        if checkpoint and checkpoint+".checkpoint" in inventory:
            require(pins[dst][checkpoint+".checkpoint"]==checkpoint,"checkpoint digest mismatch")
    return pins

def main():
    if sys.argv[1:]!=["--check"]:
        print("Usage: m09-runtime-adapter.py --check (no launch CLI)",file=sys.stderr)
        return 2
    require(all((BASE/f).is_file() and not (BASE/f).is_symlink() for f in FILES),"source missing")
    require(all((BASE/t).is_dir() for t in TREES),"build/runtime unavailable")
    fixed_role_filter("sign")
    print("M09_RUNTIME_STATIC "+json.dumps({"status":"PASS","files":len(FILES),
          "runtime_admission":"DENIED","protected_qualification":"NOT_RUN","live_execution":"NOT_RUN",
          "authority":"UNVERIFIED","host_policy_changes":0},sort_keys=True))
    return 0
if __name__=="__main__":
    sys.exit(main())
