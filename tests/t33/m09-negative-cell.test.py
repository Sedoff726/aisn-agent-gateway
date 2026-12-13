import copy
import json
import pathlib
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch,Mock
BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
S=D["S"];A=D["A"];O=D["O"]
PIN="a"*64
IDS={"capture":61001,"holder":61002,"signer":61003,"reader":61004}
DENIED={**S["FLAGS"],"status":"DENIED","checkpoint_state":"UNKNOWN","failed_phase":"capture_hold",
        "code":"CAPTURE_INCOMPLETE","runtime_admission":"DENIED","partial_state":"NO_RETRY_CUSTODY_UNVERIFIED"}
def audit(scenario,observed):
    _,n,code,outcome=D["scenario_spec"](scenario)
    return {"event":"NEGATIVE_AUDIT","scenario":scenario,"head":{"ordinal":2*n,"root":PIN,
        "identity":{k:PIN if k=="start_digest" else k for k in ("backend_id","namespace","scope","task_id","run_id","start_digest")}},
        "endpoint_sha256":A["sha"](json.dumps(observed,ensure_ascii=False,separators=(",",":")).encode()),
        "assessment_sha256":PIN,"endpoint_capture":"EXACT_BYTE_MATCH","semantic_code":code,"semantic_outcome":outcome,"checkpoint":"ABSENT"}
class NegativeCell(unittest.TestCase):
    def test_exact_finite_modes_and_locks(self):
        for s in ("wrong-genesis","wrong-owner","duplicate-json"):
            self.assertEqual(D["scenario_spec"](s)[0],"--endpoint-"+s)
        for s in (None,"custom","--endpoint","__proto__",[]):
            with self.assertRaises(RuntimeError):D["scenario_spec"](s)
        self.assertFalse(D["EXECUTION_ENABLED"]);self.assertFalse(D["Q"]["BOOTSTRAP_EXECUTION_ENABLED"])
        p=subprocess.run([sys.executable,"-I","-S",str(BASE/"scripts/t33/m09-cell-driver.py"),"--probe-negative","wrong-owner"],capture_output=True)
        self.assertEqual(p.returncode,2)
    def test_audit_and_pipeline_rejections(self):
        observed={"event":"DONE"};proof=audit("wrong-owner",observed)
        self.assertEqual(D["validate_negative_audit"](proof,"wrong-owner",PIN,observed),proof)
        for key,value in (("scenario","wrong-genesis"),("checkpoint","CURRENT"),("semantic_code","NETWORK_MISMATCH"),("semantic_outcome","UNKNOWN"),("endpoint_sha256","b"*64)):
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["validate_negative_audit"]({**proof,key:value},"wrong-owner",PIN,observed)
        self.assertTrue(D["expected_negative_pipeline"](DENIED,"wrong-owner"))
        self.assertFalse(D["expected_negative_pipeline"](DENIED,"wrong-genesis"))
        self.assertTrue(D["expected_negative_pipeline"]({**DENIED,"code":"PREFIX_PAIR_UNAVAILABLE"},"wrong-genesis"))
        for key,value in (("failed_phase","sign"),("code","PREFIX_TIMEOUT"),("status","LAB_PIPELINE_COMPLETE"),("checkpoint_state","CURRENT"),("runtime_admission","ALLOWED"),("checkpoint_id",PIN)):
            self.assertFalse(D["expected_negative_pipeline"]({**DENIED,key:value},"wrong-owner"))
    def test_no_negative_positive_fence_or_sign(self):
        with tempfile.TemporaryDirectory() as td:
            p=pathlib.Path(td);(p/"roles").mkdir();(p/"tree").mkdir()
            b=D["CellBackend"](p,p/"leaf",1,p/"roles",p/"tree",PIN,IDS,{},PIN,scenario="wrong-owner")
            b.finalized=True
            with self.assertRaises(RuntimeError):b.single("sign",time.monotonic()+1)
            with self.assertRaises(S["FenceFailure"]):b.fence_and_compare(time.monotonic()+1,{},PIN)
            with self.assertRaises(RuntimeError):b.finalize(time.monotonic()+1,{})
            with patch.object(b,"quiescent"),patch.object(S["MeasuredBackend"],"paired",side_effect=S["RoleExitFailure"]({"capture_prefix"})):
                with self.assertRaises(S["RoleExitFailure"]):b.paired(time.monotonic()+1)
            self.assertTrue(b.negative_role_exit)
    def test_collection_exact_history_and_no_artifacts(self):
        for scenario in ("wrong-genesis","wrong-owner","duplicate-json"):
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as td:
                p=pathlib.Path(td);(p/"work").mkdir();roles=p/"roles";roles.mkdir()
                for n in ("sign-out","hold-artifact","read-artifact"):(roles/n).mkdir()
                b=Mock();b.negative_role_exit=True;obs={"event":"DONE"}
                b.endpoint_io.finish.return_value=(json.dumps(obs).encode()+b"\n",b"")
                retain=Mock();copies=[]
                proof=audit(scenario,obs)
                def copy_group(src,dst,uid,owner,inv):copies.append((src.name,set(inv)));return {}
                def call(cell,leaf,mode,data,*args):self.assertEqual(mode,"--negative-audit");self.assertEqual(data["observed"],obs);return proof
                glob=D["collect_negative"].__globals__
                with patch.dict(D["R"],{"wait_empty":lambda p:True}),patch.dict(A,{"private_dir":lambda p,u:p,"copy_closed_group":copy_group}),patch.dict(glob,{"fixture_call":call}):
                    result=D["collect_negative"](p,p/"leaf",roles,IDS,{"handoff":{},"stage_sha256":PIN},b,{**DENIED,"code":D["negative_exit"](scenario)[1]},retain,scenario,PIN,{},PIN)
                self.assertEqual(result,(proof,D["base64"].b64encode(b.endpoint_io.finish.return_value[0]).decode("ascii")));retain.assert_called_once()
                self.assertEqual(copies[1][1],{"manifest.json",*{f"{n:04d}.anchor" for n in range(1+D["scenario_spec"](scenario)[1]*2)}})
    def test_generic_failure_cannot_be_a_negative_match(self):
        b=Mock();b.negative_role_exit=False
        with self.assertRaises(RuntimeError):D["collect_negative"](None,None,None,IDS,{},b,DENIED,Mock(),"wrong-owner",PIN,{},PIN)
        b.endpoint_io.finish.assert_not_called()
if __name__=="__main__":unittest.main()
