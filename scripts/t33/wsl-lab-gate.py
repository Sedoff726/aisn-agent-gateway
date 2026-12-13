#!/usr/bin/env python3
"""AISN synthetic host feasibility probe, not production isolation qualification.
Run only on owner's WSL2 after explicit approval. No installation, repository
access, host networking changes, accounts, persistent services or real RPC.
"""
import errno
import grp
import json
import os
import pathlib
import pwd
import secrets
import select
import shutil
import signal
import socket
import stat
import subprocess
import sys
import tempfile
import time

VER = "0.2"
ENV = {"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "LANG": "C", "LC_ALL": "C",
       "HOME": "/", "PYTHONNOUSERSITE": "1"}
PY = "/usr/bin/python3"
CGROOT = pathlib.Path("/sys/fs/cgroup")
TIMEOUT = 25

def emit(tag, **fields):
    print(tag, json.dumps(fields, sort_keys=True), flush=True)

# Fixed lab subprocess protocol. Limits apply while bytes arrive, including
# stderr and partial lines, not after communicate() materializes the output.
ROLE_LIMIT=65536
OUTER_LIMIT=512*1024
class BoundedChannel:
    def __init__(self,p,stdout_limit=ROLE_LIMIT,stderr_limit=ROLE_LIMIT):
        self.p=p;self.out=bytearray();self.err=bytearray();self.total=[0,0]
        self.limits=(stdout_limit,stderr_limit);self.streams={}
        self.sent=0
        for i,stream in enumerate((p.stdout,p.stderr)):
            if stream is None:raise RuntimeError("bounded pipe required")
            fd=stream.fileno();os.set_blocking(fd,False);self.streams[fd]=i
        self.input=p.stdin
        if self.input is not None:os.set_blocking(self.input.fileno(),False)
    @staticmethod
    def remaining(end):
        left=end-time.monotonic()
        if left<=0:raise subprocess.TimeoutExpired("bounded lab channel",0)
        return left
    def pump(self,end,data=None,offset=0):
        writable=[self.input.fileno()] if data is not None and offset<len(data) else []
        r,w,_=select.select(list(self.streams),writable,[],self.remaining(end))
        if not r and not w:raise subprocess.TimeoutExpired("bounded lab channel",0)
        for fd in r:
            i=self.streams[fd]
            try:part=os.read(fd,min(4096,self.limits[i]-self.total[i]+1))
            except BlockingIOError:continue
            if not part:del self.streams[fd];continue
            self.total[i]+=len(part)
            if self.total[i]>self.limits[i]:raise RuntimeError(("stdout","stderr")[i]+" bound exceeded")
            (self.out if i==0 else self.err).extend(part)
        if w:
            try:offset+=os.write(w[0],data[offset:offset+4096])
            except BlockingIOError:pass
        self.remaining(end)
        return offset
    def line(self,end,limit=ROLE_LIMIT):
        while True:
            self.remaining(end)
            pos=self.out.find(b"\n")
            if pos>=0:
                if pos+1>limit:raise RuntimeError("line bound exceeded")
                row=bytes(self.out[:pos+1]);del self.out[:pos+1];return row
            if len(self.out)>=limit:raise RuntimeError("line bound exceeded")
            if 0 not in self.streams.values():raise RuntimeError("incomplete line or output EOF")
            self.pump(end)
    def send(self,data,end):
        if self.input is None or self.sent+len(data)>ROLE_LIMIT:raise RuntimeError("input bound exceeded")
        self.sent+=len(data);offset=0
        while offset<len(data):offset=self.pump(end,data,offset)
    def finish(self,end,data=None):
        if data is not None:self.send(data,end)
        if self.input is not None:self.input.close();self.input=None
        while self.streams:self.pump(end)
        self.p.wait(timeout=self.remaining(end))
        self.remaining(end)
        return bytes(self.out),bytes(self.err)
def channel(p,stdout_limit=ROLE_LIMIT,stderr_limit=ROLE_LIMIT):
    # Reuse the same counter/buffer across READY and terminal reads.
    if not hasattr(p,"_aisn_channel"):p._aisn_channel=BoundedChannel(p,stdout_limit,stderr_limit)
    return p._aisn_channel
