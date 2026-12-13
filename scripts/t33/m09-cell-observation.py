"""Read-only, bounded same-cell observations for the fixed M09 candidate.

Not a stress test, signed authority, or independent qualification. No CLI.
Only the root-installed supervisor calls capture on its already owned cell.
"""
import hashlib
import json
import os
import pathlib
import re
import stat

FORMAT = "AISN-M09-SAME-CELL-OBSERVATION-v1"
MAX_COUNTER = (1 << 64) - 1
COUNTERS = {
    "cpu.stat": ("usage_usec", "user_usec", "system_usec", "nr_periods", "nr_throttled", "throttled_usec"),
    "memory.events": ("low", "high", "max", "oom", "oom_kill"),
    "pids.events": ("max",),
}

def require(ok, why):
    if not ok:
        raise RuntimeError("same-cell: " + why)

def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode("ascii")).hexdigest()

def bounded(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as f:
        require(stat.S_ISREG(os.fstat(f.fileno()).st_mode), "non-file observation")
        raw = f.read(limit + 1)
    require(len(raw) <= limit, "observation size")
    return raw

def text(path, limit=65536):
    return bounded(path, limit).decode("ascii").strip()

def number(s):
    require(type(s) is str and re.fullmatch(r"[0-9]{1,20}", s) is not None, "counter syntax")
    n = int(s)
    require(n <= MAX_COUNTER, "counter overflow")
    return n

def counters(raw, required):
    values = {}
    for line in raw.splitlines():
        p = line.split()
        require(len(p) == 2 and re.fullmatch(r"[a-zA-Z0-9_]{1,64}", p[0]) is not None and p[0] not in values, "counter row")
        values[p[0]] = number(p[1])
    require(set(required) <= set(values), "counter unavailable")
    return {k: values[k] for k in required}

def inode(path):
    s = path.stat(follow_symlinks=False)
    require(stat.S_ISDIR(s.st_mode), "not a directory")
    return {"device": s.st_dev, "inode": s.st_ino}

def mounts(lines, root, validate, records):
    require(validate(records(lines), root, ["/usr", "/runtime"]), "mount policy drift")
    rows = {}
    prefix = str(root)
    for line in lines:
        left, right = line.split(" - ", 1)
        fields, fs = left.split(), right.split()
        if fields[4] != prefix and not fields[4].startswith(prefix + "/"):
            continue
        name = fields[4][len(prefix):] or "/"
        require(name not in rows and len(fs) >= 3, "mount identity")
        rows[name] = {"id": number(fields[0]), "parent": number(fields[1]),
                      "device": fields[2], "type": fs[0], "flags": sorted(fields[5].split(",")),
                      "backing_sha256": digest([fields[3], fs[1], sorted(fs[2].split(","))])}
    require(set(rows) == {"/", "/usr", "/runtime", "/work", "/proc"}, "mount inventory")
    return rows

def capture(cell, leaf, host, limits, work_bytes, *, ns_ids, ns_distinct, read_mounts, validate_mounts, mount_records, routes):
    # The caller validates root ownership and exact leaf before this read.
    cell, leaf = pathlib.Path(cell), pathlib.Path(leaf)
    leaf_id, cell_id = inode(leaf), inode(cell)
    ns = ns_ids()
    require(ns_distinct(host, ns), "namespace identity")
    observed_mounts = mounts(read_mounts(), cell, validate_mounts, mount_records)
    v = os.statvfs(cell / "work")
    capacity = {"bytes": v.f_frsize * v.f_blocks, "inodes": v.f_files}
    require(0 < capacity["bytes"] <= work_bytes and 0 < capacity["inodes"] <= 4096, "workspace capacity")
    observed_limits = {k: text(leaf/k, 128) for k in limits}
    require(observed_limits == limits, "limit drift")
    require(text(leaf/"cgroup.type", 128) == "domain", "leaf type")
    require(not text(leaf/"cgroup.procs") and number(text(leaf/"pids.current", 128)) == 0, "leaf still populated")
    require(counters(text(leaf/"cgroup.events"), ("populated",))["populated"] == 0, "populated leaf")
    observed = {n: counters(text(leaf/n), keys) for n, keys in COUNTERS.items()}
    io = bounded(leaf/"io.stat", 65536)
    # Presence and exact-byte digest only; do not infer block-device enforcement.
    net = routes()
    require([x[1] for x in net["links"]] == ["lo"] and not any(
        x.get("dst") == "default" or x.get("dev") not in (None, "lo") for x in net["v4"] + net["v6"]), "network drift")
    require(inode(leaf) == leaf_id and inode(cell) == cell_id and ns_ids() == ns, "identity changed during sample")
    return {"leaf": leaf_id, "cell": cell_id, "namespaces": ns, "mounts": observed_mounts,
            "limits": observed_limits, "work_capacity": capacity, "route_sha256": digest(net),
            "population": {"populated": 0, "pids_current": 0},
            "counters": observed, "memory_current": number(text(leaf/"memory.current", 128)),
            "io_stat": {"sha256": hashlib.sha256(io).hexdigest(), "bytes": len(io)}}

STABLE = ("leaf", "cell", "namespaces", "mounts", "limits", "work_capacity", "route_sha256")

def compare_samples(before,after):
    require(type(before) is type(after) is dict, "sample type")
    keys = set(STABLE) | {"counters", "memory_current", "io_stat", "population"}
    require(set(before) == set(after) == keys, "sample shape")
    require(all(before[k] == after[k] for k in STABLE), "cell identity or policy drift")
    require(before["population"] == after["population"] == {"populated": 0, "pids_current": 0}, "nonquiescent sample")
    for sample in (before, after):
        require(type(sample["memory_current"]) is int and 0 <= sample["memory_current"] <= MAX_COUNTER, "memory sample")
        io = sample["io_stat"]
        require(type(io) is dict and set(io)=={"sha256","bytes"} and type(io["bytes"]) is int and 0<=io["bytes"]<=65536
                and type(io["sha256"]) is str and re.fullmatch(r"[a-f0-9]{64}",io["sha256"]) is not None, "I/O sample")
    delta = {}
    require(set(before["counters"]) == set(after["counters"]) == set(COUNTERS), "counter inventory")
    for name, fields in COUNTERS.items():
        require(set(before["counters"][name]) == set(after["counters"][name]) == set(fields), "counter fields")
        delta[name] = {}
        for key in fields:
            a, b = before["counters"][name][key], after["counters"][name][key]
            require(type(a) is type(b) is int and 0 <= a <= b <= MAX_COUNTER, "counter regression")
            delta[name][key] = b - a
    return delta

def compose(before, after, *, run, reference_pin, runtime_pin, native_pin, start_pin, plan_pin, fence_pin, checkpoint, result_pin):
    for pin in (reference_pin, runtime_pin, native_pin, start_pin, plan_pin, fence_pin, checkpoint, result_pin):
        require(type(pin) is str and re.fullmatch(r"[0-9a-f]{64}", pin) is not None, "binding pin")
    require(type(run) is str and re.fullmatch(r"[0-9a-f]{32}", run) is not None, "run identity")
    delta=compare_samples(before,after)
    row = {"format": FORMAT, "run": run, "reference_sha256": reference_pin, "runtime_sha256": runtime_pin,
           "native_sha256": native_pin, "start_sha256": start_pin, "plan_sha256": plan_pin,
           "fence_sha256": fence_pin, "checkpoint_id": checkpoint, "result_sha256": result_pin,
           "before": before, "after": after, "counter_delta": delta,
           "status": "SAME_CELL_READBACK_CANDIDATE", "resource_stress": "NOT_RUN",
           "io_enforcement": "NOT_RUN", "protected_qualification": "NOT_RUN",
           "authority": "UNVERIFIED", "coverage": "UNPROVEN"}
    return {"observation": row, "observation_sha256": digest(row)}

def verify(report, *, run, reference_pin, runtime_pin, native_pin, start_pin, plan_pin, fence_pin, checkpoint, result_pin, leaf):
    require(type(report) is dict and set(report) == {"observation", "observation_sha256"}, "report shape")
    row = report["observation"]
    require(type(row) is dict, "observation shape")
    expected = compose(row["before"], row["after"], run=run, reference_pin=reference_pin,
                       runtime_pin=runtime_pin, native_pin=native_pin, start_pin=start_pin, plan_pin=plan_pin,
                       fence_pin=fence_pin, checkpoint=checkpoint, result_pin=result_pin)
    require(report == expected and row["before"]["leaf"] == inode(leaf), "report or outer leaf mismatch")
    return report["observation_sha256"]


NEGATIVE_FORMAT="AISN-M09-SAME-CELL-NEGATIVE-v1"
NEGATIVE_SCENARIOS=("wrong-genesis","wrong-owner","duplicate-json")

def compose_negative(before,after,*,run,reference_pin,runtime_pin,native_pin,start_pin,plan_pin,scenario,audit):
    require(scenario in NEGATIVE_SCENARIOS and type(audit) is dict and audit.get("scenario")==scenario
            and audit.get("checkpoint")=="ABSENT","negative audit")
    for pin in (reference_pin,runtime_pin,native_pin,start_pin,plan_pin):
        require(type(pin) is str and re.fullmatch(r"[a-f0-9]{64}",pin) is not None,"negative binding")
    require(type(run) is str and re.fullmatch(r"[a-f0-9]{32}",run) is not None,"run identity")
    delta=compare_samples(before,after)
    row={"format":NEGATIVE_FORMAT,"run":run,"reference_sha256":reference_pin,"runtime_sha256":runtime_pin,
         "native_sha256":native_pin,"start_sha256":start_pin,"plan_sha256":plan_pin,"scenario":scenario,
         "negative_audit_sha256":digest(audit),"checkpoint_state":"UNKNOWN","before":before,"after":after,
         "counter_delta":delta,"status":"SAME_CELL_NEGATIVE_READBACK_CANDIDATE","resource_stress":"NOT_RUN",
         "io_enforcement":"NOT_RUN","protected_qualification":"NOT_RUN","authority":"UNVERIFIED","coverage":"UNPROVEN"}
    return {"observation":row,"observation_sha256":digest(row)}

def verify_negative(report,*,leaf,**bindings):
    require(type(report) is dict and set(report)=={"observation","observation_sha256"},"negative report")
    row=report["observation"]
    require(type(row) is dict,"negative row")
    require(report==compose_negative(row["before"],row["after"],**bindings) and row["before"]["leaf"]==inode(leaf),"negative leaf or binding mismatch")
    return report["observation_sha256"]

FAULT_SCENARIOS=("fault-endpoint-kill","fault-fence-stall","fault-fence-overflow")

def compose_fault(before,after,*,run,reference_pin,runtime_pin,native_pin,start_pin,plan_pin,scenario,audit):
    require(scenario in FAULT_SCENARIOS and type(audit) is dict and audit.get("scenario")==scenario
        and audit.get("checkpoint")=="ABSENT" and audit.get("endpoint_capture")=="UNAVAILABLE","fault audit")
    for pin in (reference_pin,runtime_pin,native_pin,start_pin,plan_pin):
        require(type(pin) is str and re.fullmatch(r"[a-f0-9]{64}",pin) is not None,"fault binding")
    require(type(run) is str and re.fullmatch(r"[a-f0-9]{32}",run) is not None,"run identity")
    row={"format":"AISN-M09-SAME-CELL-FAULT-v1","run":run,"reference_sha256":reference_pin,"runtime_sha256":runtime_pin,
         "native_sha256":native_pin,"start_sha256":start_pin,"plan_sha256":plan_pin,"scenario":scenario,
         "fault_audit_sha256":digest(audit),"checkpoint_state":"UNKNOWN","before":before,"after":after,
         "counter_delta":compare_samples(before,after),"status":"SAME_CELL_FAULT_READBACK_CANDIDATE","resource_stress":"NOT_RUN",
         "io_enforcement":"NOT_RUN","protected_qualification":"NOT_RUN","authority":"UNVERIFIED","coverage":"UNPROVEN"}
    return {"observation":row,"observation_sha256":digest(row)}

def verify_fault(report,*,leaf,**bindings):
    require(type(report) is dict and set(report)=={"observation","observation_sha256"},"fault report")
    row=report["observation"]
    require(type(row) is dict and report==compose_fault(row["before"],row["after"],**bindings)
        and row["before"]["leaf"]==inode(leaf),"fault leaf or binding mismatch")
    return report["observation_sha256"]

RESOURCE_PROFILE={"cpu.max":"25000 100000","memory.max":"67108864","memory.swap.max":"0","memory.oom.group":"1","pids.max":"1"}
NORMAL_LIMITS={"cpu.max":"100000 100000","memory.max":"805306368","memory.swap.max":"0","memory.oom.group":"1","pids.max":"64"}
RESOURCE_FIELDS={"cpu":("cpu.stat",("nr_throttled","throttled_usec","usage_usec")),
                 "memory":("memory.events",("max","oom","oom_kill")),
                 "pids":("pids.events",("max",))}

def validate_resource_row(row,kind,leaf):
    require(kind in RESOURCE_FIELDS and type(row) is dict and set(row)=={"kind","leaf","limits","before","after",
        "exit","stdout","watchdog_timeout","pids_current"} and row["kind"]==kind and row["leaf"]==leaf and row["limits"]==RESOURCE_PROFILE
        and row["watchdog_timeout"] is False and type(row["pids_current"]) is int and row["pids_current"]==0,"resource row")
    expect={"cpu":("EXIT_0","CPU_DONE"),"memory":("SIGKILL_9",""),"pids":("EXIT_0","PID_DENIED")}[kind]
    require((row["exit"],row["stdout"])==expect,"resource exit")
    _,fields=RESOURCE_FIELDS[kind]
    require(all(type(row[k]) is dict and set(row[k])==set(fields) for k in ("before","after")),"resource counters")
    for k in fields:
        a,b=row["before"][k],row["after"][k]
        require(type(a) is type(b) is int and 0<=a<b<=9007199254740991,"resource counter did not increase")
    return row

def validate_io_row(row,kind):
    require(type(row) is dict and set(row)=={"kind","count","errno","before","capacity"} and row["kind"]==kind and
        row["errno"]=="ENOSPC" and type(row["count"]) is int,"I/O row")
    c=row["capacity"];before=row["before"]
    for c in (before,row["capacity"]):
        require(type(c) is dict and set(c)=={"bytes","inodes","free_bytes","free_inodes"} and
        all(type(v) is int for v in c.values()) and c["bytes"]==1048576 and c["inodes"]==128 and
        0<=c["free_bytes"]<=c["bytes"] and 0<=c["free_inodes"]<=c["inodes"],"I/O capacity")
    require((kind=="byte" and 0<row["count"]==before["free_bytes"] and c["free_bytes"]==0 and c["free_inodes"]==before["free_inodes"]-1) or
        (kind=="inode" and 0<row["count"]==before["free_inodes"]<c["inodes"] and c["free_inodes"]==0 and c["free_bytes"]==before["free_bytes"]),"I/O exhaustion readback")
    return row

def validate_io_scope(scope,sample):
    require(type(scope) is dict and set(scope)=={"format","leaf","mount","probes","io_max","block_device_enforcement"} and
        scope["format"]=="AISN-M09-TMPFS-SCOPE-v1" and scope["leaf"]==sample["leaf"] and
        scope["mount"]==sample["mounts"]["/work"] and scope["mount"]["type"]=="tmpfs" and
        scope["block_device_enforcement"]=="NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET","I/O scope")
    pin=scope["io_max"]
    require(type(pin) is dict and set(pin)=={"sha256","bytes"} and type(pin["sha256"]) is str and
        re.fullmatch(r"[a-f0-9]{64}",pin["sha256"]) and type(pin["bytes"]) is int and 0<=pin["bytes"]<=65536,"I/O max inventory")
    require(type(scope["probes"]) is list and len(scope["probes"])==2,"I/O probe inventory")
    for kind,row in zip(("byte","inode"),scope["probes"]):validate_io_row(row,kind)
    return scope

def compose_resource(observation,probes,restored,*,run,ref,runtime,native,host,io_scope=None):
    require(type(observation) is dict and set(observation)=={"observation","observation_sha256"},"resource observation envelope")
    r=observation["observation"];a,b=r["before"],r["after"]
    expected=compose(a,b,run=run,reference_pin=ref,runtime_pin=runtime,native_pin=native,
        start_pin=r["start_sha256"],plan_pin=r["plan_sha256"],fence_pin=r["fence_sha256"],
        checkpoint=r["checkpoint_id"],result_pin=r["result_sha256"])
    require(observation==expected and a["limits"]==NORMAL_LIMITS and set(host)==set(a["namespaces"]) and
        all(host[k]!=a["namespaces"][k] for k in host),"resource observation binding")
    compare_samples(a,restored);compare_samples(restored,b)
    require(type(probes) is list and len(probes)==3,"resource probe inventory")
    for kind,row in zip(RESOURCE_FIELDS,probes):
        validate_resource_row(row,kind,a["leaf"])
        group,fields=RESOURCE_FIELDS[kind]
        require(all(a["counters"][group][k]<=row["before"][k]<row["after"][k]<=restored["counters"][group][k]
            for k in fields),"resource counter interval")
    body={"format":"AISN-M09-SAME-CELL-RESOURCE-v1","profile":"FIXED_LOW_CAP","probes":probes,
        "restored":restored,"cell_observation_candidate":observation,"host_namespaces":host,
        "resource_stress":"LOW_CAP_CANDIDATE","operational_limits_stress":"NOT_RUN","io_enforcement":"NOT_RUN",
        "protected_qualification":"NOT_RUN","authority":"UNVERIFIED","coverage":"UNPROVEN"}
    if io_scope is not None:
        body["format"]="AISN-M09-SAME-CELL-RESOURCE-v2"
        body["io_scope"]=validate_io_scope(io_scope,a)
    def safe_wire(v):
        if type(v) is dict:return all(safe_wire(k) and safe_wire(x) for k,x in v.items())
        if type(v) is list:return all(safe_wire(x) for x in v)
        if type(v) is str:return all(32<=ord(c)<=126 for c in v)
        return type(v) is bool or v is None or type(v) is int and 0<=v<=9007199254740991
    require(safe_wire(body),"resource wire range")
    return {**body,"resource_sha256":digest(body)}
