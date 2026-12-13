import copy
import json
import os
import pathlib
import runpy
import tempfile
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))
A=D["A"];C=D["C"];NAMES=D["DRIVER_FILES"]


class RuntimeClosure(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.root=pathlib.Path(self.temp.name).resolve()
        self.addCleanup(self.temp.cleanup)
        self.addCleanup(self.writable)
        self.src=self.root/"source";self.src.mkdir()
        self.drivers=self.src/"scripts/t33";self.drivers.mkdir(parents=True)
        for f in NAMES:(self.drivers/f).write_text("# fixture "+f)
        for f in A["FILES"]:
            p=self.src/f;p.parent.mkdir(parents=True,exist_ok=True);p.write_text("fixture "+f)
        for t in A["TREES"]:
            p=self.src/t/"index.js";p.parent.mkdir(parents=True);p.write_text("fixture "+t)
        self.node=self.root/"node";self.node.write_bytes(b"fixture executable, never executed");self.node.chmod(0o755)
        self.enterContext(patch.dict(A["projected_runtime"].__globals__,{"BASE":self.src}))
        self.draft=self.capture()
        self.ref={**self.draft,"format":C["APPROVED"]}
        self.expected=A["validate_runtime_records"](self.ref["candidate"]["runtime"])

    def writable(self):
        for parent,dirs,_ in os.walk(self.root):
            pathlib.Path(parent).chmod(0o700)
            for d in dirs:
                p=pathlib.Path(parent)/d
                if not p.is_symlink():p.chmod(0o700)

    def capture(self):
        return C["capture"](A,self.drivers,NAMES,self.node)

    def verify(self,ref=None):
        return C["verify_source"](A,self.drivers,NAMES,self.ref if ref is None else ref)

    def stage_fixture(self):
        tree=self.root/"staged"
        for rel,row in self.ref["candidate"]["runtime"].items():
            dst=tree/rel;dst.parent.mkdir(parents=True,exist_ok=True)
            data=(json.dumps(A["IMPORTS"],separators=(",",":")).encode() if rel=="src/package.json"
                  else self.node.read_bytes() if rel=="node" else (self.src/rel.removeprefix("src/")).read_bytes())
            dst.write_bytes(data);dst.chmod(row["mode"])
        for parent,_,_ in os.walk(tree,topdown=False):pathlib.Path(parent).chmod(0o555)
        return tree

    def test_deterministic_candidate_and_distinct_owner_reference(self):
        self.assertEqual(self.capture(),self.draft)
        self.assertEqual(self.verify(),self.expected)
        with self.assertRaisesRegex(RuntimeError,"independent owner reference"):self.verify(self.draft)
        for ref in ({},None,{**self.ref,"candidate_sha256":"a"*64},
                    {**self.ref,"extra":True}):
            with self.assertRaises(RuntimeError):self.verify(ref if ref is not None else {})
        self.assertEqual(self.draft["candidate"]["native_closure"],"NOT_PINNED")

    def test_changed_node_driver_source_build_dependency(self):
        targets=[self.node,self.drivers/NAMES[0],self.src/A["FILES"][0],
                 self.src/A["TREES"][0]/"index.js",self.src/A["TREES"][-1]/"index.js"]
        for p in targets:
            with self.subTest(path=p):
                old=p.read_bytes()
                p.write_bytes(old+b"tampered")
                with self.assertRaisesRegex(RuntimeError,"approved source closure mismatch"):self.verify()
                # A new self-measurement is only a draft, never the existing reference.
                draft=self.capture()
                self.assertNotEqual(draft["candidate_sha256"],self.ref["candidate_sha256"])
                with self.assertRaises(RuntimeError):self.verify(draft)
                p.write_bytes(old)
        self.assertEqual(self.verify(),self.expected)

    def test_missing_extra_and_unsafe_source(self):
        p=self.src/A["TREES"][0]/"extra.js"
        p.write_text("extra")
        with self.assertRaisesRegex(RuntimeError,"approved source closure mismatch"):self.verify()
        p.unlink()
        p=self.src/A["TREES"][0]/"index.js"
        p.unlink()
        with self.assertRaises(RuntimeError):self.verify()
        p.symlink_to(self.node)
        with self.assertRaises(RuntimeError):self.verify()
        p.unlink();p.write_text("fixture "+A["TREES"][0])
        self.assertEqual(self.verify(),self.expected)
        self.node.chmod(0o644)
        with self.assertRaisesRegex(RuntimeError,"explicit executable"):self.verify()
        self.node.chmod(0o755)
        alias=self.root/"alias";alias.symlink_to(self.node)
        with self.assertRaises(RuntimeError):C["capture"](A,self.drivers,NAMES,alias)

    def test_malformed_and_rehashed_reference(self):
        cases=[]
        for field,value in (("native_closure","PINNED"),("profile","arbitrary"),("node_path","node")):
            row=copy.deepcopy(self.ref);row["candidate"][field]=value;cases.append(row)
        row=copy.deepcopy(self.ref);row["candidate"]["runtime"]["node"]["mode"]=0o444;cases.append(row)
        row=copy.deepcopy(self.ref);row["candidate"]["runtime"].pop("node");cases.append(row)
        row=copy.deepcopy(self.ref);row["candidate"]["runtime"]["node"]["sha256"]="b"*64;cases.append(row)
        row=copy.deepcopy(self.ref);row["candidate"]["drivers"].pop(NAMES[0]);cases.append(row)
        for row in cases:
            row["candidate_sha256"]=A["sha"](A["canonical"](row["candidate"]))
            with self.assertRaises(RuntimeError):self.verify(row)

    def test_actual_staged_inventory_and_mutation(self):
        tree=self.stage_fixture()
        def measure():return A["validate_runtime_records"](A["runtime_records"](tree,owner=os.getuid()))
        self.assertEqual(measure(),self.expected)
        f=tree/"node";f.chmod(0o755)
        with self.assertRaisesRegex(RuntimeError,"owner or mode"):measure()
        f.chmod(0o555)
        f.chmod(0o755);f.write_bytes(b"replacement");f.chmod(0o555)
        self.assertNotEqual(measure(),self.expected)
        f.chmod(0o755);f.write_bytes(self.node.read_bytes());f.chmod(0o555)
        self.assertEqual(measure(),self.expected)
        tree.chmod(0o755);extra=tree/"extra";extra.mkdir(mode=0o555);tree.chmod(0o555)
        with self.assertRaisesRegex(RuntimeError,"unexpected runtime directory"):measure()
        tree.chmod(0o755);extra.rmdir();f.unlink();f.symlink_to(self.node);tree.chmod(0o555)
        with self.assertRaises(RuntimeError):measure()

    def test_real_copy_uses_approved_bytes_and_detects_copy_race(self):
        tree=self.root/"real-stage"
        A["_stage_runtime"](tree,self.node,self.expected,owner=os.getuid())
        self.assertEqual(A["validate_runtime_records"](A["runtime_records"](tree,owner=os.getuid())),self.expected)
        original=A["file_record"]
        def mutate(p,limit,mode,**kw):
            if kw.get("output") is not None and pathlib.Path(p)==self.node:
                self.node.write_bytes(b"replacement between measurement and copy")
            return original(p,limit,mode,**kw)
        with patch.dict(A["_stage_runtime"].__globals__,{"file_record":mutate}):
            with self.assertRaisesRegex(RuntimeError,"runtime changed during copy"):
                A["_stage_runtime"](self.root/"race-stage",self.node,self.expected,owner=os.getuid())

    def test_verify_staged_checks_independent_driver_and_runtime_pins(self):
        tree=self.stage_fixture()
        fn=C["verify_staged"]
        with patch.dict(fn.__globals__,{"driver_records":lambda *a,**k:self.ref["candidate"]["drivers"]}):
            with patch.dict(A,{"runtime_inventory":lambda p:A["validate_runtime_records"](
                    A["runtime_records"](p,owner=os.getuid()))}):
                self.assertEqual(fn(A,self.drivers,NAMES,tree,self.ref),self.expected)
                p=tree/"node";p.chmod(0o755);p.write_bytes(b"other");p.chmod(0o555)
                with self.assertRaisesRegex(RuntimeError,"approved staged runtime mismatch"):
                    fn(A,self.drivers,NAMES,tree,self.ref)
        with patch.dict(fn.__globals__,{"driver_records":lambda *a,**k:{}}):
            with self.assertRaisesRegex(RuntimeError,"approved staged driver mismatch"):
                fn(A,self.drivers,NAMES,tree,self.ref)

    def test_stage_rejects_wrong_pin_before_any_copy(self):
        fn=A["stage_runtime"]
        # Only the privilege predicate is mocked; no privileged operation or copy occurs.
        with patch.object(os,"geteuid",return_value=0):
            with self.assertRaisesRegex(RuntimeError,"source runtime pin mismatch"):
                fn(self.root/"uncreated",self.node,"b"*64)
            self.assertFalse((self.root/"uncreated").exists())

    def test_approval_is_not_a_caller_path_or_unprivileged_file(self):
        self.assertEqual(str(C["APPROVAL"]),"/etc/aisn/m09-runtime-approval.json")
        p=self.root/"owner.json";p.write_text(json.dumps(self.ref));p.chmod(0o400)
        with self.assertRaisesRegex(RuntimeError,"unsafe owner reference ancestor"):
            C["_read_owner_reference"](p,os.getuid())
        with patch.object(os,"geteuid",return_value=1000):
            with self.assertRaisesRegex(RuntimeError,"owner root required"):
                C["load_reference"](A,NAMES)
        fn=C["load_reference"]
        with patch.object(os,"geteuid",return_value=0),patch.dict(fn.__globals__,{
            "_read_owner_reference":lambda path,uid:self.draft}):
            with self.assertRaises(RuntimeError):fn(A,NAMES)
        with self.assertRaises(RuntimeError):C["_unique_pairs"]([("format","a"),("format","b")])

    def test_native_blocker_independent_of_previous_gate(self):
        gate=D["execution_gate"]
        with patch.dict(gate.__globals__,{"EXECUTION_ENABLED":True}):
            with self.assertRaisesRegex(RuntimeError,"native closure"):gate()


if __name__=="__main__":unittest.main()
