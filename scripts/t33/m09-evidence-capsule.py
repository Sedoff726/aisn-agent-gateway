#!/usr/bin/env python3
"""Root-held one-shot synthetic evidence custody. No install or run CLI.

Production store must be separately provisioned by owner, outside checkout
and cell. Tests may use caller-owned private temporary fixture stores.
"""
import hashlib
import json
import os
import pathlib
import re
import stat
import time
import fcntl
import shutil
from contextlib import contextmanager

STORE=pathlib.Path("/var/lib/aisn/m09-evidence")
FORMAT="AISN-M09-EVIDENCE-CAPSULE-v1"
PIN_FORMAT="AISN-M09-EVIDENCE-PIN-v4"
PROVISIONAL_FORMAT="AISN-M09-PROVISIONAL-CAPSULE-v2"
TTL_MS=24*60*60*1000
MAX_RUNS=16
MAX_DB=2*1024*1024
MAX_META=65536
MAX_TOTAL=MAX_DB+MAX_META+64*1024+4096

def require(ok,why):
    if not ok:raise RuntimeError(why)
def sha(b):return hashlib.sha256(b).hexdigest()
def pin(x):return type(x) is str and re.fullmatch(r"[a-f0-9]{64}",x) is not None
def runid(x):return type(x) is str and re.fullmatch(r"[a-f0-9]{32}",x) is not None
def now_ms():return time.time_ns()//1000000
def encode(row):return json.dumps(row,ensure_ascii=True,separators=(",",":")).encode("ascii")
def syncdir(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def private_dir(path,owner):
    path=pathlib.Path(path)
    require(path.is_absolute() and path.resolve(strict=True)==path,"unsafe capsule path")
    s=path.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==owner and stat.S_IMODE(s.st_mode)==0o700,"unsafe capsule directory")
    return path
def store(root=STORE,owner=0):
    root=private_dir(root,owner)
    if root==STORE:
        require(owner==0,"owner root required")
        for p in root.parents:
            s=p.lstat()
            require(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==0 and not s.st_mode&0o022,"unsafe custody ancestor")
    require({p.name for p in root.iterdir()}=={"runs","pins","attempts","failure-pins"},"custody inventory")
    for n in ("attempts","failure-pins"):private_dir(root/n,owner)
    return private_dir(root/"runs",owner),private_dir(root/"pins",owner)
def reserve(root,run,owner=0,*,reference_pin=None,runtime_pin=None):
    require(runid(run),"invalid run id")
    require((reference_pin is None and runtime_pin is None) or (pin(reference_pin) and pin(runtime_pin)),"start identity")
    runs,pins=store(root,owner)
    # Lock the private runs directory, not an attacker-selected lock file.
    fd=os.open(runs,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        entries=list(runs.iterdir())
        require(len(entries)<MAX_RUNS and all(runid(p.name) and private_dir(p,owner) for p in entries),"custody capacity")
        held=list(pins.iterdir())
        require(len(held)<=len(entries) and all(p.name.endswith(".json") and runid(p.name[:-5]) and
                (runs/p.name[:-5]).is_dir() for p in held),"custody pin inventory")
        require(not (pins/(run+".json")).exists(),"pin already exists")
        attempts=private_dir(root/"attempts",owner)
        failure_pins=private_dir(root/"failure-pins",owner)
        known={p.name for p in entries}
        require(all(p.name in known and private_dir(p,owner) for p in attempts.iterdir()),"attempt inventory")
        require(all(p.name.endswith(".json") and p.name[:-5] in known for p in failure_pins.iterdir()),"failure pin inventory")
        dst=runs/run;dst.mkdir(mode=0o700);syncdir(runs)
        ap=attempts/run;ap.mkdir(mode=0o700);syncdir(attempts)
        write_new(ap/"started.json",encode({"format":"AISN-M09-ATTEMPT-v1","run_id":run,
            "created_at_ms":now_ms(),"reference_sha256":reference_pin,"runtime_sha256":runtime_pin}),4096)
        syncdir(ap)
        return dst
    finally:os.close(fd)
def write_new(path,data,limit):
    require(type(data) is bytes and 0<len(data)<=limit,"capsule file size")
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"wb") as stream:
        os.fchmod(stream.fileno(),0o600);stream.write(data);stream.flush();os.fsync(stream.fileno())
def inventory(cp):
    require(pin(cp),"invalid checkpoint pin")
    return {"db":{"broker.sqlite":MAX_DB},
            "holder":{"manifest.json":4096,**{f"{n:04d}.anchor":4096 for n in range(6)},"latest.json":4096},
            "artifact":{cp+".checkpoint":24*1024}}
