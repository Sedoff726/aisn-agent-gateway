import copy
import contextlib
import io
import json
import pathlib
import runpy
import unittest
from unittest.mock import patch,Mock
BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
O=D["O"];REF="a"*64;PINS=("b"*64,"c"*64)

def cell(case,n):
    run=f"{n:032x}"
    obs={"run":run,"reference_sha256":REF,"runtime_sha256":PINS[0],"native_sha256":PINS[1]}
    receipt={"run_id":run,"manifest_sha256":"d"*64}
    r={**D["FLAGS"],"cleanup":"COMPLETE","host_readback":"UNCHANGED"}
    if case in ("normal","resource","pair"):
        obs["checkpoint_id"]="e"*64;receipt.update(checkpoint_id=obs["checkpoint_id"],format=D["E"]["PIN_FORMAT"],terminal="COMPLETE")
        r.update(status="FIXED_CELL_PROBE_PASS",capsule=receipt)
        if case=="resource":r["resource_candidate"]={"resource_sha256":"f"*64}
        if case=="pair":r["isolation_candidate"]={"isolation_sha256":"f"*64}
    else:
        obs.update(scenario=case,checkpoint_state="UNKNOWN")
        r.update(status="FIXED_CELL_FAULT_CANDIDATE" if case in D["FAULTS"] else "FIXED_CELL_NEGATIVE_CANDIDATE",
                 scenario=case,failure_pin=receipt)
    r["terminal_ref"]={"run_id":run,"pin_sha256":"c"*64}
    r["cell_observation_candidate"]={"observation":obs,"observation_sha256":O["digest"](obs)}
    return r

def pair(n):
    return {**D["FLAGS"],"cleanup":"COMPLETE","host_readback":"UNCHANGED","format":"AISN-M09-PAIR-CANDIDATE-v1",
            "pair_sha256":"f"*64,"aggregate_ref":{"kind":"pair","anchor":f"{n:032x}","sha256":"f"*64},"results":[cell("pair",n),cell("pair",n+1)]}

class Suite(unittest.TestCase):
    def test_fixed_inventory(self):
        self.assertEqual(set(D["SUITE_CASES"]),set(D["SCENARIOS"])|{"pair"})
        self.assertEqual(len(D["SUITE_CASES"]),9)
        self.assertEqual(D["SUITE_CASES"][-1],"pair")
    def test_each_binding(self):
        for i,case in enumerate(D["SUITE_CASES"],1):
            result=pair(i) if case=="pair" else cell(case,i)
            row,pins=D["suite_case"](case,result,REF,None,set())
            self.assertEqual(pins,PINS);self.assertEqual(row["case"],case)
            self.assertEqual(len(row["runs"]),2 if case=="pair" else 1)
    def test_reject_drift_reuse_and_success_for_negative(self):
        good=cell("wrong-genesis",1)
        for key,value in (("cleanup","FAILED"),("host_readback","UNKNOWN"),("runtime_admission","ALLOWED"),("status","FIXED_CELL_PROBE_PASS")):
            bad={**good,key:value}
            with self.subTest(key=key),self.assertRaises(RuntimeError):D["suite_case"]("wrong-genesis",bad,REF,PINS,set())
        with self.assertRaises(RuntimeError):D["suite_case"]("wrong-genesis",good,REF,PINS,{f"{1:032x}"})
        with self.assertRaises(RuntimeError):D["suite_case"]("wrong-genesis",good,REF,("f"*64,PINS[1]),set())
        bad=copy.deepcopy(good);bad["cell_observation_candidate"]["observation"]["reference_sha256"]="f"*64
        with self.assertRaises(RuntimeError):D["suite_case"]("wrong-genesis",bad,REF,PINS,set())
        bad=pair(1);bad["results"][1]=bad["results"][0]
        with self.assertRaises(RuntimeError):D["suite_case"]("pair",bad,REF,PINS,set())
        bad={**good,"excess":"x"*D["SUITE_FRAME_LIMIT"]}
        with self.assertRaises(RuntimeError):D["suite_case"]("wrong-genesis",bad,REF,PINS,set())
    def test_provisional_is_not_suite_success(self):
        r=cell("normal",1)
        r["capsule"]["format"]=D["E"]["PROVISIONAL_FORMAT"]
        with self.assertRaises(RuntimeError):D["suite_case"]("normal",r,REF,PINS,set())
    def fake_schedule(self,fail=None,capacity=0):
        fn=D["outer_suite"];ref={"candidate_sha256":REF};calls=[]
        def one(*,verified_reference,scenario):
            self.assertEqual(verified_reference,ref);calls.append(scenario)
            if scenario==fail:raise RuntimeError("fixture stop")
            return cell(scenario,len(calls))
        def two(*,verified_reference):
            self.assertEqual(verified_reference,ref);calls.append("pair");return pair(len(calls))
        with patch.object(D["os"],"geteuid",return_value=0),patch.dict(fn.__globals__,
                {"HERE":D["Q"]["INSTALL"],"execution_gate":Mock(),"owner_reference":lambda:(ref,None),"outer":one,"outer_pair":two}), \
                patch.dict(D["Q"],{"verify_installed_drivers":Mock()}),patch.dict(D["E"],{"store":lambda:(Mock(iterdir=lambda:iter(range(capacity))),None),"publish_aggregate":lambda *args:{"kind":"suite","anchor":f"{1:032x}","sha256":"e"*64}}), \
                contextlib.redirect_stdout(io.StringIO()) as sink:
            if fail or capacity>6:
                with self.assertRaises(RuntimeError):fn(verified_reference=ref)
                result=None
            else:result=fn(verified_reference=ref)
        return calls,sink.getvalue().splitlines(),result
    def test_schedule_and_binding(self):
        calls,lines,result=self.fake_schedule()
        self.assertEqual(calls,list(D["SUITE_CASES"]));self.assertEqual(len(lines),9)
        self.assertEqual([json.loads(l.split(" ",1)[1])["record"] for l in lines],result["cases"])
        self.assertEqual(result["protected_qualification"],"NOT_RUN")
        pin=result.pop("suite_sha256");self.assertEqual(pin,O["digest"](result))
    def test_stop_no_retry_or_aggregate(self):
        calls,lines,result=self.fake_schedule(fail="wrong-owner")
        self.assertEqual(calls,["normal","wrong-genesis","wrong-owner"]);self.assertEqual(len(lines),2);self.assertIsNone(result)
        calls,lines,result=self.fake_schedule(capacity=7)
        self.assertEqual(calls,[]);self.assertEqual(lines,[]);self.assertIsNone(result)
    def test_source_gate(self):
        with self.assertRaises(RuntimeError):D["outer_suite"]()
        self.assertFalse(D["EXECUTION_ENABLED"])
        self.assertFalse(D["Q"]["BOOTSTRAP_EXECUTION_ENABLED"])
if __name__=="__main__":unittest.main()
