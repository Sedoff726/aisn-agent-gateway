import json
import os
import pathlib
import runpy
import tempfile
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
A=runpy.run_path(str(BASE/"scripts/t33/m09-runtime-adapter.py"))
IDS={"capture":61001,"holder":61002,"signer":61003,"reader":61004}
PIN="a"*64

class Adapter(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root=pathlib.Path(self.temp.name).resolve()
    def test_role_config_and_pins(self):
        row=json.loads(A["role_request"](self.root,IDS,{},PIN,"sign"))
        self.assertEqual(row["plan_sha256"],PIN)
        self.assertNotIn("pipe",row)
        self.assertEqual(json.loads(A["role_request"](self.root,IDS,{},PIN,"read",checkpoint=PIN))["id"],PIN)
        for kwargs in ({"checkpoint":PIN},{"pipe":{"inputFd":3,"outputFd":4}}):
            with self.assertRaises(RuntimeError): A["role_request"](self.root,IDS,{},PIN,"sign",**kwargs)
        for ids in ({**IDS,"reader":0},{**IDS,"reader":61002},{**IDS,"reader":True}):
            with self.assertRaises(RuntimeError): A["role_request"](self.root,ids,{},PIN,"sign")
    def test_launch_spec_no_privileged_execution(self):
        # Mock only the independently retained runtime measurement; no setpriv.
        fn=A["launch_spec"]
        with patch.dict(fn.__globals__,{"runtime_inventory":lambda _:PIN}):
            out=fn(self.root,PIN,IDS,"sign")
            self.assertEqual(out["args"][:5],["/usr/bin/setpriv","--reuid","61003","--regid","61003"])
            self.assertIn("--no-new-privs",out["args"])
            self.assertTrue(out["close_fds"])
            self.assertEqual(out["pass_fds"],())
            self.assertIn("add('socket', ArgCmp(0, 4, 2, 0))",out["args"][-3])
            with self.assertRaises(RuntimeError): fn(self.root,"b"*64,IDS,"sign")
            rd,wr=os.pipe()
            try:
                capture=fn(self.root,PIN,IDS,"capture",pipe={"inputFd":rd,"outputFd":wr})
                self.assertEqual(capture["pass_fds"],tuple(sorted((rd,wr))))
                self.assertNotIn("add('socket', ArgCmp(0, 4, 2, 0))",capture["args"][-3])
            finally: os.close(rd);os.close(wr)
    def dirs(self):
        a,b=self.root/"source",self.root/"copy"
        a.mkdir(mode=0o700);b.mkdir(mode=0o700)
        return a,b
    def file(self,a,name="file",body=b"exact evidence"):
        p=a/name;p.write_bytes(body);p.chmod(0o600);return p
    def test_copy_bytes_fresh_destination(self):
        a,b=self.dirs();self.file(a)
        uid=os.getuid()
        pins=A["copy_closed_group"](a,b,uid,uid,{"file":100})
        self.assertEqual(pins["file"],A["sha"](b"exact evidence"))
        self.assertEqual((b/"file").read_bytes(),b"exact evidence")
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid,uid,{"file":100})
    def test_copy_rejects_extra_file_and_symlink(self):
        a,b=self.dirs();p=self.file(a);self.file(a,"extra")
        uid=os.getuid()
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid,uid,{"file":100})
        (a/"extra").unlink();p.unlink();p.symlink_to("/dev/null")
        with self.assertRaises((RuntimeError,OSError)): A["copy_closed_group"](a,b,uid,uid,{"file":100})
        self.assertEqual(list(b.iterdir()),[])
    def test_hardlink_permissions_size_and_owner(self):
        a,b=self.dirs();p=self.file(a);uid=os.getuid()
        link=self.root/"link";os.link(p,link)
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid,uid,{"file":100})
        link.unlink();p.chmod(0o644)
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid,uid,{"file":100})
        p.chmod(0o600)
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid,uid,{"file":1})
        with self.assertRaises(RuntimeError): A["copy_closed_group"](a,b,uid+1,uid,{"file":100})
    def test_fixed_transfer_layout_no_keys(self):
        calls=[]
        def copy(src,dst,owner,target,inventory):
            calls.append((src.name,dst.name,owner,target,set(inventory)))
            return {k:PIN for k in inventory}
        fn=A["transfer_phase"]
        with patch.dict(fn.__globals__,{"copy_closed_group":copy}):
            pins=fn(self.root,IDS,"sign");fn(self.root,IDS,"publish",PIN,sign_pins=pins);fn(self.root,IDS,"read",PIN,sign_pins=pins)
            self.assertEqual([x[:2] for x in calls],
              [("capture-db","sign-db"),("holder","sign-hold"),("capture-db","hold-db"),
               ("sign-out","hold-artifact"),("capture-db","read-db"),("holder","read-hold"),("hold-artifact","read-artifact")])
            self.assertTrue(all(x[2]!=x[3] for x in calls))
            self.assertFalse(any("signer.pk8" in x[4] for x in calls))
            with self.assertRaises(RuntimeError): fn(self.root,IDS,"read","../secret")
            with self.assertRaises(RuntimeError): fn(self.root,IDS,"publish",PIN)
        with patch.dict(fn.__globals__,{"copy_closed_group":lambda *a: {k:"b"*64 for k in a[-1]}}):
            with self.assertRaises(RuntimeError): fn(self.root,IDS,"publish",PIN,sign_pins=pins)

if __name__=="__main__": unittest.main()