@contextmanager
def terminal_lock(root,run,owner):
    require(runid(run),"invalid run id")
    runs,_=store(root,owner)
    dst=private_dir(runs/run,owner)
    fd=os.open(dst,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield dst
    finally:os.close(fd)

def no_terminal(root,run):
    require(not os.path.lexists(root/"pins"/(run+".json")) and
            not os.path.lexists(root/"failure-pins"/(run+".json")) and
            not os.path.lexists(root/"attempts"/run/"failure.json") and
            not os.path.lexists(root/"attempts"/run/"success.pending") and
            not os.path.lexists(root/"attempts"/run/"outer.json"),"terminal already reserved or published")

def stage_success(root,run,source,review,proof,reference_pin,runtime_pin,copy_group,*,owner=0,resource=None):
    """Inner only: durable content, explicitly NOT a terminal pin."""
    with terminal_lock(root,run,owner):
        no_terminal(root,run)
        return _stage_success(root,run,source,review,proof,reference_pin,runtime_pin,copy_group,owner=owner,resource=resource)

def _stage_success(root,run,source,review,proof,reference_pin,runtime_pin,copy_group,*,owner=0,resource=None):
    """Never copy keys. No retry/replacement of partial reservations."""
    require(runid(run) and pin(reference_pin) and pin(runtime_pin),"capsule identity")
    cp=review.get("checkpoint_id")
    require(pin(cp) and type(proof) is dict and set(proof)=={"event","endpoint_capture","checkpoint_id","result_sha256","review_sha256","fence_sha256"}
        and proof["event"]=="AUDIT" and proof["endpoint_capture"]=="EXACT_BYTE_MATCH" and proof["checkpoint_id"]==cp
        and all(pin(proof[k]) for k in ("result_sha256","review_sha256","fence_sha256")),"audit proof binding")
    require(set(review) in ({"handoff","role_uids","plan_sha256","checkpoint_id","observed","fence"},
                             {"handoff","role_uids","plan_sha256","checkpoint_id","observed","fence","instance"}) and
        review["fence"]["fence_sha256"]==proof["fence_sha256"] and review["fence"]["result_sha256"]==proof["result_sha256"],"review binding")
    if "instance" in review:
        require(review["instance"]["reference_sha256"]==reference_pin and review["instance"]["runtime_sha256"]==runtime_pin,"instance custody pin mismatch")
    runs,pins=store(root,owner);dst=private_dir(runs/run,owner)
    require(not list(dst.iterdir()) and not (pins/(run+".json")).exists(),"one-shot custody")
    source=private_dir(source,owner)
    require({p.name for p in source.iterdir()}=={"db","holder","artifact"},"closed audit inventory")
    files={};total=0
    for group,limits in inventory(cp).items():
        target=dst/group;target.mkdir(mode=0o700)
        got=copy_group(source/group,target,owner,owner,limits)
        require(set(got)==set(limits),"copy inventory")
        for name,limit in limits.items():
            raw=(target/name).read_bytes()
            require(0<len(raw)<=limit and sha(raw)==got[name],"copy pin drift")
            files[group+"/"+name]={"sha256":got[name],"bytes":len(raw)};total+=len(raw)
        syncdir(target)
    raw=encode({"request":review,"proof":proof})
    write_new(dst/"review.json",raw,MAX_META);files["review.json"]={"sha256":sha(raw),"bytes":len(raw)}
    total+=len(raw)
    if resource is not None:
        require(type(resource) is dict and resource.get("format") in ("AISN-M09-SAME-CELL-RESOURCE-v1","AISN-M09-SAME-CELL-RESOURCE-v2") and pin(resource.get("resource_sha256")),"resource dossier")
        rr=resource["cell_observation_candidate"]["observation"]
        require(rr["run"]==run and rr["checkpoint_id"]==cp and rr["reference_sha256"]==reference_pin and
            rr["runtime_sha256"]==runtime_pin and rr["result_sha256"]==proof["result_sha256"] and rr["fence_sha256"]==proof["fence_sha256"],"resource custody binding")
        body=encode(resource);write_new(dst/"resource.json",body,MAX_META)
        files["resource.json"]={"sha256":sha(body),"bytes":len(body)};total+=len(body)
    require(total<=MAX_TOTAL+(MAX_META if resource is not None else 0),"capsule budget")
    start_raw=read_bound(attempt(root,run,owner)/"started.json",4096,owner)
    start=json.loads(start_raw)
    require(start["run_id"]==run and start["reference_sha256"]==reference_pin and start["runtime_sha256"]==runtime_pin,"provisional start mismatch")
    created=now_ms()
    manifest={"format":"AISN-M09-EVIDENCE-CAPSULE-v2" if resource is not None else FORMAT,"run_id":run,"created_at_ms":created,"expires_at_ms":created+TTL_MS,
              "reference_sha256":reference_pin,"runtime_sha256":runtime_pin,"checkpoint_id":cp,"files":files}
    raw=encode(manifest);write_new(dst/"manifest.json",raw,4096);syncdir(dst);syncdir(runs)
    return {"format":PROVISIONAL_FORMAT,"run_id":run,"manifest_sha256":sha(raw),"checkpoint_id":cp,
            "expires_at_ms":manifest["expires_at_ms"],"started_sha256":sha(start_raw)}

def read_bound(path,limit,owner):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==owner and st.st_nlink==1 and
            stat.S_IMODE(st.st_mode)==0o600 and 0<st.st_size<=limit,"unsafe retained file")
        with os.fdopen(os.dup(fd),"rb") as stream:raw=stream.read(limit+1)
        stable=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_gid,x.st_size,x.st_nlink,x.st_mtime_ns,x.st_ctime_ns)
        require(len(raw)==st.st_size and stable(st)==stable(os.fstat(fd))==stable(path.lstat()),"retained file drift")
        return raw
    finally:os.close(fd)

def read_provisional(root,run,owner=0):
    require(runid(run),"invalid run id")
    runs,_=store(root,owner);dst=private_dir(runs/run,owner)
    raw=read_bound(dst/"manifest.json",4096,owner);m=json.loads(raw)
    require(encode(m)==raw and set(m)=={"format","run_id","created_at_ms","expires_at_ms","reference_sha256","runtime_sha256","checkpoint_id","files"} and
        m["format"] in (FORMAT,"AISN-M09-EVIDENCE-CAPSULE-v2") and m["run_id"]==run and
        all(pin(m[k]) for k in ("checkpoint_id","reference_sha256","runtime_sha256")) and
        type(m["created_at_ms"]) is int and m["expires_at_ms"]==m["created_at_ms"]+TTL_MS and
        m["created_at_ms"]<=now_ms()<m["expires_at_ms"],"provisional manifest invalid")
    start_raw=read_bound(attempt(root,run,owner)/"started.json",4096,owner)
    start=json.loads(start_raw)
    require(start["run_id"]==run and start["reference_sha256"]==m["reference_sha256"] and start["runtime_sha256"]==m["runtime_sha256"],"provisional start mismatch")
    groups=inventory(m["checkpoint_id"])
    limits={"review.json":MAX_META}
    if m["format"]!=FORMAT:limits["resource.json"]=MAX_META
    require({p.name for p in dst.iterdir()}==set(groups)|set(limits)|{"manifest.json"},"provisional inventory")
    for group,entries in groups.items():
        d=private_dir(dst/group,owner)
        require({p.name for p in d.iterdir()}==set(entries),"provisional group inventory")
        limits.update({group+"/"+name:limit for name,limit in entries.items()})
    require(set(m["files"])==set(limits),"provisional file inventory")
    for name,limit in limits.items():
        b=read_bound(dst/name,limit,owner)
        require(m["files"][name]=={"sha256":sha(b),"bytes":len(b)},"provisional content drift")
    require(read_bound(dst/"manifest.json",4096,owner)==raw,"provisional manifest drift")
    return {"format":PROVISIONAL_FORMAT,"run_id":run,"manifest_sha256":sha(raw),"checkpoint_id":m["checkpoint_id"],"expires_at_ms":m["expires_at_ms"],"started_sha256":sha(start_raw)}

def digest(row):
    return sha(json.dumps(row,sort_keys=True,ensure_ascii=True,separators=(",",":")).encode("ascii"))

