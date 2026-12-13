"""Unprivileged control-flow tests; actual UIDs/namespaces must run owner probe."""
import pathlib
import runpy
import signal
import subprocess
import sys
import unittest

G=runpy.run_path(str(pathlib.Path(__file__).resolve().parents[2]/"scripts/t33/wsl-integrated-gate.py"))
drive=G["drive_f01"];check=G["check_f01_summary"]
class Process:
    def __init__(self):self.rc=None
    def poll(self):return self.rc
class Stub:
    def __init__(self,name,log,rows=None,p=None):
        self.name=name;self.log=log;self.rows=rows or {};self.p=p or Process()
    def until(self,event):
        self.log.append((self.name,event))
        return self.rows.get(event,{})
    def send(self,value):self.log.append((self.name,value))
    def finish(self):
        self.p.rc=0;self.log.append((self.name,"exit"))
def fenced(name):
    return {"summary":{"termination":{"state":"FENCED","unresolved":None,"pending_wire_ids":[1]},
          "revoked":False,"fault":False,"reserved":1,"endpointReceived":int(name!="f01-pending"),
          "endpointProduced":0,"brokerReported":0}}
def marked():
    return {"summary":{"termination":{"state":"FENCED","unresolved":{"reason":"DRAIN_TIMEOUT","wireIds":[1]},
          "pending_wire_ids":[1]},"revoked":False}}
def stubs(name,log,ep=None):
    observed={"f01-pending":"postFenceDenied","f01-late":"acceptedReturn","f01-timeout":"returnLost"}[name]
    col=Stub("col",log,{"fenced":fenced(name),"marked":marked(),"terminated":{"status":"FINALIZED_DRAINED" if name=="f01-late" else "FINALIZED_UNRESOLVED"},"final":{"ok":True}})
    broker=Stub("broker",log,{"f01_observed":{observed:True},"done":{"unauthorizedHttpDenied":True}})
    return col,broker,ep or Stub("ep",log)
class Tests(unittest.TestCase):
    def test_pending_late_exit_before_finalize(self):
        for name,trigger in [("f01-pending",("broker","send")),("f01-late",("ep","release"))]:
            log=[];col,b,ep=stubs(name,log)
            self.assertFalse(drive(name,col,b,ep)[2])
            self.assertLess(log.index(("col","fenced")),log.index(trigger))
            self.assertLess(log.index(("broker","exit")),log.index(("col","finalize")))
            self.assertLess(log.index(("ep","exit")),log.index(("col","finalize")))
    def test_actual_owned_process_timeout_and_kill(self):
        log=[];p=subprocess.Popen([sys.executable,"-I","-S","-c","import time; time.sleep(20)"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        try:
            col,b,ep=stubs("f01-timeout",log,Stub("ep",log,p=p))
            self.assertTrue(drive("f01-timeout",col,b,ep)[2])
            self.assertEqual(p.returncode,-signal.SIGKILL)
            self.assertLess(log.index(("col","marked")),log.index(("col","finalize")))
        finally:
            if p.poll() is None:p.kill();p.wait(timeout=5)
            for stream in (p.stdin,p.stdout,p.stderr):stream.close()
    def test_unconfirmed_exit_never_finalizes(self):
        log=[];col,b,ep=stubs("f01-late",log)
        ep.finish=lambda:None
        with self.assertRaises(RuntimeError):drive("f01-late",col,b,ep)
        self.assertNotIn(("col","finalize"),log)
    def test_wrong_fence_or_marker_denies_terminal(self):
        log=[];col,b,ep=stubs("f01-pending",log);col.rows["fenced"]["summary"]["revoked"]=True
        with self.assertRaises(RuntimeError):drive("f01-pending",col,b,ep)
        self.assertNotIn(("col","finalize"),log)
        log=[];p=subprocess.Popen([sys.executable,"-I","-S","-c","import time; time.sleep(20)"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
        try:
            col,b,ep=stubs("f01-timeout",log,Stub("ep",log,p=p));col.rows["marked"]["summary"]["termination"]["unresolved"]=None
            with self.assertRaises(RuntimeError):drive("f01-timeout",col,b,ep)
            self.assertNotIn(("col","finalize"),log)
            self.assertIsNone(p.poll())
        finally:
            if p.poll() is None:p.kill();p.wait(timeout=5)
            for stream in (p.stdin,p.stdout,p.stderr):stream.close()
    def test_anchor_sequence_and_uncertainty(self):
        for name in G["F01_SCENARIOS"]:
            returned=name=="f01-late";received=name!="f01-pending"
            summary={"revoked":True,"fault":False,"reserved":1,"endpointReceived":int(received),"endpointProduced":int(returned),
               "brokerReported":int(returned),"endpointDenied":2 if name=="f01-pending" else 1,
               "attempts":[{"comparison":"MATCH" if returned else "UNKNOWN","expectedMatch":True if returned else None}],
               "termination":{"state":"FINALIZED","pending_wire_ids":[] if returned else [1],
                "unresolved":None if returned else {"reason":"PENDING_AFTER_STOP" if name=="f01-pending" else "DRAIN_TIMEOUT","wireIds":[1]}}}
            common=["REGISTER","ENDPOINT_DENIED","RESERVE","HANDOFF"]
            kinds=common+({"f01-pending":["FENCE","ENDPOINT_DENIED","DRAIN_UNRESOLVED","FINALIZE"],
                          "f01-late":["ENDPOINT_RECEIVED","FENCE","ENDPOINT_RETURN","BROKER_RESPONSE","FINALIZE"],
                          "f01-timeout":["ENDPOINT_RECEIVED","FENCE","DRAIN_UNRESOLVED","FINALIZE"]}[name])
            check(name,summary,kinds,len(kinds))
            with self.assertRaises(RuntimeError):check(name,summary,list(reversed(kinds)),len(kinds))
            if not returned:
                summary["termination"]["unresolved"]=None
                with self.assertRaises(RuntimeError):check(name,summary,kinds,len(kinds))
if __name__=="__main__":
    unittest.main()