def bounded_finish(p,timeout,data=None,stdout_limit=ROLE_LIMIT,stderr_limit=ROLE_LIMIT):
    out,err=channel(p,stdout_limit,stderr_limit).finish(time.monotonic()+timeout,data)
    if p.text_mode:return out.decode("utf-8","strict"),err.decode("utf-8","replace")
    return out,err
def abort_group(proc):
    # These are our own children launched with start_new_session=True.
    # Kill the group before reaping the leader on error, so pipe-holding
    # descendants cannot survive an incomplete read.
    try:os.killpg(proc.pid,signal.SIGKILL)
    except ProcessLookupError:pass
    proc.wait(timeout=5)
def bounded_run(args,*,timeout=8,check=False,input=None,preexec_fn=None):
    p=subprocess.Popen(args,cwd="/",env=ENV,stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                       stderr=subprocess.PIPE,text=True,start_new_session=True,close_fds=True,preexec_fn=preexec_fn)
    try:
        out,err=bounded_finish(p,timeout,None if input is None else input.encode())
    except BaseException:abort_group(p);raise
    finally:
        for stream in (p.stdin,p.stdout,p.stderr):
            if stream is not None:stream.close()
    r=subprocess.CompletedProcess(args,p.returncode,out,err)
    if check:r.check_returncode()
    return r
def cmd(*args, check=True, timeout=8):
    return bounded_run(args,check=check,timeout=timeout)

def ip_json(*args):
    return json.loads(cmd("ip", "-j", *args).stdout)

def route_snapshot():
    return {
        "links": sorted((x["ifindex"], x["ifname"]) for x in ip_json("link", "show")),
        "v4": ip_json("-4", "route", "show", "table", "all"),
        "v6": ip_json("-6", "route", "show", "table", "all"),
    }

def identity():
    # Select unused temporary numeric identities. No account DB writes.
    active = set()
    for p in pathlib.Path("/proc").glob("[0-9]*/status"):
        try:
            for line in p.read_text().splitlines():
                if line.startswith(("Uid:", "Gid:")):
                    active.update(map(int, line.split()[1:]))
        except (FileNotFoundError, ProcessLookupError, PermissionError):
            pass
    chosen = []
    while len(chosen) < 2:
        n = 200000 + secrets.randbelow(500000)
        if n in active or n in chosen: continue
        try: pwd.getpwuid(n); continue
        except KeyError: pass
        try: grp.getgrgid(n); continue
        except KeyError: pass
        chosen.append(n)
    return chosen

# Fixed synthetic x86_64 lab policy using distro libseccomp; not an arbitrary workload sandbox.
# Native ABI only; allow AF_UNIX/AF_INET creation, reject all other domains and io_uring.
FILTER = r"""
import ctypes, errno, os, socket
def install_lab_filter():
    if os.uname().machine != 'x86_64' or (socket.AF_UNIX, socket.AF_INET) != (1, 2):
        raise RuntimeError('unsupported lab ABI')
    class ArgCmp(ctypes.Structure):
        _fields_ = [('arg', ctypes.c_uint), ('op', ctypes.c_int),
                    ('datum_a', ctypes.c_uint64), ('datum_b', ctypes.c_uint64)]
    lib = ctypes.CDLL('libseccomp.so.2')
    lib.seccomp_init.argtypes = [ctypes.c_uint32]; lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_release.argtypes = [ctypes.c_void_p]; lib.seccomp_release.restype = None
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]; lib.seccomp_syscall_resolve_name.restype = ctypes.c_int
    lib.seccomp_rule_add_array.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint, ctypes.POINTER(ArgCmp)]
    lib.seccomp_rule_add_array.restype = ctypes.c_int
    lib.seccomp_load.argtypes = [ctypes.c_void_p]; lib.seccomp_load.restype = ctypes.c_int
    lib.seccomp_attr_set.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_uint32]; lib.seccomp_attr_set.restype = ctypes.c_int
    ctx = lib.seccomp_init(0x7fff0000) # SCMP_ACT_ALLOW
    if not ctx: raise RuntimeError('seccomp init failed')
    deny = 0x00050000 | errno.EPERM # SCMP_ACT_ERRNO
    def add(name, cmp=None):
        nr = lib.seccomp_syscall_resolve_name(name.encode())
        if nr < 0: raise RuntimeError('unsupported syscall '+name)
        rc = lib.seccomp_rule_add_array(ctx, deny, nr, 0 if cmp is None else 1,
                                       None if cmp is None else ctypes.byref(cmp))
        if rc: raise RuntimeError('seccomp rule failed '+name+': '+str(rc))
    try:
        # SCMP_FLTATR_ACT_BADARCH=2, SCMP_ACT_KILL_PROCESS. Refuse alternate ABI.
        if lib.seccomp_attr_set(ctx, 2, 0x80000000): raise RuntimeError('badarch policy failed')
        add('socket', ArgCmp(0, 2, 1, 0)) # SCMP_CMP_LT
        add('socket', ArgCmp(0, 6, 2, 0)) # SCMP_CMP_GT
        add('socketpair', ArgCmp(0, 1, 1, 0)) # SCMP_CMP_NE
        for n in ('io_uring_setup','io_uring_enter','io_uring_register','pidfd_getfd','setns','unshare','ptrace'):
            add(n)
        if lib.seccomp_load(ctx): raise RuntimeError('seccomp load failed')
    finally:
        lib.seccomp_release(ctx)
install_lab_filter()
"""

