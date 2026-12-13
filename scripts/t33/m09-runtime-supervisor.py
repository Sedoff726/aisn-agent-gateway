#!/usr/bin/env python3
"""M09 finite lab supervisor composition. No privileged execution CLI.

The internal pipeline is testable separately from admission. No qualification
evidence, host policy changes, live execution or authority grant is produced.
"""
import json
import os
import pathlib
import runpy
import selectors
import signal
import stat
import subprocess
import sys
import time

HERE=pathlib.Path(__file__).resolve().parent
A=runpy.run_path(str(HERE/"m09-runtime-adapter.py"))
require=A["require"]
PHASES=tuple(A["ROLES"])
FLAGS={"authority":"UNVERIFIED","verdict":"UNKNOWN","coverage":"UNPROVEN",
       "protected_qualification":"NOT_RUN","live_execution":"NOT_RUN"}
LIMIT=16384
TOTAL_SECONDS=30
PHASE_SECONDS=12

def remaining(end):
    left=end-time.monotonic()
    require(left>0,"supervisor deadline")
    return left

def close_owned(fds):
    while fds:
        os.close(fds.pop())

def strict_row(raw,limit=LIMIT):
    require(type(raw) is bytes and 0<len(raw)<=limit and raw.endswith(b"\n")
            and raw.count(b"\n")==1,"role output frame")
    def pairs(items):
        row={}
        for k,v in items:
            require(k not in row,"duplicate output key")
            row[k]=v
        return row
    def invalid(_):
        raise RuntimeError("invalid output constant")
    row=json.loads(raw.decode("utf8"),object_pairs_hook=pairs,parse_constant=invalid)
    require(type(row) is dict,"role output object")
    return row

class RoleExitFailure(RuntimeError):
    def __init__(self,phases):
        self.phases=frozenset(phases)
        super().__init__("role exit failure")

def collect_children(jobs,end,owned_fds,*,output_limit=LIMIT):
    """Bounded concurrent input/output, one owned process group per role.
    The mutable FD list transfers ownership; it is emptied on any exit."""
    children={}
    buffers={}
    sel=selectors.DefaultSelector()
    try:
        require(1<=len(jobs)<=2 and output_limit in (LIMIT, A["MAX_IPC"]),"role batch")
        for phase,spec,data in jobs:
            remaining(end)
            require(phase in PHASES and phase not in children and
                    type(data) is bytes and len(data)<=A["MAX_IPC"],"role request")
            p=subprocess.Popen(**spec,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE,start_new_session=True)
            children[phase]=p
            buffers[phase]={"stdout":bytearray(),"stderr":bytearray()}
            for name in ("stdin","stdout","stderr"):
                f=getattr(p,name)
                os.set_blocking(f.fileno(),False)
                sel.register(f,selectors.EVENT_WRITE if name=="stdin" else selectors.EVENT_READ,
                             (phase,name,memoryview(data) if name=="stdin" else None))
        # Close supervisor copies immediately, so peer death and EOF propagate.
        close_owned(owned_fds)
        while sel.get_map():
            events=sel.select(remaining(end))
            require(events,"role I/O timeout")
            for key,_ in events:
                phase,name,pending=key.data
                f=key.fileobj
                try:
                    if name=="stdin":
                        n=os.write(f.fileno(),pending[:4096]) if pending else 0
                        pending=pending[n:]
                        if pending:
                            sel.modify(f,selectors.EVENT_WRITE,(phase,name,pending))
                            continue
                    else:
                        part=os.read(f.fileno(),4096)
                        if part:
                            b=buffers[phase][name]
                            require(len(b)+len(part)<=(output_limit if name=="stdout" else LIMIT),"role output limit")
                            b.extend(part)
                            continue
                except BlockingIOError:
                    continue
                sel.unregister(f);f.close()
        failed=[phase for phase,p in children.items() if p.wait(timeout=remaining(end))!=0]
        if failed:raise RoleExitFailure(failed)
        return {phase:strict_row(bytes(buffers[phase]["stdout"]),output_limit) for phase in children}
    finally:
        close_owned(owned_fds)
        sel.close()
        # Do not signal a reaped PID/group; unreaped owned group IDs cannot be
        # recycled. Final cgroup qualification must also exclude escapees.
        for p in children.values():
            if p.returncode is None:
                try: os.killpg(p.pid,signal.SIGKILL)
                except ProcessLookupError: pass
        cleanup_error=False
        for p in children.values():
            try: p.wait(timeout=3)
            except subprocess.TimeoutExpired: cleanup_error=True
            for f in (p.stdin,p.stdout,p.stderr):
                if f is not None and not f.closed:f.close()
        require(not cleanup_error,"role reap failure")

