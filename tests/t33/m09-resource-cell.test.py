import copy
import os
import pathlib
import runpy
import subprocess
import sys
import unittest
from unittest.mock import patch,Mock
import tempfile

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"));O=D["O"]
NORMAL=D["LIMITS"];LOW=D["RESOURCE_PROFILE"];IDENT={"device":1,"inode":2}
class ResourceCell(unittest.TestCase):
    def row(self,kind):
        fields=D["RESOURCE_METRICS"][kind][1]
        exit,stdout={"cpu":("EXIT_0","CPU_DONE"),"memory":("SIGKILL_9",""),"pids":("EXIT_0","PID_DENIED")}[kind]
        return {"kind":kind,"leaf":IDENT,"limits":LOW,"before":{k:0 for k in fields},"after":{k:1 for k in fields},
                "exit":exit,"stdout":stdout,"watchdog_timeout":False,"pids_current":0}
    def test_exact_counter_exit_and_limits(self):
        for kind in D["RESOURCE_KINDS"]:
            row=self.row(kind);self.assertEqual(O["validate_resource_row"](row,kind,IDENT),row)
            for k,v in (("after",row["before"]),("exit","BAD"),("watchdog_timeout",True),("pids_current",1),("limits",NORMAL),("leaf",{"device":1,"inode":3})):
                with self.subTest(kind=kind,k=k),self.assertRaises(RuntimeError):O["validate_resource_row"]({**row,k:v},kind,IDENT)
    def test_guard_fixed_no_arbitrary_worker(self):
        self.assertEqual(LOW,D["R"]["LIMITS"]);self.assertEqual(LOW,O["RESOURCE_PROFILE"])
        for kind in D["RESOURCE_KINDS"]:
            args=D["resource_worker_args"](kind,61001)
            self.assertEqual(args[-6:],["/usr/bin/python3","-I","-S","-B","-c",D["R"]["WORKERS"][kind]])
            self.assertIn("--no-new-privs",args);self.assertIn("--bounding-set=-all",args)
            self.assertIn("add('socket', ArgCmp(0, 4, 2, 0))",args[args.index("-c")+1])
        with self.assertRaises(RuntimeError):D["resource_worker_args"]("custom",61001)
    def simulated(self,fail=False,residue=False):
        leaf=pathlib.Path("/fixed-leaf");cell=pathlib.Path("/fixed-cell");limits=dict(NORMAL);writes=[];checks=Mock();seen={}
        def metric(p,kind):
            n=seen.get(kind,0);seen[kind]=n+1;return {k:n for k in D["RESOURCE_METRICS"][kind][1]}
        def transition(p,v):
            self.assertEqual(p,leaf);limits.clear();limits.update(v);writes.append(dict(v))
        def popen(args,**kw):
            kind=next(k for k in D["RESOURCE_KINDS"] if args[-1]==D["R"]["WORKERS"][k])
            p=Mock();p.kind=kind;p.returncode=-9 if kind=="memory" else 0;return p
        def finish(p,limit):
            def collect(end,*,expected_rc):
                self.assertEqual(expected_rc,p.returncode)
                if residue:
                    nonempty[0]=True
                if fail and p.kind=="memory":raise RuntimeError("test injected collection failure")
                return {"cpu":b"CPU_DONE\n","memory":b"","pids":b"PID_DENIED\n"}[p.kind],b""
            return Mock(finish=collect)
        nonempty=[False];killer=Mock()
        overrides={"execution_gate":Mock(),"resource_empty":lambda p:not nonempty[0],"resource_limits":lambda p:dict(limits),
            "resource_metric":metric,"set_resource_limits":transition,"leaf_ready":lambda p:p,
            "BoundedCellIO":finish,"stop_cell_child":Mock(),"write_leaf":killer}
        with patch.dict(D["run_resource_workers"].__globals__,overrides),patch.dict(O,{"inode":lambda p:IDENT}),patch.object(subprocess,"Popen",side_effect=popen):
            if fail or residue:
                with self.assertRaises(RuntimeError):D["run_resource_workers"](cell,leaf,61001,checks)
            else:
                rows=D["run_resource_workers"](cell,leaf,61001,checks)
                self.assertEqual([r["kind"] for r in rows],list(D["RESOURCE_KINDS"]))
                self.assertEqual(checks.call_count,6)
        if residue:
            self.assertEqual(limits,LOW);killer.assert_called_once_with(leaf,"cgroup.kill",1)
        else:self.assertEqual(limits,NORMAL);self.assertEqual(writes[-1],NORMAL)
    def test_resource_sequence_and_restore(self):self.simulated()
    def test_restore_after_wrong_exit(self):self.simulated(fail=True)
    def test_no_raise_limits_with_residue(self):self.simulated(residue=True)
    def test_tmpfs_scope_fixed_worker_and_exhaustion(self):
        for kind,count,free_bytes,free_inodes in (("byte",1048576,0,100),("inode",100,1048576,0)):
            args=D["io_worker_args"](kind,61001)
            self.assertEqual(args[-6:],["/usr/bin/python3","-I","-S","-B","-c",D["IO_WORKERS"][kind]])
            self.assertIn("--no-new-privs",args)
            row={"kind":kind,"count":count,"errno":"ENOSPC","before":{"bytes":1048576,"inodes":128,"free_bytes":1048576,"free_inodes":101 if kind=="byte" else 100},"capacity":{"bytes":1048576,"inodes":128,"free_bytes":free_bytes,"free_inodes":free_inodes}}
            self.assertEqual(O["validate_io_row"](row,kind),row)
            for value in (0,-1,99999999,True):
                with self.assertRaises(RuntimeError):O["validate_io_row"]({**row,"count":value},kind)
            with self.assertRaises(RuntimeError):O["validate_io_row"]({**row,"errno":"EACCES"},kind)
            cap=copy.deepcopy(row);cap["capacity"]["free_bytes" if kind=="byte" else "free_inodes"]=1
            with self.assertRaises(RuntimeError):O["validate_io_row"](cap,kind)
        with self.assertRaises(RuntimeError):D["io_worker_args"]("custom",61001)
    def test_tmpfs_probe_remount_restore_on_success_and_failure(self):
        for fail in (False,True):
            with self.subTest(fail=fail),tempfile.TemporaryDirectory() as td:
                cell=pathlib.Path(td);work=cell/"work";work.mkdir();scratch=work/"io-scope"
                leaf=pathlib.Path("/fixed-leaf");mount={"id":1,"parent":2,"device":"0:3","type":"tmpfs","flags":["rw"]}
                normal={"bytes":D["WORK_BYTES"],"inodes":4096}
                low={"bytes":1048576,"inodes":128}
                profile=dict(normal);remounts=[]
                sample={"leaf":IDENT,"work_capacity":normal,"mounts":{"/work":mount}}
                def remount(tool,*args):
                    self.assertEqual(tool,"mount");self.assertEqual(args[-1],str(work))
                    opts=args[1];profile.clear();profile.update(low if "size=1048576," in opts else normal)
                    remounts.append(dict(profile))
                def capacity(path):
                    files=list(scratch.iterdir()) if scratch.exists() else []
                    used=sum(p.stat().st_size for p in files)
                    return {**profile,"free_bytes":4096-used,"free_inodes":100-len(files)}
                def popen(args,**kw):
                    proc=Mock();proc.returncode=0
                    proc.kind=next(k for k in D["IO_WORKERS"] if D["IO_WORKERS"][k]==args[-1]);return proc
                def collect(proc,limit):
                    def finish(end,*,expected_rc):
                        if fail:raise RuntimeError("injected I/O worker failure")
                        if proc.kind=="byte":
                            (scratch/"data").write_bytes(b"x"*4096);return b"4096\n",b""
                        for n in range(100):(scratch/f"i-{n:03}").touch()
                        return b"100\n",b""
                    return Mock(finish=finish)
                overrides={"execution_gate":Mock(),"namespace_guard":Mock(),"leaf_ready":Mock(),
                    "resource_empty":lambda p:True,"resource_limits":lambda p:NORMAL,
                    "sample_same_cell":lambda *a:sample,"native_host_cmd":remount,"io_capacity":capacity,
                    "BoundedCellIO":collect,"stop_cell_child":Mock()}
                with patch.dict(D["run_io_scope"].__globals__,overrides),patch.dict(O,{"inode":lambda p:IDENT,
                     "bounded":lambda *a:b"", "mounts":lambda *a:sample["mounts"],"compare_samples":Mock()}),                     patch.object(subprocess,"Popen",side_effect=popen),patch.object(os,"chown",Mock()):
                    if fail:
                        with self.assertRaises(RuntimeError):D["run_io_scope"](cell,leaf,os.getuid(),Mock(),{})
                    else:
                        result=D["run_io_scope"](cell,leaf,os.getuid(),Mock(),{})
                        self.assertEqual([r["kind"] for r in result["probes"]],["byte","inode"])
                        self.assertEqual(result["block_device_enforcement"],"NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET")
                self.assertEqual(remounts,[low,normal]);self.assertFalse(scratch.exists())
    def test_tmpfs_scope_execution_lock(self):
        with self.assertRaises(RuntimeError):D["run_io_scope"](None,None,61001,Mock(),None)
    def test_locked_cli(self):
        for f in ("m09-cell-driver.py","m09-owner-bootstrap.py"):
            p=subprocess.run([sys.executable,"-I","-S",str(BASE/"scripts/t33"/f),"--probe-resource"],capture_output=True,timeout=5)
            self.assertEqual(p.returncode,2)
        self.assertFalse(D["EXECUTION_ENABLED"]);self.assertFalse(D["Q"]["BOOTSTRAP_EXECUTION_ENABLED"])
if __name__=="__main__":unittest.main()