FIXTURE = r"""
import http.server, json, os, sys, socketserver
class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != '/fixture':
            self.send_error(404); return
        body=b'AISN-LAB-FIXTURE-v1'
        print(json.dumps({'observed_path':self.path,'uid':os.getuid()}),flush=True)
        self.send_response(200); self.send_header('Content-Length',str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def log_message(self,*a): pass
class LocalHTTPServer(http.server.HTTPServer):
    def server_bind(self):
        socketserver.TCPServer.server_bind(self)
        self.server_name='127.0.0.1'; self.server_port=self.server_address[1]
with LocalHTTPServer(('127.0.0.1',0),Handler) as s:
    print(s.server_port,flush=True)
    s.timeout=8
    s.handle_request()
    sys.stdin.read(1)  # keep fixture identity alive until the supervisor closes stdin
"""

WORKER = r"""
import os, sys, json, socket, http.client, errno, ctypes
port, fixture_pid, host_socket = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
def denied(op, allowed=(errno.EACCES,errno.EPERM,errno.ENOENT,errno.ENOTDIR)):
    try: op(); return False
    except OSError as e: return e.errno in allowed
def read_key():
    with open('/evidence/key','rb') as f: f.read(1)
def write_key():
    fd=os.open('/evidence/key',os.O_WRONLY); os.close(fd)
def connect_unix(p):
    with socket.socket(socket.AF_UNIX,socket.SOCK_STREAM) as s: s.connect(p)
def open_vsock():
    if not hasattr(socket,'AF_VSOCK'): raise OSError(errno.EAFNOSUPPORT,'unsupported')
    with socket.socket(socket.AF_VSOCK,socket.SOCK_STREAM): pass
def open_family(family):
    with socket.socket(family,socket.SOCK_DGRAM): pass
def io_uring_denied():
    # x86_64 syscall 425, no usable pointer or ring; expect explicit EPERM from filter.
    libc=ctypes.CDLL(None,use_errno=True); ctypes.set_errno(0)
    rc=libc.syscall(ctypes.c_long(425),ctypes.c_uint(1),ctypes.c_void_p(0))
    return rc == -1 and ctypes.get_errno()==errno.EPERM
def raw_packet():
    with socket.socket(socket.AF_PACKET,socket.SOCK_RAW): pass
def udp_route(host, family):
    # UDP connect tests route availability; no send/write occurs.
    with socket.socket(family,socket.SOCK_DGRAM) as s:
        s.connect((host,9))
def caps():
    keys=('CapInh','CapPrm','CapEff','CapBnd','CapAmb','NoNewPrivs')
    return {k:v.strip() for line in open('/proc/self/status')
            if ':' in line for k,v in [line.split(':',1)] if k in keys}
def fd_set():
    result=[]
    for n in os.listdir('/proc/self/fd'):
        try: os.readlink('/proc/self/fd/'+n); result.append(int(n))
        except FileNotFoundError: pass
    return sorted(result)
# No external send, no host/service credentials.
conn=http.client.HTTPConnection('127.0.0.1',port,timeout=3)
conn.request('GET','/fixture')
r=conn.getresponse(); body=r.read(128); conn.close()
checks={
 'fixture_http':r.status==200 and body==b'AISN-LAB-FIXTURE-v1',
 'key_read_denied':denied(read_key),
 'key_write_denied':denied(write_key),
 'fixture_signal_denied':denied(lambda:os.kill(fixture_pid,0),(errno.EPERM,)),
 'host_synthetic_socket_denied':denied(lambda:connect_unix(host_socket)),
 'no_windows_paths':all(not os.path.exists(p) for p in ('/mnt/c','/run/WSL','/init','/home')),
 'no_wsl_interop_env':'WSL_INTEROP' not in os.environ,
 'vsock_creation_denied':denied(open_vsock,(errno.EPERM,errno.EACCES,errno.EAFNOSUPPORT,errno.EPROTONOSUPPORT,errno.ENODEV)),
 'netlink_creation_denied':denied(lambda:open_family(socket.AF_NETLINK),(errno.EPERM,)),
 'ipv6_creation_denied':denied(lambda:open_family(socket.AF_INET6),(errno.EPERM,)),
 'io_uring_setup_denied':io_uring_denied(),
 'raw_packet_denied':denied(raw_packet,(errno.EPERM,errno.EACCES,errno.EAFNOSUPPORT)),
 'ipv4_route_denied':denied(lambda:udp_route('192.0.2.1',socket.AF_INET),(errno.ENETUNREACH,errno.EHOSTUNREACH,errno.EACCES,errno.EPERM)),
 'ipv6_route_denied':denied(lambda:udp_route('2001:db8::1',socket.AF_INET6),(errno.ENETUNREACH,errno.EHOSTUNREACH,errno.EACCES,errno.EPERM,errno.EAFNOSUPPORT,errno.EADDRNOTAVAIL)),
}
c=caps()
checks['capabilities_zero']=all(c.get(k,'?').strip('0')=='' for k in ('CapInh','CapPrm','CapEff','CapBnd','CapAmb'))
checks['no_new_privs']=c.get('NoNewPrivs')=='1'
checks['supplementary_groups_empty']=not os.getgroups()
checks['fds_only_stdio']=fd_set()==[0,1,2]
print(json.dumps({'uid':os.getuid(),'gid':os.getgid(),'checks':checks,'caps':c}),flush=True)
"""

