"""Nonprivileged process-channel regression probes; no host policy mutations."""
import json
import os
import pathlib
import runpy
import subprocess
import sys
import time
import unittest

BASE=pathlib.Path(__file__).resolve().parents[2]
B=runpy.run_path(str(BASE/"scripts/t33/wsl-lab-gate.py"))

class ChannelTests(unittest.TestCase):
    def child(self,code,**kw):
        p=subprocess.Popen([sys.executable,"-I","-S","-c",code],stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True,**kw)
        def clean():
            if p.returncode is None:B["abort_group"](p)
            for s in (p.stdin,p.stdout,p.stderr):s.close()
        self.addCleanup(clean);return p
    def test_exact_both_caps_and_input(self):
        p=self.child("import os,sys; b=sys.stdin.buffer.read(); os.write(1,b);os.write(2,b'x'*65536)")
        out,err=B["bounded_finish"](p,3,b'a'*65536)
        self.assertEqual((len(out),len(err),p.returncode),(65536,65536,0))
    def test_each_over_limit_during_stream_not_after_exit(self):
        for fd in (1,2):
            with self.subTest(fd=fd):
                p=self.child(f"import os,time;os.write({fd},b'x'*65537);time.sleep(20)")
                start=time.monotonic()
                with self.assertRaisesRegex(RuntimeError,("stdout" if fd==1 else "stderr")+" bound"):B["bounded_finish"](p,3)
                B["abort_group"](p)
                self.assertLess(time.monotonic()-start,3)
                self.assertEqual(p.returncode,-9)
    def test_ready_incomplete_or_long_line(self):
        for body,exc in [(b'{"event":"ready"',subprocess.TimeoutExpired),(b'x'*4096,RuntimeError)]:
            p=self.child(f"import os,time;os.write(1,{body!r});time.sleep(20)")
            with self.assertRaises(exc):B["channel"](p).line(time.monotonic()+(.2 if exc is subprocess.TimeoutExpired else 2),4096)
            B["abort_group"](p)
            self.assertEqual(p.returncode,-9)
    def test_ready_then_finish_and_cumulative_stdout_stderr(self):
        p=self.child("import os,sys;os.write(1,b'{\"event\":\"ready\"}\\n');os.write(2,b'e'*32768);sys.stdin.buffer.read();os.write(1,b'x'*65536)")
        ch=B["channel"](p)
        self.assertEqual(json.loads(ch.line(time.monotonic()+2,4096))["event"],"ready")
        with self.assertRaisesRegex(RuntimeError,"stdout bound"):B["bounded_finish"](p,3,b'{}')
        B["abort_group"](p)
        p=self.child("import os,sys;os.write(1,b'ready\\n');os.write(2,b'e'*32768);sys.stdin.buffer.read();os.write(2,b'e'*32769)")
        self.assertEqual(B["channel"](p).line(time.monotonic()+2,4096),b'ready\n')
        with self.assertRaisesRegex(RuntimeError,"stderr bound"):B["bounded_finish"](p,3)
        B["abort_group"](p)
    def test_partial_line_eof_and_blocked_stdin(self):
        p=self.child("import os;os.write(1,b'partial')")
        with self.assertRaisesRegex(RuntimeError,"incomplete line"):B["channel"](p).line(time.monotonic()+2,4096)
        B["abort_group"](p)
        p=self.child("import time;time.sleep(20)")
        with self.assertRaises(subprocess.TimeoutExpired):B["bounded_finish"](p,.2,b'x'*65536)
        B["abort_group"](p)
        self.assertEqual(p.returncode,-9)
    def test_actual_vig_finish_applies_stderr_cap(self):
        vig=runpy.run_path(str(BASE/"scripts/t33/wsl-vig-gate.py"))
        code=("import sys,os;sys.stdin.buffer.read();"
              "os.write(1,b'{\"event\":\"acl\",\"uid\":7,\"checks\":{\"scope\":true}}\\n{\"event\":\"done\"}\\n');"
              "os.write(2,b'x'*{});")
        for size in (65536,65537):
            p=self.child(code.replace("b'x'*{}","b'x'*"+str(size)))
            if size==65536:
                row,checks=vig["finish"](p,{"uid":7},"done")
                self.assertEqual(row,{"event":"done"});self.assertEqual(checks,{"scope":True})
            else:
                with self.assertRaisesRegex(RuntimeError,"stderr bound"):vig["finish"](p,{"uid":7},"done")
    def test_r20_actual_role_ready_boundary_without_reducing_nonready_budget(self):
        for script,cls in (("wsl-fixture-roles","Child"),("wsl-integrated-gate","Role")):
            role=runpy.run_path(str(BASE/"scripts/t33"/(script+".py")))[cls]
            for size in (4096,4097):
                prefix=json.dumps({"event":"ready","info":""},separators=(",",":"))
                ready=prefix.replace('""','"'+("x"*(size-len(prefix)-1))+'"')+"\n"
                self.assertEqual(len(ready),size)
                other=json.dumps({"event":"acl","info":"x"*5000},separators=(",",":"))+"\n"
                p=self.child("import sys;sys.stdout.write("+repr(other+ready)+");sys.stdout.flush()")
                obj=role.__new__(role);obj.p=p;obj.channel=B["channel"](p);obj.rows=[]
                if size==4096:self.assertEqual(obj.until("ready")["event"],"ready")
                else:
                    with self.assertRaisesRegex(RuntimeError,"ready line bound"):obj.until("ready")
                self.assertEqual(obj.rows[0]["event"],"acl")
                p.wait(timeout=2)

    def test_group_abort_pipe_holding_descendant(self):
        # Reap the synthetic orphan ourselves; do not rely on container PID 1.
        import ctypes
        libc=ctypes.CDLL(None,use_errno=True)
        old=ctypes.c_int()
        self.assertEqual(libc.prctl(37,ctypes.byref(old),0,0,0),0)
        self.assertEqual(libc.prctl(36,1,0,0,0),0)
        child=None;p=None
        try:
            p=self.child("import os,time; child=os.fork();\nif child==0: time.sleep(20);os._exit(0)\nos.write(1,str(child).encode()+b'\\n');time.sleep(20)")
            child=int(B["channel"](p).line(time.monotonic()+2,4096))
            with self.assertRaises(subprocess.TimeoutExpired):B["bounded_finish"](p,.2)
            B["abort_group"](p)
            end=time.monotonic()+3
            while time.monotonic()<end:
                try:pid,status=os.waitpid(child,os.WNOHANG)
                except ChildProcessError:pid=0
                if pid==child:
                    child=None;self.assertTrue(os.WIFSIGNALED(status));break
                time.sleep(.02)
            else:self.fail("owned descendant not reaped")
        finally:
            if p is not None and p.returncode is None:B["abort_group"](p)
            if child is not None:
                try:os.waitpid(child,os.WNOHANG)
                except ChildProcessError:pass
            self.assertEqual(libc.prctl(36,old.value,0,0,0),0)

if __name__=="__main__":unittest.main()