def outer_record(root,run,expected,report,scenario,owner):
    require(scenario in ("normal","resource","pair"),"terminal scenario")
    require(type(report) is dict and set(report)=={"observation","observation_sha256"},"terminal observation shape")
    obs=report["observation"]
    require(report["observation_sha256"]==digest(obs),"terminal observation digest")
    dst=private_dir(root/"runs"/run,owner)
    m=json.loads(read_bound(dst/"manifest.json",4096,owner))
    proof=json.loads(read_bound(dst/"review.json",MAX_META,owner))["proof"]
    require(obs["run"]==run and obs["reference_sha256"]==m["reference_sha256"] and obs["runtime_sha256"]==m["runtime_sha256"] and
            obs["checkpoint_id"]==expected["checkpoint_id"] and obs["result_sha256"]==proof["result_sha256"] and
            obs["fence_sha256"]==proof["fence_sha256"] and pin(obs["native_sha256"]),"terminal observation binding")
    require((scenario=="resource")==("resource.json" in m["files"]),"terminal resource type")
    if scenario=="resource":
        rr=json.loads(read_bound(dst/"resource.json",MAX_META,owner))
        require(rr["cell_observation_candidate"]==report,"terminal resource observation")
    return {"format":"AISN-M09-OUTER-TERMINAL-v1","run_id":run,"scenario":scenario,
            "manifest_sha256":expected["manifest_sha256"],"cleanup":"COMPLETE","host_readback":"UNCHANGED",
            "cell_observation_candidate":report}

def finalize_success(root,run,expected,report,scenario,*,owner=0):
    """Outer only, after verified observation, host readback and complete teardown."""
    with terminal_lock(root,run,owner):
        no_terminal(root,run)
        require(not os.path.lexists(root/"attempts"/run/"reason.json"),"failure reason already retained")
        require(expected==read_provisional(root,run,owner),"provisional pin mismatch")
        record=outer_record(root,run,expected,report,scenario,owner)
        ap=attempt(root,run,owner);body=encode(record)
        write_new(ap/"outer.json",body,MAX_META);syncdir(ap)
        receipt={**expected,"format":PIN_FORMAT,"terminal":"COMPLETE","outer_sha256":sha(body)}
        pins=private_dir(root/"pins",owner)
        # Publish fully synced bytes atomically under the same run lock.
        # A stranded pending record blocks both writers; never auto-promote.
        ap=attempt(root,run,owner);pending=ap/"success.pending"
        write_new(pending,encode(receipt),4096);syncdir(ap)
        os.rename(pending,pins/(run+".json"));syncdir(pins);syncdir(ap)
        return receipt

def read_pin(root,run,owner=0):
    """Local consistency only; independent readers must use review_terminal with an external pin."""
    require(runid(run),"invalid run id")
    runs,pins=store(root,owner);private_dir(runs/run,owner)
    require(not os.path.lexists(root/"failure-pins"/(run+".json")),"conflicting terminal pin")
    ap=attempt(root,run,owner)
    require(not any(os.path.lexists(ap/n) for n in ("success.pending","failure.pending","failure.json","reason.json")),"terminal pending or conflicting failure")
    path=pins/(run+".json")
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==owner and s.st_nlink==1 and
                stat.S_IMODE(s.st_mode)==0o600 and 0<s.st_size<=4096,"unsafe retained pin")
        with os.fdopen(os.dup(fd),"rb") as stream:raw=stream.read(4097)
        stable=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_gid,x.st_size,x.st_nlink,x.st_mtime_ns,x.st_ctime_ns)
        require(len(raw)==s.st_size and stable(s)==stable(os.fstat(fd))==stable(path.lstat()),"retained pin drift")
        row=json.loads(raw)
        require(encode(row)==raw,"retained pin encoding")
        require(type(row) is dict and set(row)=={"format","run_id","manifest_sha256","checkpoint_id","expires_at_ms","terminal","outer_sha256","started_sha256"} and
                row["format"]==PIN_FORMAT and row["terminal"]=="COMPLETE" and row["run_id"]==run and pin(row["manifest_sha256"]) and pin(row["checkpoint_id"]) and
                type(row["expires_at_ms"]) is int and now_ms()<row["expires_at_ms"],"retained pin invalid")
        expected=read_provisional(root,run,owner)
        require({k:v for k,v in row.items() if k not in ("terminal","outer_sha256")} | {"format":PROVISIONAL_FORMAT} == expected,"terminal content mismatch")
        body=read_bound(attempt(root,run,owner)/"outer.json",MAX_META,owner)
        record=json.loads(body)
        require(sha(body)==row["outer_sha256"] and encode(record)==body and
                record==outer_record(root,run,expected,record["cell_observation_candidate"],record["scenario"],owner),"terminal outer binding")
        return row
    finally:os.close(fd)