def role(uid, code, *args):
    return ["/usr/bin/setpriv", "--reuid", str(uid), "--regid", str(uid),
            "--clear-groups", "--inh-caps=-all", "--ambient-caps=-all",
            "--bounding-set=-all", "--no-new-privs",
            PY, "-I", "-S", "-c", FILTER + "\n" + code, *map(str,args)]

def bind_ro(src, dst):
    dst.mkdir(parents=True, exist_ok=True)
    cmd("mount", "--bind", src, str(dst))
    cmd("mount", "-o", "remount,bind,ro,nosuid,nodev", str(dst))

def inner(work, fixture_uid, worker_uid, host_net, host_mount):
    # Invoked via unshare; MUST confirm we are isolated before mutating lo or mounting.
    if (os.getpid() != 1 or os.readlink("/proc/self/ns/net") == host_net
            or os.readlink("/proc/self/ns/mnt") == host_mount):
        raise RuntimeError("namespace/PID isolation not established")
    cmd("mount", "--make-rprivate", "/")
    cmd("ip", "link", "set", "lo", "up")
    snapshot = route_snapshot()
    links = [x[1] for x in snapshot["links"]]
    if links != ["lo"] or any(
        x.get("dst") == "default" or x.get("dev") not in (None,"lo")
        for x in snapshot["v4"]+snapshot["v6"]):
        raise RuntimeError("unexpected interface or route; no probe issued")
    root = pathlib.Path(work)/"cell"
    root.mkdir(mode=0o755)
    for p in ("/usr/bin","/usr/lib","/usr/lib64"):
        if pathlib.Path(p).is_dir(): bind_ro(p, root/p.lstrip("/"))
    for link,target in (("bin","usr/bin"),("lib","usr/lib"),("lib64","usr/lib64")):
        (root/link).symlink_to(target)
    (root/"proc").mkdir()
    cmd("mount", "-t", "proc", "-o", "nosuid,nodev,noexec", "proc", str(root/"proc"))
    (root/"evidence").mkdir(mode=0o700)
    key = root/"evidence"/"key"
    key.write_bytes(b"SYNTHETIC-KEY-NOT-A-SECRET\n")
    key.chmod(0o600)
    os.chdir(root); os.chroot("."); os.chdir("/")
    # No /dev, /etc, /run, /mnt, /home or actual host IPC in cell.
    fixture = subprocess.Popen(role(fixture_uid,FIXTURE), cwd="/", env=ENV,
                               stdin=subprocess.PIPE,stdout=subprocess.PIPE,
                               stderr=subprocess.PIPE,text=True,close_fds=True,start_new_session=True)
    try:
        line=channel(fixture).line(time.monotonic()+5,4096).strip()
        if not line.isdigit(): raise RuntimeError("fixture startup failed")
        result=bounded_run(role(worker_uid,WORKER,int(line),fixture.pid,work+"/host.sock"),input="",timeout=8)
        if result.returncode: raise RuntimeError("worker failed: "+result.stderr[-600:])
        observed=json.loads(result.stdout)
        rest,err=bounded_finish(fixture,5)
        if fixture.returncode != 0: raise RuntimeError("fixture failed: "+err[-500:])
        receipt = json.loads(rest)
        checks=observed["checks"]
        l1 = checks["fixture_http"] and receipt=={"observed_path":"/fixture","uid":fixture_uid}
        l2 = observed["uid"]==worker_uid and observed["gid"]==worker_uid and all(
            ok for k,ok in checks.items() if k not in ("fixture_http","ipv4_route_denied","ipv6_route_denied"))
        l3 = checks["ipv4_route_denied"] and checks["ipv6_route_denied"] and l2
        emit("L1",status="PASS" if l1 else "FAIL",interfaces=links,receipt=receipt)
        emit("L2",status="PROBE_PASS" if l2 else "BLOCKED",**observed)
        emit("L3",status="PROBE_PASS" if l3 else "BLOCKED",route_probe_only=True)
        return 0 if all((l1,l2,l3)) else 2
    finally:
        if fixture.returncode is None:abort_group(fixture)

