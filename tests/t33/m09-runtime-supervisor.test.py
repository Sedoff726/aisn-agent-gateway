import copy
import json
import os
import pathlib
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
S=runpy.run_path(str(BASE/"scripts/t33/m09-runtime-supervisor.py"))
A=S["A"]
IDS={"capture":61001,"holder":61002,"signer":61003,"reader":61004}
PLAN="a"*64;STAGE="b"*64;RUNTIME="c"*64;RESULT="d"*64;CHECKPOINT="e"*64
PINS={k:{f:"1"*64 for f in inv} for k,inv in (("sign-db",A["DB"]),("sign-hold",A["HISTORY"]))}
HEAD={"identity":{"backend_id":"test","namespace":"test","scope":"fixture","task_id":"task",
                  "run_id":"run","start_digest":STAGE},"ordinal":5,"root":"f"*64}

PREFIX={**HEAD,"ordinal":4,"root":"a"*64}
PREFIX_PINS={k:{f:"1"*64 for f in inv} for k,inv in (("sign-db",A["DB"]),("sign-hold",A["PREFIX_HISTORY"]))}
FENCE="2"*64

def row(phase):
    uid=IDS[A["ROLES"][phase]]
    r={**S["FLAGS"],"status":"LAB_ROLE_COMPLETE","phase":phase,"uid":uid,"groups":[uid],
       "plan_sha256":PLAN,"head":copy.deepcopy(PREFIX if phase in ("capture_prefix","hold_prefix") else HEAD)}
    if phase in ("capture_prefix","finalize"):r.update(capture_state="PREFIX_COMMITTED" if phase=="capture_prefix" else "STAGING_COMMITTED",result_sha256=RESULT)
    elif phase in ("hold_prefix","hold_finalize"):r.update(count=5 if phase=="hold_prefix" else 1)
    else:r.update(integrity="SEALED" if phase=="sign" else "PIN_MATCH",
                  checkpoint_state="UNKNOWN" if phase=="sign" else "CURRENT",
                  id=CHECKPOINT,result_sha256=RESULT,staging_semantics="MATCH")
    return r

class SyntheticBackend:
    ids=IDS;plan_pin=PLAN;runtime_pin=RUNTIME
    def __init__(self,root,modify=lambda phase,r:r,fail=None):
        self.root=root;self.calls=[];self.modify=modify;self.fail=fail
    def preflight(self): pass
    def paired(self,end):
        self.calls.append("pair")
        return {p:self.modify(p,row(p)) for p in ("capture_prefix","hold_prefix")}
    def fence_and_compare(self,end,head,result_pin):
        self.calls.append("fence")
        if self.fail in S["FENCE_CODES"]-{"FINALIZE_UNAVAILABLE","FINALIZE_MISMATCH","PREFIX_PAIR_UNAVAILABLE","PREFIX_TIMEOUT"}:raise S["FenceFailure"](self.fail)
        return self.modify("fence",{"status":"FENCE_DRAIN_MATCH","head":copy.deepcopy(head),
                                    "result_sha256":result_pin,"fence_sha256":FENCE,"prefix_pins":copy.deepcopy(PREFIX_PINS)})
    def finalize(self,end,fence):
        self.calls.append("finalize")
        assert fence=={"head":PREFIX,"result_sha256":RESULT,"fence_sha256":FENCE}
        if self.fail=="FINALIZE_UNAVAILABLE":raise RuntimeError("finalize unavailable")
        return {p:self.modify(p,row(p)) for p in ("finalize","hold_finalize")}
    def verify_finalized(self,end,head,fence):
        self.calls.append("verify_finalized")
        if self.fail=="FINALIZE_MISMATCH":raise S["FenceFailure"](self.fail)
        assert head==HEAD and fence["head"]==PREFIX
        return self.modify("final_pins",copy.deepcopy(PINS))
    def transfer(self,phase,checkpoint=None,sign_pins=None):
        self.calls.append("transfer_"+phase)
        if self.fail=="transfer_"+phase:raise RuntimeError("copy failed")
        if phase=="sign":
            assert checkpoint is None and sign_pins is None
            return {} if self.fail=="drift" else copy.deepcopy(PINS)
        assert checkpoint==CHECKPOINT and sign_pins==PINS
    def single(self,phase,end,checkpoint=None):
        self.calls.append(phase)
        assert checkpoint==(None if phase=="sign" else CHECKPOINT)
        return self.modify(phase,row(phase))

