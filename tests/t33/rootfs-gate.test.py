"""Unprivileged checks of fixed probe contract. No mounts or host mutations."""
import ast
import pathlib
import runpy
import unittest

G = runpy.run_path(str(pathlib.Path(__file__).resolve().parents[2] / "scripts/t33/wsl-rootfs-gate.py"))
root = "/tmp/aisn-rootfs-test/cell"
runtime = ["/usr/bin", "/usr/lib"]
records = {
    root: ("tmpfs", {"ro", "nodev", "nosuid", "noexec"}),
    root+"/work": ("tmpfs", {"rw", "nodev", "nosuid", "noexec"}),
    root+"/proc": ("proc", {"ro", "nodev", "nosuid", "noexec"}),
    root+"/usr/bin": ("ext4", {"ro", "nodev", "nosuid"}),
    root+"/usr/lib": ("ext4", {"ro", "nodev", "nosuid"}),
    "/": ("ext4", {"rw"}),
}
class RootfsContract(unittest.TestCase):
    def validate(self,r):
        return G["validate_mounts"](r,root,runtime)
    def test_exact_mounts(self):
        self.assertTrue(self.validate(records))
        for p in records:
            if p=="/": continue
            with self.subTest(p=p):
                self.assertFalse(self.validate({k:v for k,v in records.items() if k!=p}))
        self.assertFalse(self.validate({**records,root+"/host":("ext4",{"ro"})}))
    def test_mount_flags(self):
        for p in records:
            if p=="/": continue
            fs,flags=records[p]
            for f in flags:
                self.assertFalse(self.validate({**records,p:(fs,flags-{f})}))
        self.assertFalse(self.validate({**records,root+"/work":("ext4",records[root+"/work"][1])}))
        self.assertFalse(self.validate({**records,root+"/proc":("ambiguous",set())}))
    def test_mountinfo(self):
        row="24 22 0:20 / /cell rw,nosuid,nodev,noexec - tmpfs tmpfs rw"
        self.assertEqual(G["mount_records"]([row]),{"/cell":("tmpfs",{"rw","nosuid","nodev","noexec"})})
        self.assertEqual(G["mount_records"]([row,row]),{"/cell":("ambiguous",set())})
    def test_namespace_missing_or_shared(self):
        host={n:n+"0" for n in G["NAMESPACES"]}
        child={n:n+"1" for n in G["NAMESPACES"]}
        self.assertTrue(G["ns_distinct"](host,child))
        for n in host:
            self.assertFalse(G["ns_distinct"](host,{**child,n:host[n]}))
            self.assertFalse(G["ns_distinct"](host,{k:v for k,v in child.items() if k!=n}))
    def test_fixed_check_inventory(self):
        for node in ast.walk(ast.parse(G["PROBE"])):
            if isinstance(node,ast.Assign) and any(isinstance(t,ast.Name) and t.id=="checks" for t in node.targets):
                self.assertEqual(set(k.value for k in node.value.keys),G["CHECKS"])
                break
        else:self.fail("missing inventory")
    def test_unprivileged_check(self):
        self.assertGreater(G["ROOT_BYTES"],G["WORK_BYTES"])
        self.assertEqual(G["WORK_BYTES"],8*1024*1024)
        self.assertEqual(G["WORK_INODES"],1024)
if __name__=="__main__":
    unittest.main()