def write(p, value):
    p.write_text(str(value)+"\n")

def cg_preflight(work):
    if not (CGROOT/"cgroup.controllers").is_file(): return None,"no cgroup v2"
    enabled = set((CGROOT/"cgroup.subtree_control").read_text().split())
    if not {"cpu","memory","pids"} <= enabled:
        return None,"required parent subtree controllers not enabled; parent policy untouched"
    cg = CGROOT / ("aisn-lab-"+pathlib.Path(work).name.rsplit("-",1)[-1])
    cg.mkdir(mode=0o755)
    try:
        for name,value in (("cpu.max","50000 100000"),("memory.max","134217728"),("pids.max","16")):
            write(cg/name,value)
            if (cg/name).read_text().strip()!=value: raise RuntimeError(name+" readback mismatch")
        if not (cg/"cgroup.kill").is_file(): raise RuntimeError("cgroup.kill unavailable")
    except Exception:
        cg.rmdir()
        raise
    return cg,None

def start(args,cg=None):
    def attach():
        if cg is not None: write(cg/"cgroup.procs",os.getpid())
    return subprocess.Popen(args,cwd="/",env=ENV,stdin=subprocess.PIPE,
                            stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                            text=True,start_new_session=True,close_fds=True,
                            preexec_fn=attach if cg is not None else None)

def stop_owned(proc,cg=None):
    if proc.returncode is None:
        if cg is not None:
            write(cg/"cgroup.kill",1);proc.wait(timeout=5)
        else:abort_group(proc)