def provisional_resource_pin(root,run,owner=0):
    receipt=read_provisional(root,run,owner)
    runs,_=store(root,owner);dst=private_dir(runs/run,owner)
    def read_bound(name,limit):
        path=dst/name
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
        try:
            st=os.fstat(fd)
            require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==owner and st.st_nlink==1 and
                stat.S_IMODE(st.st_mode)==0o600 and 0<st.st_size<=limit,"unsafe resource file")
            with os.fdopen(os.dup(fd),"rb") as stream:raw=stream.read(limit+1)
            stable=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_gid,x.st_size,x.st_nlink,x.st_mtime_ns,x.st_ctime_ns)
            require(len(raw)==st.st_size and stable(st)==stable(os.fstat(fd))==stable(path.lstat()),"resource file drift")
            return raw
        finally:os.close(fd)
    raw=read_bound("manifest.json",4096)
    require(sha(raw)==receipt["manifest_sha256"],"resource manifest pin")
    m=json.loads(raw);require(m["format"]=="AISN-M09-EVIDENCE-CAPSULE-v2","resource manifest version")
    body=read_bound("resource.json",MAX_META);entry=m["files"]["resource.json"]
    require(entry=={"sha256":sha(body),"bytes":len(body)},"resource file pin")
    data=json.loads(body);claimed=data.pop("resource_sha256")
    require(pin(claimed) and sha(json.dumps(data,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii"))==claimed,"resource dossier digest")
    return claimed

# Negative evidence is disjoint from success custody and never has a checkpoint ID.
FAILURE_FORMAT="AISN-M09-FAILURE-v1"
PHASES={"prepare","capture_hold","fence_drain","finalize","verify_finalized","transfer_sign","sign",
        "transfer_publish","publish","transfer_read","read","complete","audit","outer"}
CODES={"PIPELINE_DENIED","OUTER_FAILURE","INNER_FAILURE","CAPTURE_INCOMPLETE","HOLDER_UNAVAILABLE",
       "PREFIX_PAIR_UNAVAILABLE","PREFIX_TIMEOUT","FENCE_UNAVAILABLE","FENCE_TIMEOUT","ENDPOINT_UNAVAILABLE",
       "ENDPOINT_PENDING","ENDPOINT_LATE","ENDPOINT_MISMATCH","CAPTURE_UNAVAILABLE","FENCE_MISMATCH",
       "FINALIZE_UNAVAILABLE","FINALIZE_MISMATCH","FENCE_TRANSFER_DRIFT","INSTANCE_EXPIRED","INSTANCE_PEER_MISMATCH","INSTANCE_PIN_DRIFT","INSTANCE_ASSESSMENT_MISMATCH","INSTANCE_CHANNEL_LOST","INSTANCE_ADMISSION_DENIED"}

def attempt(root,run,owner):
    require(runid(run),"invalid run id")
    runs,_=store(root,owner);private_dir(runs/run,owner)
    return private_dir(root/"attempts"/run,owner)

def retain_prefix(root,run,roles,ids,handoff,copy_group,*,owner=0):
    """Call only with closed capture and holder roles. No key or arbitrary file.
    Atomic publication of a bounded raw prefix; semantic match is offline only."""
    ap=attempt(root,run,owner)
    if (ap/"prefix").exists():return
    pending=ap/"prefix.pending";pending.mkdir(mode=0o700)
    try:
        held=private_dir(roles/"holder",ids["holder"])
        names={p.name for p in held.iterdir()}
        require(2<=len(names)<=6,"prefix inventory")
        limits={"manifest.json":4096,**{f"{n:04d}.anchor":4096 for n in range(len(names)-1)}}
        require(names==set(limits),"prefix inventory")
        files={}
        for src,group,limit,uid in (("capture-db","db",{"broker.sqlite":MAX_DB},ids["capture"]),
                                    ("holder","holder",limits,ids["holder"])):
            d=pending/group;d.mkdir(mode=0o700)
            pins=copy_group(roles/src,d,uid,owner,limit)
            require(set(pins)==set(limit),"prefix copy inventory")
            for name,size in limit.items():
                raw=(d/name).read_bytes()
                require(0<len(raw)<=size and sha(raw)==pins[name],"prefix copy drift")
                files[group+"/"+name]={"sha256":pins[name],"bytes":len(raw)}
        raw=encode(handoff);write_new(pending/"handoff.json",raw,MAX_META)
        files["handoff.json"]={"sha256":sha(raw),"bytes":len(raw)}
        require(sum(x["bytes"] for x in files.values())<=MAX_TOTAL,"prefix budget")
        write_new(pending/"manifest.json",encode({"format":"AISN-M09-PREFIX-v1","files":files}),4096)
        syncdir(pending);os.rename(pending,ap/"prefix");syncdir(ap)
    except BaseException:
        if pending.is_dir():shutil.rmtree(pending);syncdir(ap)
        raise

def record_reason(root,run,phase,code,owner=0):
    ap=attempt(root,run,owner)
    row={"phase":phase if phase in PHASES else "audit","code":code if code in CODES else "PIPELINE_DENIED"}
    write_new(ap/"reason.json",encode(row),4096);syncdir(ap)

def publish_failure(root,run,owner=0,*,negative=None,fault=None):
    """Outer only, after inner has been stopped/reaped. Pin last; no retry."""
    with terminal_lock(root,run,owner):
        no_terminal(root,run)
        return _publish_failure(root,run,owner,negative=negative,fault=fault)

def _publish_failure(root,run,owner,*,negative=None,fault=None):
    ap=attempt(root,run,owner)
    pins=private_dir(root/"failure-pins",owner)
    # A torn prefix is never included; no active inner remains.
    pending=ap/"prefix.pending"
    if pending.exists():shutil.rmtree(pending);syncdir(ap)
    if not (ap/"reason.json").exists():record_reason(root,run,"outer","OUTER_FAILURE",owner)
    start=(ap/"started.json").read_bytes()
    row=json.loads(start)
    require(row["run_id"]==run and pin(row["reference_sha256"]) and pin(row["runtime_sha256"]),"failure start identity")
    reason=(ap/"reason.json").read_bytes()
    why=json.loads(reason)
    require(set(why)=={"phase","code"} and why["phase"] in PHASES and why["code"] in CODES and encode(why)==reason,"failure reason invalid")
    prefix=ap/"prefix"
    has=prefix.is_dir()
    m={"format":FAILURE_FORMAT,"run_id":run,"created_at_ms":row["created_at_ms"],
       "expires_at_ms":row["created_at_ms"]+TTL_MS,"started_sha256":sha(start),"reason_sha256":sha(reason),
       "prefix_sha256":sha((prefix/"manifest.json").read_bytes()) if has else None}
    require(not any((ap/n).exists() for n in ("negative.json","fault.json","failure.json")),"failure already published")
    require(negative is None or fault is None,"exclusive failure dossier")
    def safe_wire(v):
        if type(v) is dict:return all(safe_wire(k) and safe_wire(x) for k,x in v.items())
        if type(v) is list:return all(safe_wire(x) for x in v)
        if type(v) is str:return all(32<=ord(c)<=126 for c in v)
        return type(v) is bool or v is None or type(v) is int and 0<=v<=9007199254740991
    if fault is not None:
        runs,success_pins=store(root,owner)
        require(has and not list(private_dir(runs/run,owner).iterdir()) and
                not (success_pins/(run+".json")).exists(),"fault custody requires closed prefix only")
        require(type(fault) is dict and set(fault)=={"format","scenario","audit","role_uids","plan_sha256","stage_sha256",
            "cell_observation_candidate","host_namespaces","cleanup","host_readback"} and
            fault["format"]=="AISN-M09-FAULT-CUSTODY-v1" and fault["cleanup"]=="COMPLETE" and fault["host_readback"]=="UNCHANGED" and
            fault["scenario"] in ("fault-endpoint-kill","fault-fence-stall","fault-fence-overflow"),"fault custody shape")
        require(why=={"phase":"fence_drain","code":"FENCE_TIMEOUT" if fault["scenario"]=="fault-fence-stall" else "ENDPOINT_UNAVAILABLE"},"fault reason mismatch")
        report=fault["cell_observation_candidate"]["observation"]
        require(report["run"]==run and report["reference_sha256"]==row["reference_sha256"] and
                report["runtime_sha256"]==row["runtime_sha256"] and report["scenario"]==fault["scenario"] and
                report["checkpoint_state"]=="UNKNOWN" and fault["audit"]["checkpoint"]=="ABSENT" and
                fault["audit"]["endpoint_capture"]=="UNAVAILABLE","fault binding")
        require(safe_wire(fault),"fault wire range")
        body=encode(fault);write_new(ap/"fault.json",body,MAX_META);syncdir(ap)
        m.update(format="AISN-M09-FAILURE-v3",fault_sha256=sha(body))
    if negative is not None:
        runs,success_pins=store(root,owner)
        require(has and not list(private_dir(runs/run,owner).iterdir()) and
                not (success_pins/(run+".json")).exists(),"negative custody requires closed prefix only")
        require(type(negative) is dict and set(negative)=={"format","scenario","audit","observed_b64","role_uids",
            "plan_sha256","stage_sha256","cell_observation_candidate","host_namespaces","cleanup","host_readback"} and
            negative["format"]=="AISN-M09-NEGATIVE-CUSTODY-v1" and negative["cleanup"]=="COMPLETE" and
            negative["host_readback"]=="UNCHANGED" and negative["scenario"] in ("wrong-genesis","wrong-owner","duplicate-json"),
            "negative custody shape")
        require(why=={"phase":"capture_hold","code":"PREFIX_PAIR_UNAVAILABLE" if negative["scenario"]=="wrong-genesis" else "CAPTURE_INCOMPLETE"},
                "negative reason mismatch")
        report=negative["cell_observation_candidate"]["observation"]
        require(report["run"]==run and report["reference_sha256"]==row["reference_sha256"] and
                report["runtime_sha256"]==row["runtime_sha256"] and report["scenario"]==negative["scenario"] and
                report["checkpoint_state"]=="UNKNOWN" and negative["audit"]["checkpoint"]=="ABSENT","negative binding")
        require(safe_wire(negative),"negative wire range")
        body=encode(negative)
        write_new(ap/"negative.json",body,MAX_META);syncdir(ap)
        m.update(format="AISN-M09-FAILURE-v2",negative_sha256=sha(body))
    raw=encode(m);write_new(ap/"failure.json",raw,4096);syncdir(ap)
    receipt={"format":"AISN-M09-FAILURE-PIN-v1","run_id":run,"manifest_sha256":sha(raw),"expires_at_ms":m["expires_at_ms"]}
    pending=ap/"failure.pending"
    write_new(pending,encode(receipt),4096);syncdir(ap)
    os.rename(pending,pins/(run+".json"));syncdir(pins);syncdir(ap)
    return receipt

# Read-only custody verification. This complements, never substitutes for,
# m09-capsule-review.mjs semantic replay or protected qualification.
SUITE_CASES=("normal","wrong-genesis","wrong-owner","duplicate-json",
             "fault-endpoint-kill","fault-fence-stall","fault-fence-overflow","resource","pair")
AGG_CASE_LIMIT=192*1024-1024
AGG_LIMIT=9*192*1024+16384
def terminal_ref(root,run,receipt,owner=0):
    require(runid(run),"terminal run")
    store(root,owner)
    require(receipt.get("format") in (PIN_FORMAT,"AISN-M09-FAILURE-PIN-v1"),"terminal receipt format")
    folder="pins" if receipt.get("format")==PIN_FORMAT else "failure-pins"
    raw=read_bound(root/folder/(run+".json"),4096,owner)
    require(json.loads(raw)==receipt,"terminal receipt mismatch")
    ref={"run_id":run,"pin_sha256":sha(raw)}
    review_terminal(root,run,ref["pin_sha256"],owner)
    return ref

def review_terminal(root,run,expected_pin_sha256,owner=0,*,aggregate=False):
    require(runid(run) and pin(expected_pin_sha256),"external terminal pin required")
    store(root,owner);ap=attempt(root,run,owner)
    success=root/"pins"/(run+".json");failure=root/"failure-pins"/(run+".json")
    require(os.path.lexists(success)!=os.path.lexists(failure),"terminal absent or conflicting")
    require(not any(os.path.lexists(ap/n) for n in ("success.pending","failure.pending")),"terminal pending")
    path=success if os.path.lexists(success) else failure
    raw=read_bound(path,4096,owner);receipt=json.loads(raw)
    require(sha(raw)==expected_pin_sha256 and encode(receipt)==raw,"external terminal pin mismatch")
    start=json.loads(read_bound(ap/"started.json",4096,owner))
    require(start["run_id"]==run and pin(start["reference_sha256"]) and pin(start["runtime_sha256"]),"terminal start")
    meta={"run_id":run,"pin_sha256":expected_pin_sha256,"reference_sha256":start["reference_sha256"],"runtime_sha256":start["runtime_sha256"]}
    if path==success:
        require(not os.path.lexists(ap/"failure.json") and not os.path.lexists(ap/"reason.json"),"success with failure record")
        require(read_pin(root,run,owner)==receipt,"terminal pin drift")
        record=json.loads(read_bound(ap/"outer.json",MAX_META,owner))
        report=record["cell_observation_candidate"];obs=report["observation"]
        meta.update(outcome="SUCCESS",scenario=record["scenario"],cleanup="COMPLETE",host_readback="UNCHANGED",native_sha256=obs["native_sha256"],
                    observation_sha256=report["observation_sha256"],checkpoint_id=receipt["checkpoint_id"])
        if aggregate:
            # Recover the exact review bytes through the terminal's manifest pin.
            dst=root/"runs"/run
            body=read_bound(dst/"manifest.json",4096,owner);manifest=json.loads(body)
            review=read_bound(dst/"review.json",MAX_META,owner)
            require(sha(body)==receipt["manifest_sha256"] and manifest["files"]["review.json"]=={"sha256":sha(review),"bytes":len(review)},"aggregate review pin")
            meta["aggregate_review"]=json.loads(review)
            for name,key in (("holder/0005.anchor","aggregate_final_anchor"),("holder/latest.json","aggregate_latest")):
                data=read_bound(dst/name,4096,owner)
                require(manifest["files"][name]=={"sha256":sha(data),"bytes":len(data)},"aggregate holder pin")
                meta[key]=json.loads(data)
    else:
        require(not os.path.lexists(ap/"outer.json"),"failure with outer record")
        require(set(receipt)=={"format","run_id","manifest_sha256","expires_at_ms"} and receipt["format"]=="AISN-M09-FAILURE-PIN-v1" and receipt["run_id"]==run,"failure pin shape")
        body=read_bound(ap/"failure.json",4096,owner);m=json.loads(body)
        require(sha(body)==receipt["manifest_sha256"] and encode(m)==body and m["run_id"]==run and
                m["created_at_ms"]==start["created_at_ms"] and m["expires_at_ms"]==receipt["expires_at_ms"]==m["created_at_ms"]+TTL_MS and
                m["created_at_ms"]<=now_ms()<m["expires_at_ms"],"failure manifest pin")
        reason=read_bound(ap/"reason.json",4096,owner)
        require(sha(read_bound(ap/"started.json",4096,owner))==m["started_sha256"] and sha(reason)==m["reason_sha256"],"failure metadata pin")
        prefix=m["prefix_sha256"]
        if prefix is not None:
            d=private_dir(ap/"prefix",owner);b=read_bound(d/"manifest.json",4096,owner);pm=json.loads(b)
            require(sha(b)==prefix and pm["format"]=="AISN-M09-PREFIX-v1","failure prefix pin")
            count=len(pm["files"])-3
            require(1<=count<=5,"failure prefix inventory")
            limits={"db/broker.sqlite":MAX_DB,"handoff.json":MAX_META,"holder/manifest.json":4096,
                    **{f"holder/{n:04d}.anchor":4096 for n in range(count)}}
            require(set(pm["files"])==set(limits),"failure prefix files")
            require({p.name for p in d.iterdir()}=={"db","holder","handoff.json","manifest.json"},"failure prefix directory")
            for group in ("db","holder"):
                gd=private_dir(d/group,owner)
                require({p.name for p in gd.iterdir()}=={k.split("/")[1] for k in limits if k.startswith(group+"/")},"failure group files")
            for name,limit in limits.items():
                b=read_bound(d/name,limit,owner)
                require(pm["files"][name]=={"sha256":sha(b),"bytes":len(b)},"failure prefix drift")
        kind=m["format"];extra={"AISN-M09-FAILURE-v2":"negative","AISN-M09-FAILURE-v3":"fault"}.get(kind)
        require(kind in (FAILURE_FORMAT,"AISN-M09-FAILURE-v2","AISN-M09-FAILURE-v3"),"failure format")
        require(set(m)=={"format","run_id","created_at_ms","expires_at_ms","started_sha256","reason_sha256","prefix_sha256"}|({extra+"_sha256"} if extra else set()),"failure manifest shape")
        require({p.name for p in ap.iterdir()}=={"started.json","reason.json","failure.json"}|({"prefix"} if prefix is not None else set())|({extra+".json"} if extra else set()),"failure attempt inventory")
        meta.update(outcome="FAILURE",scenario="unknown",cleanup="NOT_ATTESTED",host_readback="NOT_ATTESTED")
        if extra:
            b=read_bound(ap/(extra+".json"),MAX_META,owner);d=json.loads(b)
            require(sha(b)==m[extra+"_sha256"] and prefix is not None and d["cleanup"]=="COMPLETE" and d["host_readback"]=="UNCHANGED","failure dossier pin")
            report=d["cell_observation_candidate"];obs=report["observation"]
            require(obs["run"]==run and obs["scenario"]==d["scenario"] and obs["reference_sha256"]==meta["reference_sha256"] and obs["runtime_sha256"]==meta["runtime_sha256"] and
                    obs["checkpoint_state"]=="UNKNOWN" and pin(obs["native_sha256"]) and report["observation_sha256"]==digest(obs),"failure observation binding")
            meta.update(scenario=d["scenario"],cleanup="COMPLETE",host_readback="UNCHANGED",native_sha256=obs["native_sha256"],observation_sha256=report["observation_sha256"])
            if aggregate:
                meta["aggregate_failure"]=d
                meta["aggregate_reason"]=json.loads(reason)
    require(read_bound(path,4096,owner)==raw,"terminal pin drift")
    return meta

AGG_FLAGS={"authority":"UNVERIFIED","verdict":"UNKNOWN","coverage":"UNPROVEN",
           "protected_qualification":"NOT_RUN","live_execution":"NOT_RUN","runtime_admission":"DENIED",
           "host_policy_changes":0,"production_operations":0}
def aggregate_status(result):
    require(type(result) is dict and result.get("cleanup")=="COMPLETE" and result.get("host_readback")=="UNCHANGED" and
            all(type(result.get(k)) is type(v) and result.get(k)==v for k,v in AGG_FLAGS.items()),"aggregate status/readback")
# Only summaries emitted by the fixed supervisor are accepted. This is
# structural custody consistency, not a replay of the execution or authority.
PIPE_FLAGS={"authority","verdict","coverage","protected_qualification","live_execution","runtime_admission"}
PIPE_BASE=PIPE_FLAGS|{"status","checkpoint_state"}
PIPE_POSITIVE=PIPE_BASE|{"checkpoint_id","result_sha256","head","plan_sha256","runtime_sha256","observation_fence","fence_sha256"}
PIPE_FAILURE=PIPE_BASE|{"failed_phase","code","partial_state"}
HEAD_IDENTITY={"backend_id","namespace","scope","task_id","run_id","start_digest"}

def aggregate_cell_status(root,cell,tag,meta,owner):
    aggregate_status(cell)
    require(meta["cleanup"]==cell["cleanup"] and meta["host_readback"]==cell["host_readback"],"aggregate terminal readback")
    obs=cell["cell_observation_candidate"]["observation"]
    require(cell.get("resource_stress")==("LOW_CAP_CANDIDATE" if tag=="resource" else "NOT_RUN") and cell.get("io_enforcement")=="NOT_RUN","aggregate resource scope")
    pipeline=cell.get("pipeline")
    require(type(pipeline) is dict and all(pipeline.get(k)==AGG_FLAGS[k] for k in PIPE_FLAGS),"aggregate pipeline flags")
    observation_status="SAME_CELL_READBACK_CANDIDATE" if meta["outcome"]=="SUCCESS" else ("SAME_CELL_FAULT_READBACK_CANDIDATE" if tag.startswith("fault-") else "SAME_CELL_NEGATIVE_READBACK_CANDIDATE")
    require(obs.get("status")==observation_status and all(obs.get(k)==AGG_FLAGS[k] for k in ("authority","coverage","protected_qualification")),"aggregate observation status")
    if meta["outcome"]=="SUCCESS":
        require(cell.get("status")=="FIXED_CELL_PROBE_PASS" and "failure_pin" not in cell and
                cell["capsule"]["checkpoint_id"]==obs["checkpoint_id"]==meta["checkpoint_id"] and
                pipeline.get("status")=="LAB_PIPELINE_COMPLETE" and pipeline.get("checkpoint_state")=="CURRENT" and
                pipeline.get("checkpoint_id")==meta["checkpoint_id"],"aggregate positive status")
        require(all(pin(obs.get(k)) and pipeline.get(k)==obs[k] for k in ("result_sha256","runtime_sha256","fence_sha256","plan_sha256")),"aggregate pipeline observation binding")
        head=pipeline.get("head")
        require(type(head) is dict and set(head)=={"identity","ordinal","root"} and type(head["ordinal"]) is int and head["ordinal"]==5 and pin(head["root"])
                and type(head["identity"]) is dict and set(head["identity"])==HEAD_IDENTITY
                and all(type(v) is str and 0<len(v)<=128 for v in head["identity"].values())
                and pin(obs.get("start_sha256")) and head["identity"]["start_digest"]==obs["start_sha256"],"aggregate pipeline START binding")
        require(set(pipeline)==PIPE_POSITIVE and pipeline["observation_fence"]=="FENCE_DRAIN_MATCH","aggregate positive pipeline shape")
        retained=meta["aggregate_review"];request=retained["request"];proof=retained["proof"]
        require(meta["aggregate_final_anchor"]=={"head":head,"kind":"TERMINAL"} and
                meta["aggregate_latest"]=={"head":head,"id":meta["checkpoint_id"]},"aggregate final holder binding")
        require(request["fence"]["head"]["identity"]==head["identity"] and request["plan_sha256"]==obs["plan_sha256"] and cell.get("audit")==proof and
                request["checkpoint_id"]==obs["checkpoint_id"] and "instance_admission" in cell and "instance" in request and cell["instance_admission"]==request["instance"] and
                "limits_readback" in cell and cell["limits_readback"]==obs["after"]["limits"],"aggregate retained review binding")
        require("failure_pin" not in cell and ("resource_candidate" in cell)==(tag=="resource") and
                ("isolation_candidate" in cell)==(tag=="pair"),"aggregate positive case fields")
        if tag=="resource":
            retained=json.loads(read_bound(root/"runs"/meta["run_id"]/"resource.json",MAX_META,owner))
            require(cell.get("resource_candidate")==retained and retained.get("resource_sha256")==digest({k:v for k,v in retained.items() if k!="resource_sha256"}),"aggregate resource status")
        if tag=="pair":
            isolation=cell.get("isolation_candidate",{})
            require(isolation.get("isolation_sha256")==digest({k:v for k,v in isolation.items() if k!="isolation_sha256"}) and isolation.get("run")==meta["run_id"] and isolation.get("role_uids")==request["role_uids"] and
                    all(isolation.get(k)==AGG_FLAGS[k] for k in ("authority","coverage","protected_qualification")),"aggregate isolation status")
    else:
        require(cell.get("status")==("FIXED_CELL_FAULT_CANDIDATE" if tag.startswith("fault-") else "FIXED_CELL_NEGATIVE_CANDIDATE") and
                "capsule" not in cell and cell.get("scenario")==obs.get("scenario")==tag and obs.get("checkpoint_state")=="UNKNOWN" and pipeline.get("status")=="DENIED" and pipeline.get("checkpoint_state")=="UNKNOWN","aggregate failure status")
        require(set(pipeline)==PIPE_FAILURE and pipeline["partial_state"]=="NO_RETRY_CUSTODY_UNVERIFIED","aggregate failure pipeline shape")
        retained=meta["aggregate_failure"];reason=meta["aggregate_reason"]
        require(pipeline["failed_phase"]==reason["phase"] and pipeline["code"]==reason["code"],"aggregate failure reason binding")
        keys={"scenario","audit","role_uids","plan_sha256","stage_sha256","cell_observation_candidate"}|({"observed_b64"} if not tag.startswith("fault-") else set())
        require(all(k in cell and cell[k]==retained[k] for k in keys) and
                pin(obs.get("plan_sha256")) and obs["plan_sha256"]==cell["plan_sha256"] and
                pin(obs.get("start_sha256")) and obs["start_sha256"]==cell["stage_sha256"] and
                obs.get("fault_audit_sha256" if tag.startswith("fault-") else "negative_audit_sha256")==digest(cell["audit"]),"aggregate retained failure binding")
        require(not any(k in cell for k in ("resource_candidate","isolation_candidate","instance_admission","limits_readback","checkpoint_id","result_sha256","fence_sha256")),"aggregate failure success fields")

def aggregate_members(root,kind,cases,owner):
    require(kind in ("pair","suite") and type(cases) is list,"aggregate kind")
    expected=("pair",) if kind=="pair" else SUITE_CASES
    require([c["case"] for c in cases]==list(expected),"aggregate schedule")
    seen=set();binding=None
    for case in cases:
        tag=case["case"]
        is_pair=tag=="pair"
        require(set(case)=={"case","result_sha256","members","result"}|({"pair_ref"} if kind=="suite" and is_pair else set()) and pin(case["result_sha256"]),"aggregate case")
        result=case["result"]
        require(type(result) is dict and "aggregate_ref" not in result and
                len(json.dumps(result,sort_keys=True,ensure_ascii=True,separators=(",",":")).encode("ascii"))<=AGG_CASE_LIMIT and
                digest(result)==case["result_sha256"],"aggregate exact result binding")
        aggregate_status(result)
        if is_pair:
            require(result.get("format")=="AISN-M09-PAIR-CANDIDATE-v1" and result.get("pair_sha256")==digest({k:v for k,v in result.items() if k!="pair_sha256"})
                    and result.get("overlap")=="BOTH_ENDPOINTS_READY_BEFORE_RELEASE" and result.get("marker_barrier")=="BOTH_REPORTS_BEFORE_REMOVAL","aggregate pair status")
        cells=result["results"] if is_pair else [result]
        require(type(cells) is list and len(cells)==(2 if is_pair else 1),"aggregate result inventory")
        members=case["members"]
        require(type(members) is list and len(members)==(2 if is_pair else 1),"aggregate member count")
        checkpoints=[]
        for entry,cell in zip(members,cells):
            require(set(entry)=={"run_id","pin_sha256","observation_sha256"} and entry["run_id"] not in seen,"aggregate run inventory")
            meta=review_terminal(root,entry["run_id"],entry["pin_sha256"],owner,aggregate=True)
            require(meta["scenario"]==tag and meta["outcome"]==("SUCCESS" if tag in ("normal","resource","pair") else "FAILURE") and
                    meta.get("observation_sha256")==entry["observation_sha256"],"aggregate member binding")
            aggregate_cell_status(root,cell,tag,meta,owner)
            report=cell["cell_observation_candidate"]
            require(cell["terminal_ref"]=={k:entry[k] for k in ("run_id","pin_sha256")} and
                    report["observation_sha256"]==entry["observation_sha256"]==digest(report["observation"]),"aggregate result member")
            receipt=cell["capsule"] if meta["outcome"]=="SUCCESS" else cell["failure_pin"]
            require(sha(encode(receipt))==entry["pin_sha256"],"aggregate result terminal pin")
            current=tuple(meta[k] for k in ("reference_sha256","runtime_sha256","native_sha256"))
            if binding is None:binding=current
            require(current==binding,"aggregate runtime drift")
            seen.add(entry["run_id"])
            if is_pair:checkpoints.append(meta["checkpoint_id"])
        if is_pair:
            require(len(set(checkpoints))==2,"aggregate checkpoint collision")
            ready=result.get("ready")
            require(type(ready) is list and len(ready)==2,"aggregate pair ready inventory")
            for i,(r,cell) in enumerate(zip(ready,cells)):
                obs=cell["cell_observation_candidate"]["observation"];isolation=cell["isolation_candidate"]
                require(type(r) is dict and r.get("event")=="PAIR_READY" and r.get("run")==obs["run"] and
                        r.get("before")==obs.get("before") and r.get("stage_sha256")==obs["start_sha256"] and r.get("plan_sha256")==obs["plan_sha256"] and
                        isolation.get("peer")==members[1-i]["run_id"] and isolation.get("leaf")==obs["before"]["leaf"] and
                        isolation.get("role_uids")==r.get("role_uids") and isolation.get("endpoint_uid")==r.get("endpoint_uid"),"aggregate pair ready binding")
        if kind=="suite" and is_pair:
            r=case["pair_ref"]
            require(set(r)=={"kind","anchor","sha256"} and r["kind"]=="pair" and r["anchor"]==members[0]["run_id"],"aggregate pair ref")
            pair=read_aggregate(root,"pair",r["anchor"],r["sha256"],owner)
            require(pair["cases"]==[{k:v for k,v in case.items() if k!="pair_ref"}],"aggregate pair drift")
    require(len(seen)==(2 if kind=="pair" else 10),"aggregate run total")
    return binding

def publish_aggregate(root,kind,cases,owner=0):
    binding=aggregate_members(root,kind,cases,owner)
    anchor=cases[0]["members"][0]["run_id"]
    row={"format":"AISN-M09-AGGREGATE-v1","kind":kind,"anchor":anchor,"cases":cases,
         "reference_sha256":binding[0],"runtime_sha256":binding[1],"native_sha256":binding[2],
         "cleanup":"COMPLETE","host_readback":"UNCHANGED"}
    raw=encode(row)
    with terminal_lock(root,anchor,owner):
        ap=attempt(root,anchor,owner);dest=ap/(kind+".json");pending=ap/(kind+".pending")
        require(not os.path.lexists(dest) and not os.path.lexists(pending),"aggregate already reserved")
        write_new(pending,raw,AGG_LIMIT);syncdir(ap);os.rename(pending,dest);syncdir(ap)
    return {"kind":kind,"anchor":anchor,"sha256":sha(raw)}

def read_aggregate(root,kind,anchor,expected_sha256,owner=0):
    require(kind in ("pair","suite") and runid(anchor) and pin(expected_sha256),"external aggregate pin required")
    ap=attempt(root,anchor,owner)
    require(not os.path.lexists(ap/(kind+".pending")),"aggregate pending")
    raw=read_bound(ap/(kind+".json"),AGG_LIMIT,owner);row=json.loads(raw)
    require(sha(raw)==expected_sha256 and encode(row)==raw and set(row)=={"format","kind","anchor","cases","reference_sha256","runtime_sha256","native_sha256","cleanup","host_readback"} and
            row["format"]=="AISN-M09-AGGREGATE-v1" and row["kind"]==kind and row["anchor"]==anchor and row["cleanup"]=="COMPLETE" and row["host_readback"]=="UNCHANGED","aggregate record pin")
    require(row["cases"][0]["members"][0]["run_id"]==anchor,"aggregate anchor")
    require(aggregate_members(root,kind,row["cases"],owner)==tuple(row[k] for k in ("reference_sha256","runtime_sha256","native_sha256")),"aggregate binding")
    require(read_bound(ap/(kind+".json"),AGG_LIMIT,owner)==raw,"aggregate drift")
    return row

def main():
    import sys
    flags={"authority":"UNVERIFIED","verdict":"UNKNOWN","coverage":"UNPROVEN","protected_qualification":"NOT_RUN","runtime_admission":"DENIED","live_execution":"NOT_RUN"}
    try:
        args=sys.argv[1:]
        if len(args)==4 and args[0]=="--review-terminal":
            meta=review_terminal(pathlib.Path(args[1]),args[2],args[3],os.getuid())
            out={"status":"TERMINAL_CUSTODY_MATCH","terminal":meta}
        elif len(args)==5 and args[0]=="--review-aggregate":
            row=read_aggregate(pathlib.Path(args[1]),args[2],args[3],args[4],os.getuid())
            out={"status":"AGGREGATE_CUSTODY_MATCH","kind":row["kind"],"anchor":row["anchor"],"sha256":args[4]}
        else:raise RuntimeError("external pin required")
        print(json.dumps({**flags,**out,"semantic_replay":"NOT_RUN"},sort_keys=True));return 0
    except (RuntimeError,OSError,ValueError,TypeError,KeyError,IndexError):
        print(json.dumps({**flags,"status":"DENIED","code":"TERMINAL_OR_AGGREGATE_UNAVAILABLE_OR_INVALID"},sort_keys=True));return 2
if __name__=="__main__":
    raise SystemExit(main())