def spec(code,*args,fds=()):
    return {"args":[sys.executable,"-I","-S","-c",code,*args],"cwd":"/",
            "env":{"PATH":"/usr/bin:/bin"},"close_fds":True,"pass_fds":fds}

class Supervisor(unittest.TestCase):
    def setUp(self):
        self.t=tempfile.TemporaryDirectory()
        self.addCleanup(self.t.cleanup)
        self.root=pathlib.Path(self.t.name).resolve()
    def test_exact_finite_pipeline_and_no_replay(self):
        b=SyntheticBackend(self.root)
        out=S["_pipeline"](b,STAGE)
        self.assertEqual(out["status"],"LAB_PIPELINE_COMPLETE")
        self.assertEqual(out["checkpoint_id"],CHECKPOINT)
        self.assertEqual(out["runtime_admission"],"DENIED")
        self.assertEqual(out["protected_qualification"],"NOT_RUN")
        self.assertEqual(b.calls,["pair","fence","finalize","verify_finalized","transfer_sign","sign","transfer_publish","publish","transfer_read","read"])
        self.assertEqual(json.loads((self.root/"supervisor.complete").read_text()),out)
        self.assertEqual(json.loads((self.root/"supervisor.fenced").read_text())["prefix_pins"],PREFIX_PINS)
        self.assertEqual(json.loads((self.root/"supervisor.finalized").read_text())["sign_pins"],PINS)
        self.assertEqual(out["observation_fence"],"FENCE_DRAIN_MATCH")
        again=SyntheticBackend(self.root)
        self.assertEqual(S["_pipeline"](again,STAGE)["failed_phase"],"prepare")
        self.assertEqual(again.calls,[])
    def test_pair_mismatch_stops_before_transfer(self):
        def change(p,r):
            if p=="hold_prefix":r["head"]["root"]="0"*64
            return r
        b=SyntheticBackend(self.root,change)
        out=S["_pipeline"](b,STAGE)
        self.assertEqual(out["failed_phase"],"capture_hold")
        self.assertEqual(b.calls,["pair"])
        self.assertFalse((self.root/"supervisor.complete").exists())
    def test_forged_role_binding_or_qualification_denied(self):
        cases=[("uid",0),("groups",[61002,999]),("plan_sha256","0"*64),
               ("protected_qualification","PASS"),("authority","VERIFIED"),("count",6)]
        for i,(k,v) in enumerate(cases):
            d=self.root/str(i);d.mkdir()
            b=SyntheticBackend(d,lambda p,r: {**r,k:v} if p=="hold_prefix" else r)
            self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],"capture_hold")
            self.assertEqual(b.calls,["pair"])
    def test_signer_cannot_publish_or_change_result(self):
        for i,(k,v) in enumerate((("checkpoint_state","CURRENT"),("result_sha256","1"*64))):
            d=self.root/str(i);d.mkdir()
            b=SyntheticBackend(d,lambda p,r:{**r,k:v} if p=="sign" else r)
            self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],"sign")
            self.assertEqual(b.calls,["pair","fence","finalize","verify_finalized","transfer_sign","sign"])
    def test_transfer_failure_stops_and_publisher_reader_exact_id(self):
        for i,phase in enumerate(("transfer_sign","transfer_publish","transfer_read")):
            d=self.root/str(i);d.mkdir()
            b=SyntheticBackend(d,fail=phase)
            self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],phase)
            self.assertEqual(b.calls[-1],phase)
            self.assertFalse((d/"supervisor.complete").exists())
        for phase in ("publish","read"):
            d=self.root/phase;d.mkdir()
            b=SyntheticBackend(d,lambda p,r:{**r,"id":"0"*64} if p==phase else r)
            self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],phase)
            self.assertFalse((d/"supervisor.complete").exists())
    def test_fence_failure_never_signs_or_publishes(self):
        for code in sorted(S["FENCE_CODES"]-{"FINALIZE_UNAVAILABLE","FINALIZE_MISMATCH","PREFIX_PAIR_UNAVAILABLE","PREFIX_TIMEOUT"}):
            d=self.root/code;d.mkdir()
            b=SyntheticBackend(d,fail=code)
            out=S["_pipeline"](b,STAGE)
            self.assertEqual((out["code"],out["failed_phase"],out["checkpoint_state"]),(code,"fence_drain","UNKNOWN"))
            self.assertEqual(b.calls,["pair","fence"])
            self.assertFalse((d/"supervisor.fenced").exists())
            self.assertFalse((d/"supervisor.complete").exists())
    def test_fence_binding_and_transfer_drift(self):
        for i,(k,v) in enumerate((("head",{}),("result_sha256","0"*64),("prefix_pins",{}),("status","PENDING"))):
            d=self.root/str(i);d.mkdir()
            b=SyntheticBackend(d,lambda p,r:{**r,k:v} if p=="fence" else r)
            self.assertEqual(S["_pipeline"](b,STAGE)["code"],"FENCE_MISMATCH")
            self.assertEqual(b.calls,["pair","fence"])
        d=self.root/"drift";d.mkdir()
        b=SyntheticBackend(d,fail="drift")
        out=S["_pipeline"](b,STAGE)
        self.assertEqual(out["code"],"FENCE_TRANSFER_DRIFT")
        self.assertEqual(b.calls,["pair","fence","finalize","verify_finalized","transfer_sign"])
        self.assertFalse((d/"supervisor.complete").exists())
    def test_failed_or_timed_out_prefix_pair_no_finalize(self):
        for i,(exc,code) in enumerate(((S["RoleExitFailure"](["hold_prefix"]),"HOLDER_UNAVAILABLE"),
            (S["RoleExitFailure"](["capture_prefix"]),"CAPTURE_INCOMPLETE"),
            (S["RoleExitFailure"](["hold_prefix","capture_prefix"]),"PREFIX_PAIR_UNAVAILABLE"),
            (RuntimeError("role I/O timeout"),"PREFIX_TIMEOUT"))):
            d=self.root/str(i);d.mkdir()
            b=SyntheticBackend(d)
            def fail(end):raise exc
            b.paired=fail
            out=S["_pipeline"](b,STAGE)
            self.assertEqual((out["code"],out["failed_phase"],out["checkpoint_state"]),(code,"capture_hold","UNKNOWN"))
            self.assertEqual(b.calls,[])
            self.assertFalse((d/"supervisor.fenced").exists())
    def test_finalize_or_final_audit_failure_never_signs(self):
        for code,phase in (("FINALIZE_UNAVAILABLE","finalize"),("FINALIZE_MISMATCH","verify_finalized")):
            d=self.root/code;d.mkdir()
            b=SyntheticBackend(d,fail=code)
            out=S["_pipeline"](b,STAGE)
            self.assertEqual((out["code"],out["failed_phase"],out["checkpoint_state"]),(code,phase,"UNKNOWN"))
            self.assertNotIn("transfer_sign",b.calls)
            self.assertFalse((d/"supervisor.finalized").exists())
            self.assertFalse((d/"supervisor.complete").exists())
        d=self.root/"wrong-terminal";d.mkdir()
        b=SyntheticBackend(d,lambda p,r:{**r,"head":PREFIX} if p=="finalize" else r)
        self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],"finalize")
        self.assertNotIn("transfer_sign",b.calls)
        d=self.root/"changed-prefix";d.mkdir()
        def drift(p,r):
            if p=="final_pins":r["sign-hold"]["0004.anchor"]="0"*64
            return r
        b=SyntheticBackend(d,drift)
        self.assertEqual(S["_pipeline"](b,STAGE)["failed_phase"],"verify_finalized")
        self.assertNotIn("transfer_sign",b.calls)
    def test_measured_backend_requires_real_independent_fence(self):
        b=S["MeasuredBackend"](self.root,self.root,RUNTIME,IDS,{},PLAN)
        with self.assertRaisesRegex(S["FenceFailure"],"FENCE_UNAVAILABLE"):
            b.fence_and_compare(time.monotonic()+1,HEAD,RESULT)
    def test_admission_has_no_override(self):
        self.assertEqual(S["admit_protected_pipeline"](True,qualification="PASS",
                         backend=SyntheticBackend(self.root))["runtime_admission"],"DENIED")
        self.assertEqual(list(self.root.iterdir()),[])
    def test_child_collects_bounded_io_and_rejects_bad_frames(self):
        echo="import sys,json; print(json.dumps({'length':len(sys.stdin.buffer.read())}))"
        out=S["collect_children"]([("sign",spec(echo),b"x"*65536)],time.monotonic()+3,[])
        self.assertEqual(out,{"sign":{"length":65536}})
        for code in ("print('x'*20000)","print('{}');print('{}')",
                     "print('{\\\"a\\\":1,\\\"a\\\":2}')","import sys;sys.exit(2)"):
            with self.assertRaises((RuntimeError,ValueError,OSError)):
                S["collect_children"]([("sign",spec(code),b"")],time.monotonic()+3,[])
    def test_real_two_process_anonymous_pipes_and_eof(self):
        # Actual supervisor pipe ownership, no privileged child.
        a,b=os.pipe();c,d=os.pipe();fds=[a,b,c,d]
        hold="import os,sys,json;sys.stdin.read();r,w=map(int,sys.argv[1:]);assert os.read(r,16)==b'hello';os.write(w,b'ACK');assert os.read(r,16)==b'';print('{}')"
        cap="import os,sys;sys.stdin.read();r,w=map(int,sys.argv[1:]);os.write(w,b'hello');assert os.read(r,16)==b'ACK';os.close(w);print('{}')"
        out=S["collect_children"]([("hold",spec(hold,str(c),str(b),fds=(c,b)),b"{}"),
                                    ("capture",spec(cap,str(a),str(d),fds=(a,d)),b"{}")],
                                  time.monotonic()+3,fds)
        self.assertEqual(out,{"hold":{},"capture":{}})
        self.assertEqual(fds,[])
    def test_timeout_kills_and_reaps_owned_child(self):
        pid=self.root/"pid"
        code="import os,sys,time;open(sys.argv[1],'w').write(str(os.getpid()));time.sleep(20)"
        with self.assertRaises((RuntimeError,subprocess.TimeoutExpired)):
            S["collect_children"]([("sign",spec(code,str(pid)),b"")],time.monotonic()+1.0,[])
        self.assertTrue(pid.exists())
        with self.assertRaises(ProcessLookupError):os.kill(int(pid.read_text()),0)
    def test_measured_backend_wires_fixed_adapter_request_and_launch(self):
        b=S["MeasuredBackend"](self.root,self.root,RUNTIME,IDS,{},PLAN)
        with patch.dict(A,{"launch_spec":lambda tree,pin,ids,phase,pipe=None:spec(
             "import sys,json; r=json.load(sys.stdin); print(json.dumps({'phase':r['phase'],'id':r['id']}))")}):
            self.assertEqual(b.single("read",time.monotonic()+3,CHECKPOINT),
                             {"phase":"read","id":CHECKPOINT})

if __name__=="__main__":unittest.main()