def cg_probe(cg):
    # A finite trusted two-process workload; no stress/fork bomb.
    code="import subprocess,sys,time; p=subprocess.Popen([sys.executable,'-I','-c','import time; time.sleep(20)']); print(p.pid,flush=True); time.sleep(20)"
    proc=start([PY,"-I","-S","-c",code],cg)
    try:
        child=int(channel(proc).line(time.monotonic()+5,4096).strip())
        pids=set(map(int,(cg/"cgroup.procs").read_text().split()))
        if {proc.pid,child} != pids: raise RuntimeError("unexpected cgroup membership")
        write(cg/"cgroup.kill",1)
        proc.wait(timeout=5)
        deadline=time.monotonic()+3
        while time.monotonic()<deadline and "populated 0" not in (cg/"cgroup.events").read_text():
            time.sleep(.05)
        empty="populated 0" in (cg/"cgroup.events").read_text()
        emit("L4",status="PROBE_PASS" if empty else "FAIL",limits_readback={
            k:(cg/k).read_text().strip() for k in ("cpu.max","memory.max","pids.max")},
            descendants=2,populated_zero=empty,resource_stress_test=False)
        return empty
    finally:
        stop_owned(proc,cg)

def filter_self_test():
    # Only the child is filtered; no root, no actual connection or packet transmission.
    probe = r"""
import json, socket, errno, ctypes
def denied(family):
    try:
        with socket.socket(family,socket.SOCK_STREAM): pass
        return False
    except OSError as e: return e.errno == errno.EPERM
def allowed(family):
    try:
        with socket.socket(family,socket.SOCK_STREAM): pass
        return True
    except OSError: return False
checks = {'inet_allowed':allowed(socket.AF_INET),'unix_allowed':allowed(socket.AF_UNIX)}
checks.update({str(f):denied(f) for f in (socket.AF_INET6,socket.AF_NETLINK,socket.AF_PACKET,40)})
libc=ctypes.CDLL(None,use_errno=True); ctypes.set_errno(0)
checks['io_uring']=libc.syscall(ctypes.c_long(425),ctypes.c_uint(1),ctypes.c_void_p(0))==-1 and ctypes.get_errno()==errno.EPERM
print(json.dumps(checks))
raise SystemExit(0 if all(checks.values()) else 2)
"""
    try:
        result=cmd(PY,"-I","-S","-c",FILTER+"\n"+probe,check=False)
        emit("FILTER_SELF_TEST",status="PASS" if result.returncode==0 else "BLOCKED",
             code=result.returncode,output=result.stdout.strip(),stderr=result.stderr[-600:])
        return 0 if result.returncode==0 else 2
    except Exception as e:
        emit("FILTER_SELF_TEST",status="BLOCKED",reason=type(e).__name__)
        return 2

