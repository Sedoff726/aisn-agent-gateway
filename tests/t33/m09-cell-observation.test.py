import copy
import pathlib
import runpy
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
O=D["O"];F=D["F"]
HOST={n:n+":[10]" for n in F["NAMESPACES"]}
NS={n:n+":[11]" for n in F["NAMESPACES"]}
BINDS={"run":"a"*32,"reference_pin":"b"*64,"runtime_pin":"c"*64,"native_pin":"d"*64,
       "checkpoint":"e"*64,"result_pin":"f"*64,"start_pin":"1"*64,"plan_pin":"2"*64,"fence_pin":"3"*64}

class SameCell(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root=pathlib.Path(self.temp.name)
        self.cell=root/"cell";self.cell.mkdir();(self.cell/"work").mkdir()
        self.leaf=root/"leaf";self.leaf.mkdir()
        for k,v in D["LIMITS"].items():self.put(k,v)
        for k,v in {"cgroup.type":"domain","cgroup.procs":"","pids.current":"0","cgroup.events":"populated 0\nfrozen 0",
                    "memory.current":"0","io.stat":""}.items():self.put(k,v)
        self.set_counters(0)
        self.lines=[f"20 1 0:20 / {self.cell} ro,nosuid,nodev,noexec - tmpfs tmpfs ro",
                    f"21 20 0:21 / {self.cell}/work rw,nosuid,nodev,noexec - tmpfs tmpfs rw",
                    f"22 20 0:22 / {self.cell}/proc ro,nosuid,nodev,noexec - proc proc ro",
                    f"23 20 8:1 /native/usr {self.cell}/usr ro,nosuid,nodev - ext4 /dev/fixture rw",
                    f"24 20 8:1 /stage/runtime {self.cell}/runtime ro,nosuid,nodev - ext4 /dev/fixture rw"]
        self.net={"links":[(1,"lo")],"v4":[],"v6":[]}
        self.capacity=SimpleNamespace(f_frsize=4096,f_blocks=D["WORK_BYTES"]//4096,f_files=4096)
    def put(self,k,v):
        (self.leaf/k).write_text(v+"\n" if v else "",encoding="ascii")
    def set_counters(self,n):
        for name,keys in O["COUNTERS"].items():self.put(name,"\n".join(f"{k} {n}" for k in keys))
    def sample(self):
        with patch.object(O["os"],"statvfs",return_value=self.capacity):
            return O["capture"](self.cell,self.leaf,HOST,D["LIMITS"],D["WORK_BYTES"],
                ns_ids=lambda:NS,ns_distinct=F["ns_distinct"],read_mounts=lambda:self.lines,
                validate_mounts=D["validate_cell_mounts"],mount_records=F["mount_records"],routes=lambda:self.net)
    def test_exact_same_cell_pair(self):
        before=self.sample();self.set_counters(9);self.put("io.stat","8:0 rbytes=4096 wbytes=0")
        after=self.sample();r=O["compose"](before,after,**BINDS)
        row=r["observation"]
        self.assertEqual(row["counter_delta"]["cpu.stat"]["usage_usec"],9)
        self.assertEqual(row["counter_delta"]["pids.events"]["max"],9)
        self.assertNotEqual(before["io_stat"],after["io_stat"])
        self.assertEqual(row["resource_stress"],"NOT_RUN")
        self.assertEqual(row["io_enforcement"],"NOT_RUN")
        self.assertEqual(row["protected_qualification"],"NOT_RUN")
        self.assertEqual(row["authority"],"UNVERIFIED")
        self.assertEqual(O["verify"](r,**BINDS,leaf=self.leaf),r["observation_sha256"])
    def test_wrong_leaf_and_binding_rejected(self):
        a=self.sample();r=O["compose"](a,a,**BINDS)
        other=self.leaf.parent/"different";other.mkdir()
        with self.assertRaises(RuntimeError):O["verify"](r,**BINDS,leaf=other)
        for k in BINDS:
            wrong=BINDS|{k:"0"*len(BINDS[k])}
            with self.subTest(key=k),self.assertRaises(RuntimeError):O["verify"](r,**wrong,leaf=self.leaf)
        r["observation"]["io_enforcement"]="PASS"
        r["observation_sha256"]=O["digest"](r["observation"])
        with self.assertRaises(RuntimeError):O["verify"](r,**BINDS,leaf=self.leaf)
    def test_identity_change_and_counter_regression(self):
        self.set_counters(3);a=self.sample()
        for key in O["STABLE"]:
            b=copy.deepcopy(a);b[key]="different"
            with self.subTest(key=key),self.assertRaises(RuntimeError):O["compose"](a,b,**BINDS)
        self.set_counters(2);b=self.sample()
        with self.assertRaisesRegex(RuntimeError,"counter regression"):O["compose"](a,b,**BINDS)
    def test_mount_id_drift_even_if_flags_stable(self):
        a=self.sample();self.lines[0]=self.lines[0].replace("20 1 ","99 1 ",1)
        b=self.sample()
        with self.assertRaisesRegex(RuntimeError,"identity or policy drift"):O["compose"](a,b,**BINDS)
    def test_mount_policy_and_capacity(self):
        original=self.lines[:]
        self.lines[1]=self.lines[1].replace("noexec","exec")
        with self.assertRaisesRegex(RuntimeError,"mount policy"):self.sample()
        self.lines=original;self.capacity.f_blocks+=1
        with self.assertRaisesRegex(RuntimeError,"capacity"):self.sample()
    def test_limits_population_and_namespace(self):
        for k,v in (("memory.max","max"),("cgroup.procs","123"),("pids.current","1"),("cgroup.events","populated 1"),("cgroup.type","threaded")):
            before=(self.leaf/k).read_bytes();self.put(k,v)
            with self.subTest(k=k),self.assertRaises(RuntimeError):self.sample()
            (self.leaf/k).write_bytes(before)
        with patch.dict(NS,HOST):
            with self.assertRaisesRegex(RuntimeError,"namespace identity"):self.sample()
        self.net["links"].append((2,"eth0"))
        with self.assertRaisesRegex(RuntimeError,"network drift"):self.sample()
    def test_counter_and_bounded_reads(self):
        for bad in ("max -1","max 1\nmax 2","max 18446744073709551616","other 0"):
            self.put("pids.events",bad)
            with self.assertRaises(RuntimeError):self.sample()
        self.put("pids.events","max 0")
        self.put("io.stat","x"*65537)
        with self.assertRaisesRegex(RuntimeError,"size"):self.sample()
        (self.leaf/"io.stat").unlink();(self.leaf/"io.stat").symlink_to(self.leaf/"memory.current")
        with self.assertRaises(OSError):self.sample()
    def test_empty_io_stat_not_enforcement(self):
        a=self.sample();r=O["compose"](a,a,**BINDS)
        self.assertEqual(a["io_stat"]["bytes"],0)
        self.assertEqual(r["observation"]["io_enforcement"],"NOT_RUN")
    def test_negative_sample_binding(self):
        a=self.sample();b=self.sample()
        bindings={k:BINDS[k] for k in ("run","reference_pin","runtime_pin","native_pin","start_pin","plan_pin")}
        bindings.update(scenario="wrong-owner",audit={"scenario":"wrong-owner","checkpoint":"ABSENT","assessment_sha256":"a"*64})
        r=O["compose_negative"](a,b,**bindings)
        self.assertEqual(r["observation"]["checkpoint_state"],"UNKNOWN")
        self.assertNotIn("checkpoint_id",r["observation"])
        self.assertEqual(O["verify_negative"](r,leaf=self.leaf,**bindings),r["observation_sha256"])
        bad={**bindings,"audit":{**bindings["audit"],"assessment_sha256":"b"*64}}
        with self.assertRaises(RuntimeError):O["verify_negative"](r,leaf=self.leaf,**bad)
        with self.assertRaises(RuntimeError):O["compose_negative"](a,{**b,"leaf":{}},**bindings)
    def test_signed_driver_list_and_locks(self):
        self.assertIn("m09-cell-observation.py",D["DRIVER_FILES"])
        self.assertFalse(D["EXECUTION_ENABLED"])
        self.assertFalse(D["Q"]["BOOTSTRAP_EXECUTION_ENABLED"])
        # The driver is still source-locked; the sample helper has no launch CLI.
        compile((BASE/"scripts/t33/m09-cell-observation.py").read_text(),"observation","exec")
if __name__=="__main__":unittest.main()