class MeasuredBackend:
    """Trusted supervisor adapter. Construction does not launch anything.
    No CLI or admitted caller reaches its execution methods in this patch."""
    def __init__(self,root,tree,runtime_pin,ids,handoff,plan_pin):
        self.root=A["root_path"](root);self.tree=A["root_path"](tree)
        self.runtime_pin=runtime_pin;self.ids=dict(A["uidmap"](ids))
        self.handoff=json.loads(json.dumps(handoff,ensure_ascii=False))
        self.plan_pin=plan_pin
        require(A["hexpin"](runtime_pin) and A["hexpin"](plan_pin),"supervisor pins")
    def preflight(self):
        # This checks prepared inputs, not namespaces, cgroup, rootfs or
        # qualification. The reviewed qualification driver must supply those.
        require(os.geteuid()==0,"root supervisor required")
        s=self.root.stat()
        require(s.st_uid==0 and stat.S_IMODE(s.st_mode)==0o755 and
                self.tree!=self.root and self.tree not in self.root.parents and
                self.root not in self.tree.parents,"unsafe workspace")
        require({p.name for p in self.root.iterdir()}==set(A["DIRECTORIES"]),"workspace not fresh")
        for n,role in A["DIRECTORIES"].items():
            d=A["private_dir"](self.root/n,self.ids[role])
            require({p.name for p in d.iterdir()}==({"signer.pk8"} if n=="keys" else set()),"nonempty role workspace")
        key=self.root/"keys"/"signer.pk8";k=key.lstat()
        require(stat.S_ISREG(k.st_mode) and k.st_uid==self.ids["signer"] and
                k.st_gid==self.ids["signer"] and stat.S_IMODE(k.st_mode)==0o600 and
                k.st_nlink==1 and 0<k.st_size<=256,"witness key provisioning")
        require(A["runtime_inventory"](self.tree)==self.runtime_pin,"runtime pin mismatch")
    def job(self,phase,pipe=None,checkpoint=None,fence=None):
        data=A["role_request"](self.root,self.ids,self.handoff,self.plan_pin,phase,
                               pipe=pipe,checkpoint=checkpoint,fence=fence)
        spec=A["launch_spec"](self.tree,self.runtime_pin,self.ids,phase,pipe=pipe)
        return phase,spec,data
    def paired(self,end):
        return self._pair(end,"capture_prefix","hold_prefix")
    def finalize(self,end,fence):
        return self._pair(end,"finalize","hold_finalize",fence)
    def _pair(self,end,capture,hold,fence=None):
        fds=[]
        try:
            ar,aw=os.pipe();fds.extend((ar,aw))
            rr,rw=os.pipe();fds.extend((rr,rw))
            jobs=[self.job(hold,{"inputFd":rr,"outputFd":aw},fence=fence),
                  self.job(capture,{"inputFd":ar,"outputFd":rw},fence=fence)]
            return collect_children(jobs,min(end,time.monotonic()+PHASE_SECONDS),fds)
        finally:close_owned(fds)
    def single(self,phase,end,checkpoint=None):
        return collect_children([self.job(phase,checkpoint=checkpoint)],
                                min(end,time.monotonic()+PHASE_SECONDS),[])[phase]
    def fence_and_compare(self,end,head,result_pin):
        # No default successful barrier: only an independent cell backend may supply it.
        raise FenceFailure("FENCE_UNAVAILABLE")
    def verify_finalized(self,end,head,fence):
        raise FenceFailure("FENCE_UNAVAILABLE")
    def transfer(self,phase,checkpoint=None,sign_pins=None):
        return A["transfer_phase"](self.root,self.ids,phase,checkpoint,sign_pins=sign_pins)

