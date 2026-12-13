import json
import pathlib
import runpy
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
PATH=BASE/"scripts/t33/m09-cell-driver.py"
D=runpy.run_path(str(PATH))
S=D["S"];A=D["A"]
IDS={"capture":61001,"holder":61002,"signer":61003,"reader":61004}
PIN="a"*64

class CellDriver(unittest.TestCase):
    def test_execution_locked(self):
        for args in (["--probe"],["--inner","/tmp/x","/tmp/y","{}","a"],["--unknown"]):
            p=subprocess.run([sys.executable,"-I","-S",str(PATH),*args],capture_output=True,check=False)
            self.assertEqual(p.returncode,2)
            result=json.loads(p.stdout.split(b" ",1)[1])
            self.assertEqual(result["runtime_admission"],"DENIED")
            self.assertEqual(result["host_policy_changes"],0)
        self.assertFalse(D["EXECUTION_ENABLED"])
    def test_static_only(self):
        p=subprocess.check_output([sys.executable,"-I","-S",str(PATH),"--check"])
        r=json.loads(p.split(b" ",1)[1])
        self.assertEqual(r["execution_gate"],"LOCKED_PENDING_REVIEW")
        self.assertEqual(r["protected_qualification"],"NOT_RUN")
        self.assertEqual(r["authority"],"UNVERIFIED")
    def test_mount_inventory(self):
        root=pathlib.Path("/tmp/aisn-test/cell")
        records={str(root):("tmpfs",{"ro","nosuid","nodev","noexec"}),
                 str(root/"work"):("tmpfs",{"rw","nosuid","nodev","noexec"}),
                 str(root/"proc"):("proc",{"ro","nosuid","nodev","noexec"}),
                 str(root/"runtime"):("ext4",{"ro","nosuid","nodev"})}
        validate=lambda r:D["validate_cell_mounts"](r,root,["/runtime"])
        self.assertTrue(validate(records))
        for key in ("work","proc","runtime"):
            altered=dict(records);del altered[str(root/key)]
            self.assertFalse(validate(altered))
        for key,flag in (("work","noexec"),("proc","ro"),("runtime","ro")):
            altered=dict(records);fs,flags=altered[str(root/key)];altered[str(root/key)]=(fs,flags-{flag})
            self.assertFalse(validate(altered))
        altered=dict(records);altered[str(root/"runtime")]=("ext4",{"ro","nosuid","nodev","noexec"})
        self.assertFalse(validate(altered))
        self.assertFalse(validate({**records,str(root/"etc"):("ext4",{"ro"})}))
    def test_fixed_guard_launch(self):
        for phase in ("capture","hold","capture_prefix","hold_prefix","finalize","hold_finalize","sign","publish","read","endpoint"):
            args=D["guarded_args"](phase,61001,(7,8),["/work/roles/keys"],"/runtime/src/fixture.mjs","--endpoint")
            self.assertEqual(args[:5],["/usr/bin/setpriv","--reuid","61001","--regid","61001"])
            self.assertIn("--no-new-privs",args)
            code=args[args.index("-c")+1];compile(code,"guard","exec")
            self.assertEqual("add('socket', ArgCmp(0, 4, 2, 0))" in code,phase not in ("capture","capture_prefix","endpoint"))
            self.assertEqual(json.loads(args[-5]),[0,1,2,7,8])
            self.assertEqual(args[-3:],["/runtime/node","/runtime/src/fixture.mjs","--endpoint"])
    def test_backend_rewrites_only_fixed_root(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d).resolve();roles=root/"roles";tree=root/"tree";roles.mkdir();tree.mkdir()
            b=D["CellBackend"](root,root/"leaf",1234,roles,tree,PIN,IDS,{},PIN)
            with patch.dict(A,{"launch_spec":lambda *a,**k:{"args":["original"],"cwd":"/","close_fds":True,"pass_fds":()}}):
                phase,spec,data=b.job("sign")
            self.assertEqual(phase,"sign")
            self.assertEqual(json.loads(data)["root"],"/work/roles")
            self.assertEqual(json.loads(data)["plan_sha256"],PIN)
            self.assertTrue(callable(spec["preexec_fn"]))
            self.assertNotIn(str(root),str(spec["args"]))
    def test_phase_quiescence(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d).resolve();roles=root/"roles";tree=root/"tree";roles.mkdir();tree.mkdir()
            b=D["CellBackend"](root,root/"leaf",1234,roles,tree,PIN,IDS,{},PIN)
            for pids in (set(),{"1234","1235"}):
                with patch.dict(D["R"],{"words":lambda p:pids}):
                    with self.assertRaises(RuntimeError):b.quiescent()
            with patch.dict(D["R"],{"words":lambda p:{"1234"}}):b.quiescent()
            b.fenced=True
            with patch.dict(D["R"],{"words":lambda p:set()}):b.quiescent()
            with patch.dict(D["R"],{"words":lambda p:{"1234"}}):
                with self.assertRaises(RuntimeError):b.quiescent()
    def test_signing_has_no_ungated_fallback(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d).resolve();roles=root/"roles";tree=root/"tree";roles.mkdir();tree.mkdir()
            b=D["CellBackend"](root,root/"leaf",1234,roles,tree,PIN,IDS,{},PIN)
            b.fenced=True;b.finalized=True
            with patch.object(b,"quiescent"),patch.object(b,"instance_sign",return_value={"gated":True}) as gate:
                self.assertEqual(b.single("sign",time.monotonic()+2),{"gated":True})
                gate.assert_called_once()
            with patch.object(b,"quiescent"),patch.object(b,"instance_sign",side_effect=RuntimeError("SESSION_EXPIRED")):
                with self.assertRaisesRegex(S["FenceFailure"],"INSTANCE_EXPIRED"):b.single("sign",time.monotonic()+2)

    def test_pre_sign_fence_rejects_bad_endpoint_states(self):
        class IO:
            def __init__(self,row):self.row=row
            def finish(self,end,data):return json.dumps(self.row).encode()+b"\n",b""
        good={"event":"DONE","attempts":2,"accepted":2,"denied":0,"pending_at_fence":False}
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d).resolve();roles=root/"roles";tree=root/"tree";roles.mkdir();tree.mkdir()
            for change,code in (({"event":"READY"},"ENDPOINT_UNAVAILABLE"),
                ({"pending_at_fence":True},"ENDPOINT_PENDING"),({"attempts":3},"ENDPOINT_LATE"),
                ({"denied":1},"ENDPOINT_LATE"),({"accepted":1},"ENDPOINT_MISMATCH")):
                b=D["CellBackend"](root,root/"leaf",1234,roles,tree,PIN,IDS,{},PIN,endpoint_io=IO({**good,**change}))
                states=iter([{"1234"},set()])
                with patch.dict(D["R"],{"words":lambda p:next(states)}):
                    with self.assertRaisesRegex(S["FenceFailure"],code):b.fence_and_compare(time.monotonic()+2,{},PIN)
                self.assertFalse(b.fenced)
    def test_pre_sign_fence_audits_closed_copies_and_binds_pins(self):
        class IO:
            def finish(self,end,data):
                calls.append("finish")
                return b'{"event":"DONE","attempts":2,"accepted":2,"denied":0,"pending_at_fence":false}\n',b""
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d).resolve();roles=root/"roles";tree=root/"tree";roles.mkdir();tree.mkdir()
            (root/"work").mkdir()
            calls=[];head={"test":"expected"}
            b=D["CellBackend"](root,root/"leaf",1234,roles,tree,PIN,IDS,{},PIN,endpoint_io=IO(),retain_prefix=lambda:calls.append("retain"))
            states=iter([{"1234"},set(),set()])
            def copy(src,dst,owner,target,inv):
                calls.append(src.name)
                self.assertEqual(target,0)
                return {k:PIN for k in inv}
            def audit(cell,leaf,mode,data,*args,**kwargs):
                calls.append(mode)
                self.assertEqual(data["head"],head)
                self.assertEqual(data["result_sha256"],PIN)
                return {"event":"FENCE","head":head,"result_sha256":PIN,"fence_sha256":PIN,"endpoint_capture":"EXACT_BYTE_MATCH"}
            with patch.dict(D["R"],{"words":lambda p:next(states)}),patch.dict(A,{"copy_closed_group":copy}),patch.dict(D["CellBackend"].fence_and_compare.__globals__,{"fixture_call":audit}):
                receipt=b.fence_and_compare(time.monotonic()+2,head,PIN)
            self.assertEqual(calls,["retain","finish","capture-db","holder","--fence"])
            self.assertEqual(receipt["prefix_pins"],{k:{f:PIN for f in inv} for k,inv in (("sign-db",A["DB"]),("sign-hold",A["PREFIX_HISTORY"]))})
            self.assertTrue(b.fenced)
    def test_leaf_path_rejects_unowned(self):
        for p in ("/tmp/m09-0123456789abcdef","/sys/fs/cgroup/aisn-lab/hello","/sys/fs/cgroup/aisn-lab"):
            with self.assertRaises(RuntimeError):D["leaf_path"](p)
    def child(self,code,*,text=False):
        p=subprocess.Popen([sys.executable,"-I","-S","-c",code],stdin=subprocess.PIPE,
                           stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,text=text)
        self.addCleanup(D["stop_cell_child"],p)
        return p
    def test_evaluator_exit_accepts_only_known_pid_bound_sqlite_warning(self):
        # Reproduce the older Node 24 diagnostic independent of installed
        # Node minor version. Exercise the real collector and exit check.
        code = """import os,sys
mode=sys.argv[1]
warning=f"(node:{os.getpid() if mode!='foreign' else 1}) ExperimentalWarning: SQLite is an experimental feature and might change at any time\\n"
hint="(Use `node --trace-warnings ...` to show where the warning was created)\\n"
if mode in ('warning','foreign','extra','duplicate'):
    sys.stderr.write(warning+hint)
    if mode=='extra':sys.stderr.write('unexpected diagnostic\\n')
    if mode=='duplicate':sys.stderr.write(warning+hint)
elif mode=='unknown':sys.stderr.write('unexpected diagnostic\\n')
print('{"event":"INSTANCE_READY"}',flush=True)
if mode=='stdout':print('unexpected frame',flush=True)
if mode=='exit':sys.exit(2)
"""
        for mode,expected in (("quiet","QUIET"),("warning","SQLITE_EXPERIMENTAL_WARNING"),
                              ("foreign",None),("extra",None),("duplicate",None),("unknown",None),
                              ("stdout",None),("exit",None)):
            with self.subTest(mode=mode):
                p=subprocess.Popen([sys.executable,"-I","-S","-c",code,mode],stdin=subprocess.DEVNULL,
                                   stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
                try:
                    io=D["BoundedCellIO"](p,16384);end=time.monotonic()+3
                    self.assertEqual(io.read_ready(end),{"event":"INSTANCE_READY"})
                    if expected is None:
                        with self.assertRaises(RuntimeError):D["finish_instance_evaluator"](io,end)
                    else:self.assertEqual(D["finish_instance_evaluator"](io,end),expected)
                finally:D["stop_cell_child"](p)

    def test_endpoint_frame(self):
        p=self.child("""import sys;print('{"event":"READY","port":1234}',flush=True);sys.stdin.read();print('{"event":"DONE"}',flush=True)""")
        io=D["BoundedCellIO"](p,256)
        self.assertEqual(io.read_ready(time.monotonic()+5),{"event":"READY","port":1234})
        self.assertEqual(S["strict_row"](io.finish(time.monotonic()+5,b"{}")[0]),{"event":"DONE"})
    def test_bounded_output_both_streams(self):
        for stream in ("stdout","stderr"):
            for ready in (False,True):
                p=self.child(f'import sys;sys.{stream}.buffer.write(b"x"*4096);sys.{stream}.flush()')
                io=D["BoundedCellIO"](p,128)
                with self.assertRaisesRegex(RuntimeError,"cell "+stream+" limit"):
                    (io.read_ready if ready else io.finish)(time.monotonic()+5)
                self.assertLessEqual(len(io.stdout),128);self.assertLessEqual(len(io.stderr),128)
                D["stop_cell_child"](p)
                self.assertIsNotNone(p.returncode)
    def test_cumulative_ready_and_done(self):
        p=self.child("""import sys;print('{"event":"READY"}',flush=True);sys.stderr.write("x"*40);sys.stderr.flush();sys.stdin.read();sys.stderr.write("x"*40);sys.stderr.flush();print('{"event":"DONE"}')""")
        io=D["BoundedCellIO"](p,64);io.read_ready(time.monotonic()+5)
        with self.assertRaisesRegex(RuntimeError,"stderr limit"):io.finish(time.monotonic()+5,b"{}")
    def test_timeout_eof_exit_and_text_pipe(self):
        p=self.child('import time;time.sleep(10)')
        with self.assertRaises(RuntimeError):D["BoundedCellIO"](p,64).finish(time.monotonic()+.1)
        D["stop_cell_child"](p)
        p=self.child('pass')
        with self.assertRaisesRegex(RuntimeError,"endpoint EOF"):D["BoundedCellIO"](p,64).read_ready(time.monotonic()+5)
        p=self.child('raise SystemExit(3)')
        with self.assertRaisesRegex(RuntimeError,"exit failure"):D["BoundedCellIO"](p,64).finish(time.monotonic()+5)
        p=self.child('print("ok")',text=True)
        self.assertEqual(D["BoundedCellIO"](p,64).finish(time.monotonic()+5),(b"ok\n",b""))
    def test_larger_output_only_explicit_trusted_collector(self):
        row={"handoff":"x"*18000};raw=(json.dumps(row)+"\n").encode()
        with self.assertRaises(RuntimeError):S["strict_row"](raw)
        self.assertEqual(S["strict_row"](raw,A["MAX_IPC"]),row)
        args={"args":[sys.executable,"-I","-S","-c","import sys;sys.stdout.buffer.write("+repr(raw)+")"],"close_fds":True}
        with self.assertRaises(RuntimeError):S["collect_children"]([("sign",args,b"")],time.monotonic()+5,[])
        self.assertEqual(S["collect_children"]([("sign",args,b"")],time.monotonic()+5,[],output_limit=A["MAX_IPC"])["sign"],row)
if __name__=="__main__":unittest.main()
