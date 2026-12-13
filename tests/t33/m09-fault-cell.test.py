import http.client
import json
import pathlib
import runpy
import shutil
import signal
import subprocess
import time
import unittest
from unittest.mock import patch,Mock
import tempfile

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
S=D["S"];A=D["A"]
PIN="a"*64;IDS={"capture":61001,"holder":61002,"signer":61003,"reader":61004}
HEAD={"ordinal":4,"root":PIN,"identity":{k:PIN if k=="start_digest" else k for k in ("backend_id","namespace","scope","task_id","run_id","start_digest")}}
REQUESTS=[{"jsonrpc":"2.0","id":1,"method":"getGenesisHash","params":[]},
          {"jsonrpc":"2.0","id":2,"method":"getAccountInfo","params":["11111111111111111111111111111112",{"encoding":"base64","commitment":"confirmed","dataSlice":{"offset":0,"length":0}}]}]

class FaultCell(unittest.TestCase):
    def endpoint(self,scenario):
        p=subprocess.Popen([shutil.which("node"),str(BASE/"scripts/t33/m09-cell-fixture.mjs"),D["scenario_spec"](scenario)[0]],
                           stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,cwd=BASE)
        self.addCleanup(D["stop_cell_child"],p)
        io=D["BoundedCellIO"](p,S["LIMIT"]);ready=io.read_ready(time.monotonic()+5)
        self.assertEqual(ready["event"],"READY")
        for request in REQUESTS:
            c=http.client.HTTPConnection("127.0.0.1",ready["port"],timeout=3)
            try:
                c.request("POST","/rpc",json.dumps(request,separators=(",",":")),{"Content-Type":"application/json"})
                r=c.getresponse();self.assertEqual(r.status,200);r.read()
            finally:c.close()
        return p,io

    def test_real_endpoint_faults_stop_before_finalize_and_sign(self):
        for scenario,(code,condition) in D["FAULTS"].items():
            with self.subTest(scenario=scenario), tempfile.TemporaryDirectory() as td:
                p,io=self.endpoint(scenario);root=pathlib.Path(td)
                retained=Mock()
                b=D["CellBackend"](root,root/"leaf",p.pid,root,root,PIN,IDS,{},PIN,
                    endpoint_io=io,retain_prefix=retained,scenario=scenario)
                common={**S["FLAGS"],"status":"LAB_ROLE_COMPLETE","plan_sha256":PIN,"head":HEAD}
                pair={"capture_prefix":{**common,"phase":"capture_prefix","uid":IDS["capture"],"groups":[IDS["capture"]],
                        "capture_state":"PREFIX_COMMITTED","result_sha256":PIN},
                      "hold_prefix":{**common,"phase":"hold_prefix","uid":IDS["holder"],"groups":[IDS["holder"]],"count":5}}
                with patch.object(b,"preflight"),patch.object(b,"paired",return_value=pair),patch.object(b,"finalize") as finalize,patch.object(b,"single") as single,\
                    patch.dict(S["_pipeline"].__globals__,{"immutable_marker":Mock()}),\
                    patch.dict(D["R"],{"words":lambda _: {str(p.pid)} if p.returncode is None else set(),"wait_empty":lambda _:p.returncode is not None}):
                    result=S["_pipeline"](b,PIN)
                self.assertTrue(D["expected_fault_pipeline"](result,scenario),result)
                self.assertEqual(result["code"],code);self.assertEqual(p.returncode,-signal.SIGKILL)
                self.assertEqual(b.fault_record["condition"],condition)
                self.assertEqual(b.fault_record["attempted_stdout_bytes"],S["LIMIT"]+1 if condition=="STDOUT_LIMIT" else None)
                retained.assert_called_once();finalize.assert_not_called();single.assert_not_called()
                self.assertFalse(b.fenced);self.assertFalse(b.finalized);self.assertIsNone(b.observed)

    def test_ordinary_completion_and_wrong_budget_cannot_be_fault(self):
        p,io=self.endpoint("fault-endpoint-kill")
        with self.assertRaisesRegex(RuntimeError,"fault deadline budget"):
            D["observe_fence_fault"]("fault-endpoint-kill",io,time.monotonic()+.1)
        with self.assertRaisesRegex(RuntimeError,"unexpectedly completed"):
            D["observe_fence_fault"]("fault-fence-stall",io,time.monotonic()+10)
        self.assertEqual(p.returncode,0)

    def test_wrong_condition_and_reaped_process_denied(self):
        p,io=self.endpoint("fault-fence-overflow")
        with self.assertRaisesRegex(RuntimeError,"unexpected fault condition"):
            D["observe_fence_fault"]("fault-fence-stall",io,time.monotonic()+10)
        D["stop_cell_child"](p)
        with self.assertRaisesRegex(RuntimeError,"fault endpoint unavailable"):
            D["observe_fence_fault"]("fault-endpoint-kill",io,time.monotonic()+10)

    def test_exact_fault_record_no_false_positive(self):
        row={"condition":"STDOUT_LIMIT","exit_signal":9,"stdout_bytes":16384,"stderr_bytes":0,"attempted_stdout_bytes":16385}
        self.assertEqual(D["validate_fault_record"]("fault-fence-overflow",row),row)
        for k,v in (("condition","DEADLINE"),("exit_signal",15),("stdout_bytes",16385),("attempted_stdout_bytes",16384),("stderr_bytes",True)):
            with self.subTest(k=k),self.assertRaises(RuntimeError):
                D["validate_fault_record"]("fault-fence-overflow",{**row,k:v})
        with self.assertRaises(RuntimeError):D["validate_fault_record"]("wrong-owner",row)

    def test_cleanup_kills_only_owned_leaf_and_does_not_remove_populated_leaf(self):
        for remains in (False,True):
            with self.subTest(remains=remains), tempfile.TemporaryDirectory() as td:
                leaf=pathlib.Path(td)/"leaf";leaf.mkdir()
                killer=Mock()
                states=iter([False,not remains])
                with patch.dict(D["cleanup_leaf"].__globals__,{"leaf_path":lambda p:p,"write_leaf":killer}),\
                    patch.dict(D["R"],{"wait_empty":lambda p:next(states),"read":lambda p:"0"}):
                    if remains:
                        with self.assertRaisesRegex(RuntimeError,"leaf not empty"):
                            D["cleanup_leaf"](leaf)
                    else:D["cleanup_leaf"](leaf)
                killer.assert_called_once_with(leaf,"cgroup.kill",1)
                self.assertEqual(leaf.exists(),remains)
        # A zero population flag alone cannot bypass nonzero pids.current.
        with tempfile.TemporaryDirectory() as td:
            leaf=pathlib.Path(td)/"leaf";leaf.mkdir()
            killer=Mock()
            with patch.dict(D["cleanup_leaf"].__globals__,{"leaf_path":lambda p:p,"write_leaf":killer}),\
                patch.dict(D["R"],{"wait_empty":lambda p:True,"read":lambda p:"1"}):
                with self.assertRaisesRegex(RuntimeError,"leaf not empty"):
                    D["cleanup_leaf"](leaf)
            killer.assert_called_once_with(leaf,"cgroup.kill",1);self.assertTrue(leaf.exists())

    def test_fault_cli_locked(self):
        for scenario in D["FAULTS"]:
            for name,args in (("m09-cell-driver.py",["--probe-fault",scenario]),("m09-owner-bootstrap.py",["--probe-fault",scenario])):
                p=subprocess.run(["python3","-I","-S",str(BASE/"scripts/t33"/name),*args],capture_output=True,timeout=5)
                self.assertEqual(p.returncode,2)
        self.assertFalse(D["EXECUTION_ENABLED"]);self.assertFalse(D["Q"]["BOOTSTRAP_EXECUTION_ENABLED"])

if __name__=="__main__":unittest.main()
