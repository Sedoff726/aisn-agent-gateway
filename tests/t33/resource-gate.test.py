"""No cgroup writes: inventory and observed-counter contract only."""
import pathlib
import runpy
import tempfile
import unittest
import signal
G=runpy.run_path(str(pathlib.Path(__file__).resolve().parents[2]/"scripts/t33/resource-gate.py"))
class ResourceContract(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=pathlib.Path(self.temp.name)
        self.parent=self.root/"aisn-lab"
        self.rootfiles={"cgroup.controllers":"cpu memory pids io","cgroup.subtree_control":"cpu memory pids io"}
        self.parentfiles={**self.rootfiles,"cgroup.type":"domain","cgroup.procs":"","cgroup.events":"populated 0\nfrozen 0"}
        for k,v in self.rootfiles.items(): (self.root/k).write_text(v)
    def tearDown(self):
        self.temp.cleanup()
    def prepare(self):
        self.parent.mkdir()
        for k,v in self.parentfiles.items(): (self.parent/k).write_text(v)
    def test_absent_parent(self):
        self.assertEqual(G["inventory"](self.root,self.parent)["reason"],"DEDICATED_PARENT_ABSENT")
    def test_empty_parent_candidate_only(self):
        self.prepare()
        self.assertEqual(G["inventory"](self.root,self.parent)["status"],"CANDIDATE_ONLY")
    def test_disabled_parent_or_root(self):
        self.prepare()
        for p in (self.parent,self.root):
            f=p/"cgroup.subtree_control"
            f.write_text("cpu memory pids")
            self.assertEqual(G["inventory"](self.root,self.parent)["reason"],"CONTROLLER_DELEGATION_MISSING")
            f.write_text("cpu memory pids io")
    def test_populated_parent(self):
        self.prepare()
        for file,value in (("cgroup.procs","123"),("cgroup.events","populated 1"),("cgroup.type","threaded")):
            f=self.parent/file;f.write_text(value)
            self.assertEqual(G["inventory"](self.root,self.parent)["reason"],"PARENT_NOT_EMPTY_DOMAIN")
            f.write_text(self.parentfiles[file])
        (self.parent/"other").mkdir()
        self.assertEqual(G["inventory"](self.root,self.parent)["reason"],"PARENT_NOT_EMPTY_DOMAIN")
    def test_symlink_parent(self):
        self.parent.symlink_to(self.root,target_is_directory=True)
        self.assertEqual(G["inventory"](self.root,self.parent)["reason"],"UNSAFE_PARENT_PATH")
    def test_mount_contract(self):
        row="24 22 0:20 / /sys/fs/cgroup rw - cgroup2 cgroup rw"
        self.assertTrue(G["mount_ok"]([row]))
        self.assertFalse(G["mount_ok"]([row.replace("cgroup2","tmpfs")]))
        self.assertFalse(G["mount_ok"]([row.replace(" / /sys"," /other /sys")]))
        self.assertFalse(G["mount_ok"]([row,row.replace("/sys/fs/cgroup","/sys/fs/cgroup/aisn-lab")]))
    def test_counter_contract(self):
        f=G["success"]
        self.assertTrue(f("cpu",0,"CPU_DONE",{"nr_throttled":0},{"nr_throttled":1},False))
        self.assertFalse(f("cpu",0,"CPU_DONE",{"nr_throttled":1},{"nr_throttled":1},False))
        self.assertTrue(f("pids",0,"PID_DENIED",{"max":0},{"max":1},False))
        self.assertFalse(f("pids",0,"PID_DENIED",{"max":0},{"max":0},False))
        before={"max":0,"oom":0,"oom_kill":0};after={k:1 for k in before}
        self.assertTrue(f("memory",-signal.SIGKILL,"",before,after,False))
        self.assertFalse(f("memory",-signal.SIGKILL,"",before,{**after,"oom":0},False))
        self.assertFalse(f("memory",-signal.SIGKILL,"",before,after,True))
        self.assertTrue(f("deadline",-signal.SIGKILL,"",{},{},True))
        self.assertFalse(f("deadline",-signal.SIGKILL,"",{},{},False))
    def test_fixed_limits(self):
        self.assertEqual(G["LIMITS"]["pids.max"],"1")
        self.assertEqual(G["LIMITS"]["memory.max"],str(64*1024*1024))
        for code in G["WORKERS"].values(): compile(code,"<fixed>","exec")
        self.assertEqual(set(G["WORKERS"]),{"cpu","memory","pids","deadline"})
if __name__=="__main__": unittest.main()