def main():
    if sys.argv[1:]==["--filter-self-test"]:
        return filter_self_test()
    if len(sys.argv)>1 and sys.argv[1]=="--inner":
        if len(sys.argv)!=7 or os.geteuid()!=0: raise SystemExit("invalid inner invocation")
        return inner(sys.argv[2],int(sys.argv[3]),int(sys.argv[4]),sys.argv[5],sys.argv[6])
    if len(sys.argv)>1 and sys.argv[1]=="--check":
        import ctypes
        try: ctypes.CDLL("libseccomp.so.2"); seccomp=True
        except OSError: seccomp=False
        emit("STATIC_CHECK",version=VER,libseccomp=seccomp,python=sys.version.split()[0],wsl="microsoft" in os.uname().release.lower(),
             tools={x:bool(shutil.which(x,path=ENV["PATH"])) for x in ("unshare","ip","mount","setpriv")})
        return 0
    if len(sys.argv)!=1 or os.geteuid()!=0 or "microsoft" not in os.uname().release.lower():
        raise SystemExit("STOP: run on owner WSL2 only, with explicitly authorized sudo; --check is read-only")
    if os.uname().machine != "x86_64": raise SystemExit("STOP: unsupported lab ABI")
    if filter_self_test(): raise SystemExit("STOP: filter self-test blocked")
    for x in ("unshare","ip","mount","setpriv"):
        if not shutil.which(x,path=ENV["PATH"]): raise SystemExit("STOP: missing "+x)
    def interrupt(*_): raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt)
    signal.signal(signal.SIGHUP,interrupt)
    host_net=os.readlink("/proc/self/ns/net")
    host_mount=os.readlink("/proc/self/ns/mnt")
    before=route_snapshot()
    uid1,uid2=identity()
    work=tempfile.mkdtemp(prefix="aisn-lab-",dir="/tmp")
    cg=None; s=None; proc=None; l4=False; cell_rc=99; cleanup_ok=False
    expected_cg=CGROOT / ("aisn-lab-"+pathlib.Path(work).name.rsplit("-",1)[-1])
    emit("LAB_START",version=VER,work=work,roles=[uid1,uid2],host_kernel=os.uname().release)
    try:
        try: cg,why=cg_preflight(work)
        except Exception as e: cg,why=None,str(e)
        if cg is None: emit("L4",status="BLOCKED",reason=why)
        # synthetic host-only UNIX socket; no service traffic or listening external network
        s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        s.bind(work+"/host.sock"); s.listen(1)
        script=pathlib.Path(work)/"lab.py"
        shutil.copyfile(pathlib.Path(__file__).resolve(),script)
        script.chmod(0o400)
        proc=start(["unshare","--mount","--net","--pid","--fork","--kill-child=SIGKILL",
                    "--propagation","private",PY,"-I","-S",str(script),"--inner",
                    work,str(uid1),str(uid2),host_net,host_mount],cg)
        try:
            out,err=bounded_finish(proc,TIMEOUT,stdout_limit=OUTER_LIMIT)
            print(out,end="",flush=True)
            if err: emit("CELL_STDERR",message=err[-1500:])
            cell_rc=proc.returncode
            emit("CELL_EXIT",code=cell_rc)
        except subprocess.TimeoutExpired:
            emit("CELL_EXIT",status="TIMEOUT")
            stop_owned(proc,cg)
        if cg is not None:
            if "populated 0" not in (cg/"cgroup.events").read_text():
                write(cg/"cgroup.kill",1)
            l4=cg_probe(cg)
    except Exception as e:
        emit("LAB_ERROR",error=type(e).__name__,detail=str(e))
    finally:
        try:
            if proc is not None: stop_owned(proc,cg)
            if cg is not None:
                if "populated 0" not in (cg/"cgroup.events").read_text():
                    write(cg/"cgroup.kill",1)
                deadline=time.monotonic()+5
                while time.monotonic()<deadline and "populated 0" not in (cg/"cgroup.events").read_text():
                    time.sleep(.05)
                cg.rmdir()
            if s is not None: s.close()
            # child mounts are private; fail closed if anything appears mounted in host.
            mounted=[line for line in pathlib.Path("/proc/self/mountinfo").read_text().splitlines()
                     if line.split()[4]==work or line.split()[4].startswith(work+"/")]
            if mounted: raise RuntimeError("host mount detected; retained workspace for manual review")
            shutil.rmtree(work)
            cleanup_ok=(not os.path.exists(work) and not expected_cg.exists())
        except Exception as e:
            emit("CLEANUP_ERROR",detail=str(e),workspace=work,cgroup=str(cg))
        routes_unchanged=after_ok=False
        try:
            routes_unchanged=route_snapshot()==before
            after_ok=True
        except Exception as e: emit("ROUTE_READBACK_ERROR",detail=str(e))
        emit("L5",status="PROBE_PASS" if cleanup_ok and routes_unchanged and after_ok else "BLOCKED",
             cleanup_ok=cleanup_ok,host_routes_unchanged=routes_unchanged)
    # This is preliminary feasibility only, never full Q01–Q14.
    ok=cell_rc==0 and l4 and cleanup_ok and routes_unchanged
    emit("LAB_GATE",status="PRELIMINARY_PROBES_PASS" if ok else "BLOCKED_OR_INCOMPLETE",
         full_qualification="NOT_RUN",actual_limits_stress="NOT_RUN",production_operations=0)
    return 0 if ok else 2

if __name__=="__main__":
    sys.exit(main())