def valid_head(head,stage_pin,ordinal=5):
    return (type(head) is dict and set(head)=={"identity","ordinal","root"} and
            type(head["ordinal"]) is int and head["ordinal"]==ordinal and A["hexpin"](head["root"]) and
            type(head["identity"]) is dict and set(head["identity"])==
            {"backend_id","namespace","scope","task_id","run_id","start_digest"} and
            all(type(v) is str and 0<len(v)<=128 for v in head["identity"].values()) and
            head["identity"]["start_digest"]==stage_pin)

def validate_role(row,phase,ids,plan_pin,stage_pin):
    common={"status","phase","uid","groups","plan_sha256","head",*FLAGS}
    extra=({"capture_state","result_sha256"} if phase in ("capture","capture_prefix","finalize") else {"count"} if phase in ("hold","hold_prefix","hold_finalize") else
           {"integrity","checkpoint_state","id","result_sha256","staging_semantics"})
    uid=ids[A["ROLES"][phase]]
    require(type(row) is dict and set(row)==common|extra and
            row["status"]=="LAB_ROLE_COMPLETE" and row["phase"]==phase and
            type(row["uid"]) is int and row["uid"]==uid and
            type(row["groups"]) is list and all(type(g) is int and g==uid for g in row["groups"]) and
            row["plan_sha256"]==plan_pin and all(row[k]==v for k,v in FLAGS.items()) and
            valid_head(row["head"],stage_pin,4 if phase in ("capture_prefix","hold_prefix") else 5),"role binding or status")
    if phase in ("capture","capture_prefix","finalize"):
        require(row["capture_state"]==("PREFIX_COMMITTED" if phase=="capture_prefix" else "STAGING_COMMITTED") and A["hexpin"](row["result_sha256"]),"capture incomplete")
    elif phase in ("hold","hold_prefix","hold_finalize"):
        require(type(row["count"]) is int and row["count"]=={"hold":6,"hold_prefix":5,"hold_finalize":1}[phase],"holder incomplete")
    else:
        require(row["staging_semantics"]=="MATCH" and A["hexpin"](row["id"]) and
                A["hexpin"](row["result_sha256"]) and
                (row["integrity"],row["checkpoint_state"])==
                (("SEALED","UNKNOWN") if phase=="sign" else ("PIN_MATCH","CURRENT")),"proof status")
    return row

def immutable_marker(root,name,value):
    root=A["root_path"](root)
    s=root.stat()
    require(s.st_uid==os.geteuid() and stat.S_IMODE(s.st_mode)&0o022==0,"unsafe supervisor root")
    data=json.dumps(value,sort_keys=True,separators=(",",":")).encode()
    fd=os.open(root/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"wb") as f:
        f.write(data);f.flush();os.fsync(f.fileno())
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

FENCE_CODES={"FENCE_UNAVAILABLE","FENCE_TIMEOUT","ENDPOINT_UNAVAILABLE","ENDPOINT_PENDING",
             "ENDPOINT_LATE","ENDPOINT_MISMATCH","HOLDER_UNAVAILABLE","CAPTURE_UNAVAILABLE",
             "CAPTURE_INCOMPLETE","FENCE_MISMATCH","FENCE_TRANSFER_DRIFT","FINALIZE_UNAVAILABLE","FINALIZE_MISMATCH","PREFIX_PAIR_UNAVAILABLE","PREFIX_TIMEOUT","INSTANCE_EXPIRED","INSTANCE_PEER_MISMATCH","INSTANCE_PIN_DRIFT","INSTANCE_ASSESSMENT_MISMATCH","INSTANCE_CHANNEL_LOST","INSTANCE_ADMISSION_DENIED"}

