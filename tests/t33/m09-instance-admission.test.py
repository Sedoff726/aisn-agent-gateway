import hashlib
import os
import pathlib
import runpy
import shutil
import socket
import subprocess
import sys
import time
import unittest

BASE=pathlib.Path(__file__).resolve().parents[2]
I=runpy.run_path(str(BASE/"scripts/t33/m09-instance-admission.py"))
PEER=BASE/"scripts/t33/m09-instance-evaluator.mjs"
SNAP=b"synthetic closed snapshot"
ASSESS=hashlib.sha256(b"AISN-R05A-FIXTURE\0"+SNAP).hexdigest()
MALICIOUS=r"""
import base64,hashlib,json,os,socket,sys,time,array
s=socket.socket(fileno=int(sys.argv[1]));mode=sys.argv[2]
def msg():return json.loads(s.recv(24576))
def send(x):s.send(json.dumps(x,sort_keys=True,separators=(',',':')).encode())
c=msg()
c['event']='REQUEST'
if mode=='delay':time.sleep(1.2)
if mode=='nonce':c['nonce']='a'*64
if mode=='relay':
    p=os.fork()
    if p==0:send(c);os._exit(0)
    os.waitpid(p,0);s.recv(24576);sys.exit()
if mode=='rights':
    fd=os.open('/dev/null',os.O_RDONLY)
    s.sendmsg([json.dumps(c,sort_keys=True,separators=(',',':')).encode()],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array('i',[fd]))]);os.close(fd);s.recv(24576);sys.exit()
send(c)
g=msg()
if not g:sys.exit()
if mode=='exit':sys.exit()
if mode=='seal_delay':time.sleep(1.2)
assessment=hashlib.sha256(b'AISN-R05A-FIXTURE\0'+base64.b64decode(g['snapshot'])).hexdigest() if mode=='seal_delay' else 'f'*64
send({'event':'ASSESS','session':g['session'],'nonce':g['nonce'],'assessment_sha256':assessment})
s.recv(24576)
"""
class InstanceAdmission(unittest.TestCase):
    def spawn(self,mode=None):
        a,b=I["channel"]();self.addCleanup(a.close);self.addCleanup(b.close)
        exe=pathlib.Path(shutil.which("node") if mode is None else sys.executable).resolve()
        args=[str(exe),str(PEER),str(b.fileno())] if mode is None else [str(exe),"-I","-S","-c",MALICIOUS,str(b.fileno()),mode]
        p=subprocess.Popen(args,pass_fds=(b.fileno(),),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        b.close()
        def reap():
            if p.poll() is None:p.kill()
            p.wait(timeout=3)
        self.addCleanup(reap)
        pins={k:hashlib.sha256(k.encode()).hexdigest() for k in I["PINS"]}
        pins.update(runtime_sha256=hashlib.sha256(PEER.read_bytes()).hexdigest() if mode is None else pins["runtime_sha256"],executable_sha256=hashlib.sha256(exe.read_bytes()).hexdigest(),snapshot_sha256=hashlib.sha256(SNAP).hexdigest(),assessment_sha256=ASSESS)
        argv=b"\0".join(os.fsencode(x) for x in args)+b"\0"
        return a,p,pins,argv
    def gate(self,record,**kw):
        a,p,pins,argv=record
        opts=dict(expected_uid=os.getuid(),expected_gid=os.getgid(),expected_argv=argv,pins=pins,measure=lambda:dict(pins))
        opts.update(kw)
        gate=I["InstanceSession"](a,p,**opts);self.addCleanup(gate.close);return gate
    def test_same_process_snapshot_and_assessment_one_shot(self):
        record=self.spawn();pins=record[2]
        def remeasure():
            return {**pins,"runtime_sha256":hashlib.sha256(PEER.read_bytes()).hexdigest(),
                    "snapshot_sha256":hashlib.sha256(SNAP).hexdigest(),
                    "assessment_sha256":hashlib.sha256(b"AISN-R05A-FIXTURE\0"+SNAP).hexdigest()}
        g=self.gate(record,measure=remeasure)
        r=g.run(SNAP)
        self.assertEqual(r["status"],"INSTANCE_CANDIDATE_MATCH")
        self.assertEqual(r["assessment_sha256"],ASSESS)
        self.assertEqual(r["runtime_admission"],"DENIED")
        self.assertEqual(record[1].wait(timeout=3),0)
        with self.assertRaisesRegex(RuntimeError,"SESSION_CONSUMED"):g.run(SNAP)
    def test_relay_even_with_same_uid_is_denied(self):
        g=self.gate(self.spawn("relay"))
        with self.assertRaisesRegex(RuntimeError,"CHANNEL_PEER_MISMATCH"):g.run(SNAP)
    def test_unexpected_descriptor_is_denied(self):
        g=self.gate(self.spawn("rights"))
        with self.assertRaisesRegex(RuntimeError,"CHANNEL_CREDENTIALS"):g.run(SNAP)
    def test_wrong_challenge_and_assessment(self):
        for mode,code in (("nonce","SESSION_BINDING"),("assessment","ASSESSMENT_BINDING")):
            with self.subTest(mode=mode):
                g=self.gate(self.spawn(mode))
                with self.assertRaisesRegex(RuntimeError,code):g.run(SNAP)
                with self.assertRaisesRegex(RuntimeError,"SESSION_CONSUMED"):g.run(SNAP)
    def test_expired_before_request(self):
        for mode in ("delay","seal_delay"):
            with self.subTest(mode=mode):
                g=self.gate(self.spawn(mode),ttl_ms=600)
                with self.assertRaisesRegex(RuntimeError,"SESSION_EXPIRED"):g.run(SNAP)
    def test_revoke_and_lost_peer(self):
        g=self.gate(self.spawn());g.revoke()
        with self.assertRaisesRegex(RuntimeError,"SESSION_REVOKED"):g.run(SNAP)
        record=self.spawn("exit");g=self.gate(record)
        with self.assertRaises((RuntimeError,OSError)):g.run(SNAP)
    def test_pin_drift_before_grant_and_before_seal(self):
        for fail_at in (3,4):
            record=self.spawn();pins=record[2];calls=[]
            def measure():
                calls.append(1)
                return {**pins,"runtime_sha256":"a"*64} if len(calls)>=fail_at else dict(pins)
            g=self.gate(record,measure=measure)
            with self.assertRaisesRegex(RuntimeError,"PIN_DRIFT"):g.run(SNAP)
    def test_wrong_snapshot_and_invalid_process_identity(self):
        g=self.gate(self.spawn())
        with self.assertRaisesRegex(RuntimeError,"SNAPSHOT_PIN"):g.run(b"wrong")
        for override in ({"expected_uid":os.getuid()+1},{"expected_argv":b"wrong\0"}):
            with self.assertRaises(RuntimeError):self.gate(self.spawn(),**override)
    def test_invalid_ttl_and_pin_set(self):
        for opts in ({"ttl_ms":0},{"ttl_ms":30001},{"pins":{}}):
            with self.assertRaises(RuntimeError):self.gate(self.spawn(),**opts)

if __name__=="__main__":unittest.main()
