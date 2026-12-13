#!/usr/bin/env python3
"""R05a candidate: a private, kernel-credential-bound one-shot evaluator session.

Trusted supervisor only. No CLI, key, installation, protected launch or
authority. The future driver must supply independently verified owner pins,
read-only measured closure, isolated fixed child and closed snapshot.
"""
import base64
import hashlib
import json
import os
import pathlib
import re
import secrets
import select
import socket
import stat
import struct
import subprocess
import time

MAX_FRAME=24576
MAX_SNAPSHOT=16384
MAX_TTL_MS=30000
PINS={"reference_sha256","runtime_sha256","native_sha256","start_sha256",
      "snapshot_sha256","assessment_sha256","executable_sha256"}
FLAGS={"authority":"UNVERIFIED","verdict":"UNKNOWN","coverage":"UNPROVEN",
       "protected_qualification":"NOT_RUN","live_execution":"NOT_RUN","runtime_admission":"DENIED"}
CREDENTIAL=struct.Struct("3i")

def need(ok,code):
    if not ok:raise RuntimeError(code)
def pin(s):return type(s) is str and re.fullmatch(r"[a-f0-9]{64}",s) is not None
def sha(data):return hashlib.sha256(data).hexdigest()
def encode(row):return json.dumps(row,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii")
def decode(raw):
    need(type(raw) is bytes and 0<len(raw)<=MAX_FRAME,"FRAME_LIMIT")
    def pairs(items):
        row={}
        for k,v in items:
            need(k not in row,"FRAME_INVALID");row[k]=v
        return row
    row=json.loads(raw,object_pairs_hook=pairs,parse_constant=lambda _:need(False,"FRAME_INVALID"))
    need(type(row) is dict and encode(row)==raw,"FRAME_INVALID")
    return row

def channel():
    """Create before child launch; only one child-end FD is inherited.
    No filesystem socket, listener or public bearer capability."""
    parent,child=socket.socketpair(socket.AF_UNIX,socket.SOCK_SEQPACKET)
    try:
        parent.setsockopt(socket.SOL_SOCKET,socket.SO_PASSCRED,1)
        return parent,child
    except BaseException:parent.close();child.close();raise

def bounded(path,limit):
    with open(path,"rb") as f:raw=f.read(limit+1)
    need(0<len(raw)<=limit,"PROCESS_IDENTITY");return raw

def image(pid,expected_sha,proc_root=pathlib.Path("/proc")):
    # Read the kernel's current executable, not an argv-selected pathname.
    path=proc_root/str(pid)/"exe"
    fd=os.open(path,os.O_RDONLY|os.O_CLOEXEC)
    try:
        a=os.fstat(fd)
        need(stat.S_ISREG(a.st_mode) and 0<a.st_size<=256*1024*1024,"PROCESS_IMAGE")
        h=hashlib.sha256();left=a.st_size
        while left:
            b=os.read(fd,min(left,65536));need(bool(b),"PROCESS_IMAGE");h.update(b);left-=len(b)
        s=os.fstat(fd);z=os.stat(path)
        key=lambda x:(x.st_dev,x.st_ino,x.st_size,x.st_mode,x.st_uid,x.st_gid,x.st_mtime_ns,x.st_ctime_ns)
        need(not os.read(fd,1) and key(a)==key(s)==key(z) and h.hexdigest()==expected_sha,"PROCESS_IMAGE")
        return key(a)
    finally:os.close(fd)

def identity(pid,uid,gid,argv,expected_sha,proc_root=pathlib.Path("/proc")):
    root=proc_root/str(pid)
    raw=bounded(root/"stat",8192)
    # comm can contain spaces and parentheses; starttime is field 22.
    end=raw.rfind(b")");fields=raw[end+2:].split()
    need(end>0 and len(fields)>19 and fields[0] not in (b"Z",b"X") and int(fields[1])==os.getpid(),"PROCESS_NOT_OWNED")
    start=int(fields[19])
    status=bounded(root/"status",65536).splitlines()
    def ids(name):
        rows=[r.split()[1:] for r in status if r.startswith(name)]
        need(len(rows)==1 and len(rows[0])==4,"PROCESS_IDENTITY")
        return tuple(int(i) for i in rows[0])
    need(ids(b"Uid:")== (uid,)*4 and ids(b"Gid:")== (gid,)*4,"PROCESS_IDENTITY")
    need(bounded(root/"cmdline",16384)==argv,"PROCESS_ARGV")
    namespaces=tuple(os.stat(root/"ns"/name).st_ino for name in ("pid","mnt","net","user"))
    return (start,namespaces,image(pid,expected_sha,proc_root))

def receive_authenticated(sock,pid,uid,gid,timeout):
    sock.settimeout(timeout)
    try:raw,anc,flags,_=sock.recvmsg(MAX_FRAME,socket.CMSG_SPACE(CREDENTIAL.size)+socket.CMSG_SPACE(16),socket.MSG_CMSG_CLOEXEC)
    except TimeoutError:raise RuntimeError("SESSION_EXPIRED") from None
    except OSError:raise RuntimeError("CHANNEL_LOST") from None
    # Discard and close any received descriptor even on malformed messages.
    for level,kind,data in anc:
        if level==socket.SOL_SOCKET and kind==socket.SCM_RIGHTS:
            for off in range(0,len(data)-len(data)%4,4):os.close(struct.unpack_from("i",data,off)[0])
    need(bool(raw),"CHANNEL_LOST")
    need(not flags&(socket.MSG_TRUNC|socket.MSG_CTRUNC) and len(anc)==1 and anc[0][:2]==(socket.SOL_SOCKET,socket.SCM_CREDENTIALS)
         and len(anc[0][2])==CREDENTIAL.size,"CHANNEL_CREDENTIALS")
    need(CREDENTIAL.unpack(anc[0][2])==(pid,uid,gid),"CHANNEL_PEER_MISMATCH")
    return decode(raw)

class InstanceSession:
    """One trusted supervisor instance, bound to one unreaped direct child.

    measure must be a TRUSTED driver readback of approved reference, runtime,
    native closure, START, snapshot and expected independent assessment pins.
    This candidate cannot determine that merely from the supplied pins.
    Fixture callers cannot activate the M09 execution gate.
    """
    def __init__(self,parent,process,*,expected_uid,expected_gid,expected_argv,pins,measure,ttl_ms=10000,proc_root=pathlib.Path("/proc")):
        self.socket=parent;self.process=process;self.pidfd=None;self.used=False;self.revoked=False
        try:
            need(type(pins) is dict and set(pins)==PINS and all(pin(v) for v in pins.values()),"OWNER_PINS")
            need(type(ttl_ms) is int and 0<ttl_ms<=MAX_TTL_MS,"SESSION_TTL")
            need(type(expected_uid) is int and 0<=expected_uid<2**32-1 and type(expected_gid) is int and 0<=expected_gid<2**32-1,"PROCESS_IDENTITY")
            need(type(expected_argv) is bytes and 0<len(expected_argv)<=16384 and expected_argv.endswith(b"\0"),"PROCESS_ARGV")
            need(isinstance(process,subprocess.Popen) and callable(measure) and parent.family==socket.AF_UNIX and parent.type==socket.SOCK_SEQPACKET and
                 parent.getsockopt(socket.SOL_SOCKET,socket.SO_PASSCRED)==1,"CHANNEL_UNAVAILABLE")
            self.pins=dict(pins);self.measure=measure
            self.uid=expected_uid;self.gid=expected_gid;self.argv=expected_argv
            self.proc_root=pathlib.Path(proc_root)
            need(self.proc_root.is_absolute() and self.proc_root.resolve(strict=True)==self.proc_root,"PROCESS_PROC_ROOT")
            self.session=secrets.token_hex(32);self.started=time.monotonic_ns()
            self.deadline=self.started+ttl_ms*1000000
            self.pidfd=os.pidfd_open(process.pid,0)
            self.initial=identity(process.pid,self.uid,self.gid,self.argv,self.pins["executable_sha256"],self.proc_root)
            self.check()
        except BaseException:self.close();raise
    def remaining(self):
        left=(self.deadline-time.monotonic_ns())/1e9
        need(left>0,"SESSION_EXPIRED");return left
    def alive(self):
        need(self.pidfd is not None and self.process.returncode is None and not select.select([self.pidfd],[],[],0)[0],"PROCESS_EXITED")
    def check(self):
        need(not self.revoked,"SESSION_REVOKED")
        self.remaining();self.alive()
        need(identity(self.process.pid,self.uid,self.gid,self.argv,self.pins["executable_sha256"],self.proc_root)==self.initial,"PROCESS_CHANGED")
        need(self.measure()==self.pins,"PIN_DRIFT")
        self.alive();self.remaining()
    def send(self,row):
        raw=encode(row);need(len(raw)<=MAX_FRAME,"FRAME_LIMIT")
        self.alive();self.socket.settimeout(self.remaining())
        try:sent=self.socket.send(raw)
        except TimeoutError:raise RuntimeError("SESSION_EXPIRED") from None
        except OSError:raise RuntimeError("CHANNEL_LOST") from None
        need(sent==len(raw),"CHANNEL_LOST")
    def receive(self):
        self.alive()
        row=receive_authenticated(self.socket,self.process.pid,self.uid,self.gid,self.remaining())
        self.alive();self.remaining();return row
    def run(self,snapshot,*,grant=None,seal=None):
        need(not self.revoked,"SESSION_REVOKED")
        need(not self.used and self.pidfd is not None,"SESSION_CONSUMED")
        self.used=True
        try:
            need(type(snapshot) is bytes and 0<len(snapshot)<=MAX_SNAPSHOT and sha(snapshot)==self.pins["snapshot_sha256"],"SNAPSHOT_PIN")
            self.check()
            challenge=secrets.token_hex(32)
            self.send({"event":"CHALLENGE","session":self.session,"nonce":challenge,"start_sha256":self.pins["start_sha256"]})
            need(self.receive()=={"event":"REQUEST","session":self.session,"nonce":challenge,"start_sha256":self.pins["start_sha256"]},"SESSION_BINDING")
            self.check()
            if grant is not None:grant();self.check()
            seal_nonce=secrets.token_hex(32)
            self.send({"event":"GRANT","session":self.session,"nonce":seal_nonce,
                       "snapshot":base64.b64encode(snapshot).decode("ascii"),"snapshot_sha256":self.pins["snapshot_sha256"]})
            need(self.receive()=={"event":"ASSESS","session":self.session,"nonce":seal_nonce,
                                "assessment_sha256":self.pins["assessment_sha256"]},"ASSESSMENT_BINDING")
            self.check()
            sealed=None
            if seal is not None:
                checked=False
                def recheck():
                    nonlocal checked
                    need(not checked,"SESSION_SEAL_REUSED")
                    checked=True;self.check()
                    nonce=secrets.token_hex(32)
                    self.send({"event":"RECHECK","session":self.session,"nonce":nonce})
                    need(self.receive()=={"event":"RECHECKED","session":self.session,"nonce":nonce,
                                        "assessment_sha256":self.pins["assessment_sha256"]},"SESSION_RECHECK")
                    self.check()
                sealed=seal(self,recheck)
                need(checked,"SESSION_RECHECK_REQUIRED");self.check()
            # This is ONLY a trusted-supervisor candidate observation. No
            # transferable seal token, signer access, signature or admission.
            return {**FLAGS,"status":"INSTANCE_CANDIDATE_MATCH","session_id":self.session,
                    "start_sha256":self.pins["start_sha256"],"snapshot_sha256":self.pins["snapshot_sha256"],
                    "assessment_sha256":self.pins["assessment_sha256"],
                    **{k:self.pins[k] for k in ("reference_sha256","runtime_sha256","native_sha256")},**({"seal_result":sealed} if seal is not None else {})}
        finally:self.close()
    def revoke(self):
        self.revoked=True;self.close()
    def close(self):
        if self.pidfd is not None:os.close(self.pidfd);self.pidfd=None
        self.socket.close()