class FenceFailure(RuntimeError):
    def __init__(self,code):
        require(code in FENCE_CODES,"fence failure code")
        self.code=code
        super().__init__(code)

def validate_fence(row,head,result_pin):
    if not (type(row) is dict and set(row)=={"status","head","result_sha256","fence_sha256","prefix_pins"} and
            row["status"]=="FENCE_DRAIN_MATCH" and row["head"]==head and row["result_sha256"]==result_pin and
            A["hexpin"](row["fence_sha256"]) and
            type(row["prefix_pins"]) is dict and set(row["prefix_pins"])=={"sign-db","sign-hold"} and
            all(type(row["prefix_pins"][k]) is dict and set(row["prefix_pins"][k])==set(inv) and
                all(A["hexpin"](v) for v in row["prefix_pins"][k].values())
                for k,inv in (("sign-db",A["DB"]),("sign-hold",A["PREFIX_HISTORY"])))):
        raise FenceFailure("FENCE_MISMATCH")
    return row

def _pipeline(backend,stage_pin):
    """Internal one-shot composition. A backend is trusted supervisor code,
    never RPC/agent input. Tests use synthetic roles, not a protected run."""
    phase="prepare"
    try:
        ids=A["uidmap"](backend.ids);plan_pin=backend.plan_pin
        require(A["hexpin"](stage_pin) and A["hexpin"](plan_pin) and A["hexpin"](backend.runtime_pin),"supervisor pins")
        backend.preflight()
        immutable_marker(backend.root,"supervisor.started",{"plan":plan_pin,"stage":stage_pin,"runtime":backend.runtime_pin})
        end=time.monotonic()+TOTAL_SECONDS
        phase="capture_hold"
        try:pair=backend.paired(end)
        except RoleExitFailure as e:
            code="HOLDER_UNAVAILABLE" if e.phases=={"hold_prefix"} else "CAPTURE_INCOMPLETE" if e.phases=={"capture_prefix"} else "PREFIX_PAIR_UNAVAILABLE"
            raise FenceFailure(code) from e
        except (RuntimeError,subprocess.TimeoutExpired,OSError) as e:
            code="PREFIX_TIMEOUT" if isinstance(e,subprocess.TimeoutExpired) or str(e) in ("role I/O timeout","supervisor deadline") else "PREFIX_PAIR_UNAVAILABLE"
            raise FenceFailure(code) from e
        require(type(pair) is dict and set(pair)=={"capture_prefix","hold_prefix"},"pair output")
        try:capture=validate_role(pair["capture_prefix"],"capture_prefix",ids,plan_pin,stage_pin)
        except Exception as e:raise FenceFailure("CAPTURE_INCOMPLETE") from e
        try:hold=validate_role(pair["hold_prefix"],"hold_prefix",ids,plan_pin,stage_pin)
        except Exception as e:raise FenceFailure("HOLDER_UNAVAILABLE") from e
        require(capture["head"]==hold["head"],"prefix head mismatch")
        head=capture["head"];result_pin=capture["result_sha256"]
        phase="fence_drain";remaining(end)
        fenced=validate_fence(backend.fence_and_compare(end,head,result_pin),head,result_pin)
        remaining(end)
        immutable_marker(backend.root,"supervisor.fenced",fenced)
        phase="finalize";remaining(end)
        fence={k:fenced[k] for k in ("head","result_sha256","fence_sha256")}
        try: final=backend.finalize(end,fence)
        except Exception as e:raise FenceFailure("FINALIZE_UNAVAILABLE") from e
        require(type(final) is dict and set(final)=={"finalize","hold_finalize"},"finalize output")
        writer=validate_role(final["finalize"],"finalize",ids,plan_pin,stage_pin)
        holder=validate_role(final["hold_finalize"],"hold_finalize",ids,plan_pin,stage_pin)
        require(writer["head"]==holder["head"] and writer["result_sha256"]==result_pin,"finalize binding")
        head=writer["head"]
        phase="verify_finalized";remaining(end)
        expected_pins=backend.verify_finalized(end,head,fence)
        require(type(expected_pins) is dict and set(expected_pins)=={"sign-db","sign-hold"} and
                all(type(expected_pins[k]) is dict and set(expected_pins[k])==set(inv) and
                    all(A["hexpin"](v) for v in expected_pins[k].values())
                    for k,inv in (("sign-db",A["DB"]),("sign-hold",A["HISTORY"]))),"finalized pins")
        require(all(expected_pins["sign-hold"][k]==v for k,v in fenced["prefix_pins"]["sign-hold"].items()),"prefix holder drift")
        immutable_marker(backend.root,"supervisor.finalized",{"head":head,"fence_sha256":fence["fence_sha256"],"sign_pins":expected_pins})
        phase="transfer_sign";remaining(end)
        sign_pins=backend.transfer("sign")
        if sign_pins!=expected_pins:raise FenceFailure("FENCE_TRANSFER_DRIFT")
        phase="sign";remaining(end)
        signed=validate_role(backend.single("sign",end),"sign",ids,plan_pin,stage_pin)
        require(signed["head"]==head and signed["result_sha256"]==result_pin,"signer result mismatch")
        checkpoint=signed["id"]
        phase="transfer_publish";remaining(end)
        backend.transfer("publish",checkpoint,sign_pins)
        phase="publish";remaining(end)
        published=validate_role(backend.single("publish",end,checkpoint),"publish",ids,plan_pin,stage_pin)
        require(published["head"]==head and published["id"]==checkpoint and published["result_sha256"]==result_pin,"publisher result mismatch")
        phase="transfer_read";remaining(end)
        backend.transfer("read",checkpoint,sign_pins)
        phase="read";remaining(end)
        read=validate_role(backend.single("read",end,checkpoint),"read",ids,plan_pin,stage_pin)
        require(read["head"]==head and read["id"]==checkpoint and read["result_sha256"]==result_pin,"reader result mismatch")
        phase="complete";remaining(end)
        summary={**FLAGS,"runtime_admission":"DENIED","status":"LAB_PIPELINE_COMPLETE",
                 "checkpoint_state":"CURRENT","checkpoint_id":checkpoint,"result_sha256":result_pin,
                 "head":head,"plan_sha256":plan_pin,"runtime_sha256":backend.runtime_pin,
                 "observation_fence":"FENCE_DRAIN_MATCH","fence_sha256":fence["fence_sha256"]}
        immutable_marker(backend.root,"supervisor.complete",summary)
        return summary
    except Exception as e:
        return {**FLAGS,"runtime_admission":"DENIED","status":"DENIED","checkpoint_state":"UNKNOWN",
                "failed_phase":phase,"partial_state":"NO_RETRY_CUSTODY_UNVERIFIED",
                **({"code":e.code} if isinstance(e,FenceFailure) else {})}

def admit_protected_pipeline(*_args,**_kwargs):
    # No boolean, caller claims, M05 PASS or test backend can enable execution.
    return {**FLAGS,"runtime_admission":"DENIED","status":"DENIED",
            "code":"PROTECTED_RUNTIME_NOT_QUALIFIED"}

def main():
    if sys.argv[1:]!=["--check"]:
        print("Usage: m09-runtime-supervisor.py --check (no run CLI)",file=sys.stderr)
        return 2
    require(all((HERE.parent.parent/f).is_file() for f in A["FILES"]),"runtime source missing")
    print("M09_SUPERVISOR_STATIC "+json.dumps({**admit_protected_pipeline(),"status":"PASS",
          "host_policy_changes":0,"production_operations":0},sort_keys=True))
    return 0
if __name__=="__main__":
    sys.exit(main())
