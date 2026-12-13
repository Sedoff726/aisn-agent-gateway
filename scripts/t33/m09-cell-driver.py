#!/usr/bin/env python3
"""M09 fixed isolated-cell driver candidate. Execution locked pending review.
Only --check and unsigned offline --capture-runtime are available. No host policy changes.
"""
import json
import base64
import os
import pathlib
import re
import runpy
import secrets
import selectors
import select
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

HERE=pathlib.Path(__file__).resolve().parent
S=runpy.run_path(str(HERE/"m09-runtime-supervisor.py"))
A=S["A"];B=A["B2"]
F=runpy.run_path(str(HERE/"wsl-rootfs-gate.py"))
R=runpy.run_path(str(HERE/"resource-gate.py"))
C=runpy.run_path(str(HERE/"m09-runtime-closure.py"))
N=runpy.run_path(str(HERE/"m09-native-closure.py"))
Q=runpy.run_path(str(HERE/"m09-owner-bootstrap.py"))
E=runpy.run_path(str(HERE/"m09-evidence-capsule.py"))
I=runpy.run_path(str(HERE/"m09-instance-admission.py"))
O=runpy.run_path(str(HERE/"m09-cell-observation.py"))
require=A["require"]
FLAGS={**S["FLAGS"],"runtime_admission":"DENIED","host_policy_changes":0,"production_operations":0}
# Independent review must change this source gate in a separately accepted patch.
EXECUTION_ENABLED=False
LIMITS={"cpu.max":"100000 100000","memory.max":str(768*1024*1024),
        "memory.swap.max":"0","memory.oom.group":"1","pids.max":"64"}
WORK_BYTES=192*1024*1024
DRIVER_FILES=Q["DRIVER_FILES"]
FAULTS={"fault-endpoint-kill":("ENDPOINT_UNAVAILABLE","FORCED_KILL"),
        "fault-fence-stall":("FENCE_TIMEOUT","DEADLINE"),
        "fault-fence-overflow":("ENDPOINT_UNAVAILABLE","STDOUT_LIMIT")}
SCENARIOS={"normal":("--endpoint",None,None,None),"resource":("--endpoint",None,None,None),"wrong-genesis":("--endpoint-wrong-genesis",1,"NETWORK_MISMATCH","FAIL"),
           "wrong-owner":("--endpoint-wrong-owner",2,"RESULT_MISMATCH","FAIL"),
           "duplicate-json":("--endpoint-duplicate-json",2,"MALFORMED_INPUT","UNKNOWN"),
           "fault-endpoint-kill":("--endpoint",None,None,None),
           "fault-fence-stall":("--endpoint-fault-stall",None,None,None),
           "fault-fence-overflow":("--endpoint-fault-overflow",None,None,None)}

def scenario_spec(scenario):
    require(type(scenario) is str and scenario in SCENARIOS,"fixed cell scenario")
    return SCENARIOS[scenario]

def negative_exit(scenario):
    _,count,_,_=scenario_spec(scenario)
    require(count is not None,"negative scenario required")
    # Holder expects five anchors. With wrong genesis only three arrive;
    # after a second bad response the holder has all five and exits zero.
    return ({"capture_prefix","hold_prefix"},"PREFIX_PAIR_UNAVAILABLE") if count==1 else ({"capture_prefix"},"CAPTURE_INCOMPLETE")

def combined_draft(node):
    app=C["capture"](A,HERE,DRIVER_FILES,node)["candidate"]
    native=N["capture"](node)["candidate"]
    c={"profile":Q["PROFILE"],"application":app,"native":native}
    validate_combined(c)
    return {"format":Q["DRAFT"],"candidate":c,"candidate_sha256":Q["sha"](Q["canonical"](c))}

def validate_combined(c):
    require(type(c) is dict and set(c)=={"profile","application","native"} and c["profile"]==Q["PROFILE"],
            "combined candidate identity")
    app=c["application"];native=c["native"]
    ar={"format":C["APPROVED"],"candidate":app,"candidate_sha256":A["sha"](A["canonical"](app))}
    C["validate_reference"](A,DRIVER_FILES,ar)
    pin=N["validate"](native)
    require(native["node"]["path"]==app["node_path"] and
            all(native["node"][k]==app["runtime"]["node"][k] for k in ("sha256","bytes")),
            "application/native Node identity mismatch")
    return ar,native,pin

def owner_reference():
    # Signature is verified against the independent root-held key and digest.
    row=Q["load_signed"]()
    return row,validate_combined(row["candidate"])

def native_host_cmd(tool,*args):
    require(tool in ("mount","ip"),"fixed M09 host tool")
    return subprocess.run([N["TOOL_PATHS"][tool],*(("--internal-only",) if tool=="mount" else ()),*args],cwd="/",env=B["ENV"],
                          capture_output=True,text=True,timeout=8,check=True)

def native_routes():
    def ip(*args):return json.loads(native_host_cmd("ip","-j",*args).stdout)
    return {"links":sorted((x["ifindex"],x["ifname"]) for x in ip("link","show")),
            "v4":ip("-4","route","show","table","all"),"v6":ip("-6","route","show","table","all")}

def native_bind_ro(src,dst):
    dst.mkdir(parents=True,exist_ok=True)
    native_host_cmd("mount","--bind",str(src),str(dst))
    native_host_cmd("mount","-o","remount,bind,ro,nosuid,nodev",str(dst))

def execution_gate():
    require(EXECUTION_ENABLED and C["NATIVE_CLOSURE_IMPLEMENTED"],
            "independent review and native closure required; execution locked")

def leaf_path(leaf):
    p=pathlib.Path(leaf)
    require(p.parent==R["PARENT"] and re.fullmatch(r"m09-[0-9a-f]{16}",p.name) is not None
            and p.resolve(strict=True)==p and p.is_dir() and p.stat().st_uid==0
            and not p.stat().st_mode&0o022 and p.parent.stat().st_uid==0
            and not p.parent.stat().st_mode&0o022,"owned leaf")
    return p

def write_leaf(leaf,name,value):
    p=leaf_path(leaf)
    require(name in {*LIMITS,"cgroup.procs","cgroup.kill"},"leaf operation")
    (p/name).write_text(str(value)+"\n",encoding="ascii")

def leaf_ready(leaf):
    p=leaf_path(leaf)
    require(all(R["read"](p/k)==v for k,v in LIMITS.items()) and
            (p/"cgroup.kill").is_file() and (p/"io.stat").is_file()
            and R["read"](p/"cgroup.type")=="domain" and not any(x.is_dir() for x in p.iterdir()),"leaf readback")
    return p

def create_leaf():
    execution_gate()
    require(os.geteuid()==0 and R["inventory"](R["ROOT"],R["PARENT"])["status"]=="CANDIDATE_ONLY",
            "dedicated parent unavailable")
    require(R["mount_ok"](pathlib.Path("/proc/self/mountinfo").read_text().splitlines()),"cgroup mount")
    s=R["PARENT"].lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,"parent owner")
    # Conservative headroom; never alter parent controllers or limits.
    mem=next(int(l.split()[1])*1024 for l in pathlib.Path("/proc/meminfo").read_text().splitlines() if l.startswith("MemAvailable:"))
    require(mem>=1024*1024*1024,"host memory headroom")
    for base in (R["ROOT"],R["PARENT"]):
        for limit,current,minimum in (("memory.max","memory.current",1024*1024*1024),("pids.max","pids.current",80)):
            if (base/limit).is_file() and R["read"](base/limit)!="max":
                require(int(R["read"](base/limit))-int(R["read"](base/current))>=minimum,"parent capacity")
    p=R["PARENT"]/("m09-"+secrets.token_hex(8));p.mkdir(mode=0o700)
    try:
        for k,v in LIMITS.items():write_leaf(p,k,v)
        require(R["wait_empty"](p),"fresh leaf populated")
        return leaf_ready(p)
    except BaseException:
        p.rmdir();raise

def cleanup_leaf(leaf):
    p=leaf_path(leaf)
    def empty():
        return R["wait_empty"](p) and R["read"](p/"pids.current")=="0"
    if not empty():write_leaf(p,"cgroup.kill",1)
    require(empty(),"leaf not empty; retained")
    p.rmdir()
    require(not p.exists(),"leaf cleanup")

def validate_cell_mounts(records,root,runtime):
    expected={str(root):("tmpfs",{"ro","nosuid","nodev","noexec"}),
              str(root/"work"):("tmpfs",{"rw","nosuid","nodev","noexec"}),
              str(root/"proc"):("proc",{"ro","nosuid","nodev","noexec"})}
    for path in runtime:expected[str(root/path.lstrip("/"))]=(None,{"ro","nosuid","nodev"})
    actual={p for p in records if p==str(root) or p.startswith(str(root)+"/")}
    return actual==set(expected) and all((fs is None or records[p][0]==fs) and flags<=records[p][1]
                                         for p,(fs,flags) in expected.items()) and all("noexec" not in records[str(root/path.lstrip("/"))][1] for path in runtime)

def namespace_guard(host):
    require(os.geteuid()==0 and os.getpid()==1 and F["ns_distinct"](host,F["ns_ids"]()),"separate namespaces required")

def setup_cell(work,host,native_candidate=None,native_pin=None):
    # No broad distro bind; exact signed native inventory required.
    require(native_candidate is not None and A["hexpin"](native_pin),"independent native reference required")
    N["verify_staged"](work/"native",native_candidate,native_pin)
    namespace_guard(host)
    native_host_cmd("mount","--make-rprivate","/")
    native_host_cmd("ip","link","set","lo","up")
    routes=native_routes()
    require([x[1] for x in routes["links"]]==["lo"] and not any(
        x.get("dst")=="default" or x.get("dev") not in (None,"lo") for x in routes["v4"]+routes["v6"]),"network isolation")
    root=work/"cell";root.mkdir(mode=0o755)
    native_host_cmd("mount","-t","tmpfs","-o","size=16m,mode=0755,nosuid,nodev,noexec","tmpfs",str(root))
    runtime=[]
    native_bind_ro(work/"native"/"usr",root/"usr");runtime.append("/usr")
    N["verify_mounted_usr"](root/"usr",native_candidate,native_pin)
    native_bind_ro(work/"runtime",root/"runtime");runtime.append("/runtime")
    for name in ("bin","lib","lib64"):(root/name).symlink_to("usr/"+name)
    for name in ("work","proc"):(root/name).mkdir()
    native_host_cmd("mount","-t","proc","-o","ro,nosuid,nodev,noexec,hidepid=2","proc",str(root/"proc"))
    native_host_cmd("mount","-t","tmpfs","-o",f"size={WORK_BYTES},nr_inodes=4096,mode=0755,nosuid,nodev,noexec","tmpfs",str(root/"work"))
    native_host_cmd("mount","-o","remount,ro,nosuid,nodev,noexec",str(root))
    require(validate_cell_mounts(F["mount_records"](pathlib.Path("/proc/self/mountinfo").read_text().splitlines()),root,runtime),"cell mount readback")
    return root

# Executed after setpriv and M05 seccomp, immediately before fixed Node exec.
GUARD=r"""
import errno,json,os,sys
uid=int(sys.argv[1]); allowed=json.loads(sys.argv[2]); denied=json.loads(sys.argv[3])
s={}
for line in open('/proc/self/status'):
 if ':' in line:
  k,v=line.split(':',1);s[k]=v.strip()
assert os.getuid()==os.geteuid()==os.getgid()==os.getegid()==uid and not os.getgroups()
assert s.get('NoNewPrivs')=='1' and s.get('Seccomp')=='2'
assert all(s.get(k,'?').strip('0')=='' for k in ('CapInh','CapPrm','CapEff','CapBnd','CapAmb'))
fds=[]
for n in os.listdir('/proc/self/fd'):
 try:os.readlink('/proc/self/fd/'+n);fds.append(int(n))
 except FileNotFoundError:pass
assert sorted(fds)==sorted(allowed)
assert all(not os.path.lexists(p) for p in ('/home','/root','/mnt','/run','/sys','/dev','/etc','/tmp'))
for path in ('/','/usr','/runtime','/proc'):
 assert os.statvfs(path).f_flag & os.ST_RDONLY
v=os.statvfs('/work')
assert all(v.f_flag & getattr(os,n) for n in ('ST_NOEXEC','ST_NOSUID','ST_NODEV'))
for p in denied:
 try:os.listdir(p)
 except OSError as e:assert e.errno in (errno.EACCES,errno.EPERM)
 else:raise RuntimeError('foreign role directory accessible')
os.execve(sys.argv[4],sys.argv[4:],{'TZ':'UTC'})
"""

def guarded_args(phase,uid,fds,denied,script,mode=None):
    cmd=["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),"--clear-groups",
         "--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
         B["PY"],"-I","-S","-B","-c",A["fixed_role_filter"]("capture" if phase=="endpoint" else phase)+"\n"+GUARD,
         str(uid),json.dumps([0,1,2,*fds]),json.dumps(denied),"/runtime/node",script]
    return cmd+([mode] if mode else [])

def enter_cell(root,leaf):
    # Trusted preexec: cgroup membership before chroot and any workload exec.
    write_leaf(leaf,"cgroup.procs",os.getpid())
    require(str(os.getpid()) in R["words"](leaf/"cgroup.procs"),"cgroup membership")
    os.chdir(root);os.chroot(".");os.chdir("/")

class CellBackend(S["MeasuredBackend"]):
    def __init__(self,cell,leaf,endpoint_pid,*args,native_candidate=None,native_pin=None,endpoint_io=None,retain_prefix=None,reference_pin=None,scenario="normal"):
        scenario_spec(scenario);self.scenario=scenario;self.negative_role_exit=False;self.fault_record=None;self.fault_prefix=None
        super().__init__(*args);self.cell=cell;self.leaf=leaf;self.endpoint_pid=endpoint_pid
        self.native_candidate=native_candidate;self.native_pin=native_pin
        self.reference_pin=reference_pin;self.final_pins=None;self.final_head=None;self.instance_receipt=None
        self.retain_prefix=retain_prefix;self.endpoint_io=endpoint_io;self.observed=None;self.fenced=False;self.fence_receipt=None;self.finalized=False
    def quiescent(self):
        require(R["words"](self.leaf/"cgroup.procs")==(set() if self.fenced else {str(self.endpoint_pid)}),"unexpected surviving process")
    def quiescent_after_fault(self):
        require(R["wait_empty"](self.leaf) and not R["words"](self.leaf/"cgroup.procs"),"fault leaf still populated")
    def paired(self,end):
        self.quiescent()
        try:out=super().paired(end)
        except S["RoleExitFailure"] as e:
            self.quiescent()
            self.negative_role_exit=self.scenario!="normal" and self.scenario not in FAULTS and e.phases==negative_exit(self.scenario)[0]
            raise
        self.quiescent();return out
    def finalize(self,end,fence):
        require(self.scenario=="normal" and self.fenced and self.observed is not None and self.fence_receipt==fence,"missing fence or negative scenario")
        self.quiescent();out=super().finalize(end,fence);self.quiescent();return out
    def single(self,phase,end,checkpoint=None):
        require(self.scenario=="normal" and self.finalized,"finalized positive audit required")
        self.quiescent()
        if phase=="sign":
            try:out=self.instance_sign(end)
            except Exception as e:
                code={"SESSION_EXPIRED":"INSTANCE_EXPIRED","CHANNEL_PEER_MISMATCH":"INSTANCE_PEER_MISMATCH",
                      "PIN_DRIFT":"INSTANCE_PIN_DRIFT","ASSESSMENT_BINDING":"INSTANCE_ASSESSMENT_MISMATCH",
                      "SESSION_RECHECK":"INSTANCE_ASSESSMENT_MISMATCH","CHANNEL_LOST":"INSTANCE_CHANNEL_LOST"}.get(str(e),"INSTANCE_ADMISSION_DENIED")
                raise S["FenceFailure"](code) from e
        else:out=super().single(phase,end,checkpoint)
        self.quiescent();return out
    def fence_and_compare(self,end,head,result_pin):
        fail=S["FenceFailure"]
        if self.scenario!="normal" and self.scenario not in FAULTS:raise fail("FENCE_MISMATCH")
        if self.endpoint_io is None or self.fenced:raise fail("FENCE_UNAVAILABLE")
        self.quiescent()
        if self.retain_prefix is not None:self.retain_prefix()
        if self.scenario in FAULTS:
            # At this boundary _pipeline has validated both prefix roles and
            # their shared head. Never allow a fault scenario to finalize.
            require(self.retain_prefix is not None,"fault custody unavailable")
            self.fault_prefix={"head":head,"prefix_result_sha256":result_pin}
            self.fault_record=observe_fence_fault(self.scenario,self.endpoint_io,end)
            self.quiescent_after_fault()
            raise fail(FAULTS[self.scenario][0])
        deadline=min(end,time.monotonic()+5)
        try:
            out,_=self.endpoint_io.finish(deadline,b"{}")
            observed=S["strict_row"](out)
        except Exception as e:
            if time.monotonic()>=deadline:raise fail("FENCE_TIMEOUT") from e
            raise fail("ENDPOINT_UNAVAILABLE") from e
        if observed.get("event")!="DONE":raise fail("ENDPOINT_UNAVAILABLE")
        # A DONE frame alone is insufficient: child reaped and no leaf members.
        if R["words"](self.leaf/"cgroup.procs"):raise fail("ENDPOINT_PENDING")
        if observed.get("pending_at_fence") is not False:raise fail("ENDPOINT_PENDING")
        if observed.get("attempts")!=2 or observed.get("denied")!=0:raise fail("ENDPOINT_LATE")
        if observed.get("accepted")!=2:raise fail("ENDPOINT_MISMATCH")
        self.fenced=True;self.observed=observed
        audit=self.cell/"work"/"fence";audit.mkdir(mode=0o700)
        pins={}
        for src,dst,inv,key,code in (("capture-db","db",A["DB"],"sign-db","CAPTURE_UNAVAILABLE"),
            ("holder","holder",A["PREFIX_HISTORY"],"sign-hold","HOLDER_UNAVAILABLE")):
            d=audit/dst;d.mkdir(mode=0o700)
            try:pins[key]=A["copy_closed_group"](self.root/src,d,self.ids[A["DIRECTORIES"][src]],0,inv)
            except Exception as e:raise fail(code) from e
        try:
            proof=fixture_call(self.cell,self.leaf,"--fence",{"handoff":self.handoff,
                "head":head,"result_sha256":result_pin,"observed":observed},
                self.runtime_pin,self.native_candidate,self.native_pin,end=end)
        except Exception as e:
            if time.monotonic()>=end:raise fail("FENCE_TIMEOUT") from e
            raise fail("FENCE_MISMATCH") from e
        if type(proof) is not dict or not A["hexpin"](proof.get("fence_sha256")) or proof!={"event":"FENCE","head":head,"result_sha256":result_pin,
                   "fence_sha256":proof["fence_sha256"],"endpoint_capture":"EXACT_BYTE_MATCH"}:raise fail("FENCE_MISMATCH")
        self.quiescent()
        self.fence_receipt={"head":head,"result_sha256":result_pin,"fence_sha256":proof["fence_sha256"]}
        return {"status":"FENCE_DRAIN_MATCH",**self.fence_receipt,"prefix_pins":pins}
    def verify_finalized(self,end,head,fence):
        fail=S["FenceFailure"]
        require(self.fence_receipt==fence and not self.finalized,"missing or repeated finalization audit")
        self.quiescent()
        audit=self.cell/"work"/"finalized";audit.mkdir(mode=0o700)
        pins={}
        for src,dst,inv,key,code in (("capture-db","db",A["DB"],"sign-db","FINALIZE_UNAVAILABLE"),
            ("holder","holder",A["HISTORY"],"sign-hold","HOLDER_UNAVAILABLE")):
            d=audit/dst;d.mkdir(mode=0o700)
            try:pins[key]=A["copy_closed_group"](self.root/src,d,self.ids[A["DIRECTORIES"][src]],0,inv)
            except Exception as e:raise fail(code) from e
        try:
            proof=fixture_call(self.cell,self.leaf,"--finalized",{"handoff":self.handoff,
                "head":head,"fence":fence,"observed":self.observed},
                self.runtime_pin,self.native_candidate,self.native_pin,end=end)
        except Exception as e:raise fail("FINALIZE_MISMATCH") from e
        if proof!={"event":"FINALIZED","head":head,"result_sha256":fence["result_sha256"],
                   "fence_sha256":fence["fence_sha256"]}:raise fail("FINALIZE_MISMATCH")
        self.quiescent();self.finalized=True;self.final_pins=pins;self.final_head=head
        return pins
    def instance_sign(self,end):
        """Actual candidate route; no fallback to the ungated lab signer."""
        require(A["hexpin"](self.reference_pin) and self.final_pins is not None and self.final_head is not None,"instance inputs")
        audit=self.cell/"work"/"finalized"
        handoff_raw=json.dumps(self.handoff,ensure_ascii=False,separators=(",",":")).encode()
        descriptor={"format":"AISN-M09-INSTANCE-SNAPSHOT-v1","start_sha256":self.final_head["identity"]["start_digest"],
            "handoff_sha256":A["sha"](handoff_raw),"db":self.final_pins["sign-db"],"holder":self.final_pins["sign-hold"],
            "head":self.final_head,"result_sha256":self.fence_receipt["result_sha256"]}
        snapshot=I["encode"](descriptor)
        proof=fixture_call(self.cell,self.leaf,"--instance-assessment",{"descriptor":descriptor,"handoff":self.handoff},
            self.runtime_pin,self.native_candidate,self.native_pin,end=end)
        require(set(proof)=={"event","assessment_sha256"} and proof["event"]=="INSTANCE_ASSESSMENT" and A["hexpin"](proof["assessment_sha256"]),"instance assessment")
        # Trusted independent assessment and root-held closure, never from evaluator output.
        reference,(app,native,native_pin)=owner_reference()
        require(reference["candidate_sha256"]==self.reference_pin and native_pin==self.native_pin,"owner reference changed")
        pins={"reference_sha256":self.reference_pin,"runtime_sha256":self.runtime_pin,
              "native_sha256":self.native_pin,"start_sha256":descriptor["start_sha256"],
              "snapshot_sha256":A["sha"](snapshot),"assessment_sha256":proof["assessment_sha256"],
              "executable_sha256":app["candidate"]["runtime"]["node"]["sha256"]}
        inp=audit/"input";inp.mkdir(mode=0o700)
        E["write_new"](inp/"handoff.json",handoff_raw,A["MAX_IPC"]);E["syncdir"](inp)
        uid=self.ids["reader"];p=None;signer_pid=None;parent,child=I["channel"]()
        script="/runtime/src/scripts/t33/m09-instance-evaluator.mjs"
        def members():
            expected={str(p.pid)}|({str(signer_pid)} if signer_pid is not None else set())
            require(R["words"](self.leaf/"cgroup.procs")==expected,"instance leaf drift")
        def measure():
            fresh,(fresh_app,fresh_native,fresh_pin)=owner_reference()
            require(fresh==reference and fresh_native==native and fresh_pin==native_pin,"owner reference changed")
            require(C["verify_staged"](A,HERE,DRIVER_FILES,self.tree,fresh_app)==self.runtime_pin,"runtime pin mismatch")
            N["verify_mounted_usr"](self.cell/"usr",fresh_native,fresh_pin)
            for group,limits,key in (("db",{"broker.sqlite":E["MAX_DB"]},"db"),("holder",A["HISTORY"],"holder")):
                d=A["private_dir"](audit/group,0)
                require({x.name for x in d.iterdir()}==set(limits),"instance snapshot inventory")
                got={name:A["file_record"](d/name,limit,0o600,owner=0)["sha256"] for name,limit in limits.items()}
                require(got==descriptor[key],"instance snapshot drift")
            require(A["file_record"](inp/"handoff.json",A["MAX_IPC"],0o600,owner=0)["sha256"]==descriptor["handoff_sha256"],"instance handoff drift")
            members();return dict(pins)
        def grant():
            for src,dst,inv,expected in ((audit/"db","eval-db",{"broker.sqlite":E["MAX_DB"]},descriptor["db"]),
                (audit/"holder","eval-hold",A["HISTORY"],descriptor["holder"]),
                (inp,"eval-input",{"handoff.json":A["MAX_IPC"]},{"handoff.json":descriptor["handoff_sha256"]})):
                require(A["copy_closed_group"](src,self.root/dst,0,uid,inv)==expected,"instance grant drift")
        def seal(session,recheck):
            nonlocal signer_pid
            a,b=I["channel"]();signer=None
            try:
                phase,spec,raw=self.job("sign")
                require(phase=="sign" and spec["pass_fds"]==(),"fixed signer launch")
                req=json.loads(raw)
                req["instance"]={"fd":b.fileno(),"session":session.session,"descriptor":base64.b64encode(snapshot).decode("ascii"),
                                 "snapshot_sha256":pins["snapshot_sha256"]}
                den=["/work/roles/"+n for n,role in A["DIRECTORIES"].items() if role!="signer"]
                sign_script="/runtime/src/packages/live-read/protected-role.mjs"
                spec["args"]=guarded_args("sign",self.ids["signer"],(b.fileno(),),den,sign_script,"--instance-sign")
                spec["pass_fds"]=(b.fileno(),)
                signer=subprocess.Popen(**spec,stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,start_new_session=True)
                signer_pid=signer.pid;b.close()
                deadline=min(end,time.monotonic()+session.remaining())
                write_request(signer,json.dumps(req,ensure_ascii=False,separators=(",",":")).encode(),deadline)
                suid=self.ids["signer"]
                argv=b"/runtime/node\0"+sign_script.encode()+b"\0--instance-sign\0"
                instance_seal_exchange(a,signer,suid,suid,argv,session,recheck,pins,end,proc_root=self.cell/"proc")
                out,_=BoundedCellIO(signer,S["LIMIT"]).finish(min(end,time.monotonic()+session.remaining()))
                signer_pid=None
                return S["strict_row"](out)
            finally:
                a.close();b.close()
                if signer is not None:stop_cell_child(signer)
                signer_pid=None
        try:
            den=["/work/roles/"+n for n,role in A["DIRECTORIES"].items() if role!="reader"]
            fd=child.fileno()
            args=guarded_args("read",uid,(fd,),den,script,"--m09")+[str(fd)]
            p=subprocess.Popen(args,cwd="/",env=B["ENV"],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                               close_fds=True,pass_fds=(fd,),start_new_session=True,preexec_fn=lambda:enter_cell(self.cell,self.leaf))
            child.close()
            io=BoundedCellIO(p,S["LIMIT"])
            require(io.read_ready(min(end,time.monotonic()+5))=={"event":"INSTANCE_READY"},"evaluator readiness")
            argv=b"/runtime/node\0"+script.encode()+b"\0--m09\0"+str(fd).encode()+b"\0"
            ttl=min(I["MAX_TTL_MS"],int(S["remaining"](end)*1000))
            session=I["InstanceSession"](parent,p,expected_uid=uid,expected_gid=uid,expected_argv=argv,pins=pins,measure=measure,ttl_ms=ttl,proc_root=self.cell/"proc")
            r=session.run(snapshot,grant=grant,seal=seal)
            out=r.pop("seal_result")
            finish_instance_evaluator(io,end)
            self.instance_receipt=r
            return out
        finally:
            parent.close();child.close()
            if p is not None:stop_cell_child(p)
    def job(self,phase,pipe=None,checkpoint=None,fence=None):
        if self.native_candidate is not None:
            N["verify_mounted_usr"](self.cell/"usr",self.native_candidate,self.native_pin)
        phase,spec,data=super().job(phase,pipe,checkpoint,fence)
        uid=self.ids[A["ROLES"][phase]]
        denied=["/work/roles/"+n for n,role in A["DIRECTORIES"].items() if self.ids[role]!=uid]
        spec["args"]=guarded_args(phase,uid,spec["pass_fds"],denied,"/runtime/src/packages/live-read/protected-role.mjs")
        spec["preexec_fn"]=lambda:enter_cell(self.cell,self.leaf)
        req=json.loads(data);req["root"]="/work/roles"
        return phase,spec,json.dumps(req,ensure_ascii=False,separators=(",",":")).encode()

def fixture_call(cell,leaf,mode,data,runtime_pin,native_candidate,native_pin,*,end=None):
    N["verify_mounted_usr"](cell/"usr",native_candidate,native_pin)
    require(A["runtime_inventory"](cell/"runtime")==runtime_pin,"runtime pin mismatch")
    # Trusted issuer/auditor only. They are not workload roles or proof authority.
    args=["/runtime/node","/runtime/src/scripts/t33/m09-cell-fixture.mjs",mode]
    spec={"args":args,"cwd":"/","env":{"TZ":"UTC"},"close_fds":True,"pass_fds":(),
          "preexec_fn":lambda:enter_cell(cell,leaf)}
    raw=json.dumps(data,ensure_ascii=False,separators=(",",":")).encode()
    return S["collect_children"]([("sign",spec,raw)],min(end,time.monotonic()+30) if end is not None else time.monotonic()+12,[],output_limit=A["MAX_IPC"] if mode=="--issue" else S["LIMIT"])["sign"]

class CellIOFault(RuntimeError):
    def __init__(self,condition,message,attempted=None):
        super().__init__(message);self.condition=condition;self.attempted=attempted

def cell_remaining(end):
    left=end-time.monotonic()
    if left<=0:raise CellIOFault("DEADLINE","cell I/O timeout")
    return left

class BoundedCellIO:
    """Owner of bounded, unbuffered subprocess exchange; no output in errors.

    READY and DONE share one stdout budget; stderr is cumulative across both.
    Caller owns the child process group and cleanup on every exception.
    """
    def __init__(self,p,limit):
        require(type(limit) is int and 0<limit<=65536,"cell I/O limit")
        self.p=p;self.limit=limit;self.stdout=bytearray();self.stderr=bytearray()
        self.stdout_total=0;self.ready=False

    def _read(self,f,which):
        buf=self.stdout if which=="stdout" else self.stderr
        used=self.stdout_total if which=="stdout" else len(buf)
        part=os.read(f.fileno(),min(4096,self.limit-used+1))
        if used+len(part)>self.limit:raise CellIOFault(which.upper()+"_LIMIT","cell "+which+" limit",used+len(part))
        buf.extend(part)
        if which=="stdout":self.stdout_total+=len(part)
        return bool(part)

    def _exchange(self,end,*,ready=False,data=b"",expected_rc=0):
        require(type(data) is bytes and len(data)<=4096,"cell input limit")
        with selectors.DefaultSelector() as sel:
            for which in ("stdout","stderr"):
                f=getattr(self.p,which)
                if f is not None and not f.closed:
                    os.set_blocking(f.fileno(),False);sel.register(f,selectors.EVENT_READ,which)
            if not ready:
                f=self.p.stdin
                if f is not None and not f.closed:
                    if data:
                        os.set_blocking(f.fileno(),False);sel.register(f,selectors.EVENT_WRITE,"stdin")
                    else:f.close()
                else:require(not data,"cell input closed")
            pending=memoryview(data)
            while sel.get_map():
                cell_remaining(end)
                if ready and b"\n" in self.stdout:
                    pos=self.stdout.index(b"\n")+1
                    frame=bytes(self.stdout[:pos]);del self.stdout[:pos]
                    self.ready=True
                    return S["strict_row"](frame,self.limit)
                events=sel.select(cell_remaining(end))
                if not events:
                    cell_remaining(end)
                    require(False,"cell I/O timeout")
                for key,_ in events:
                    f=key.fileobj;which=key.data
                    try:
                        if which=="stdin":
                            n=os.write(f.fileno(),pending);require(n>0,"cell input write")
                            pending=pending[n:]
                            if pending:continue
                        else:
                            if self._read(f,which):continue
                    except BlockingIOError:continue
                    sel.unregister(f);f.close()
                    if ready and which=="stdout":
                        require(b"\n" in self.stdout,"endpoint EOF")
            require(not ready,"endpoint EOF")
        require(not pending,"cell input incomplete")
        try:rc=self.p.wait(timeout=cell_remaining(end))
        except subprocess.TimeoutExpired as e:raise CellIOFault("DEADLINE","cell I/O timeout") from e
        require(rc==expected_rc,"cell exit failure")
        return bytes(self.stdout),bytes(self.stderr)

    def read_ready(self,end):
        require(not self.ready,"duplicate endpoint readiness")
        return self._exchange(end,ready=True)

    def read_pair_isolation(self,end):
        require(self.ready,"pair readiness required")
        return self._exchange(end,ready=True)

    def finish(self,end,data=b"",*,expected_rc=0):
        return self._exchange(end,data=data,expected_rc=expected_rc)


def finish_instance_evaluator(io,end):
    """Zero exit and bounded output remain mandatory. Node 24 builds differ
    in whether node:sqlite emits this exact startup warning. It is not a
    protocol frame; do not suppress other diagnostics or accept extra stdout.
    """
    stdout,stderr=io.finish(end)
    require(not stdout,"evaluator unexpected stdout")
    prefix=f"(node:{io.p.pid}) ExperimentalWarning: SQLite is an experimental feature and might change at any time\n".encode("ascii")
    hint=b"(Use `node --trace-warnings ...` to show where the warning was created)\n"
    require(stderr in (b"",prefix,prefix+hint),"evaluator unexpected stderr")
    return "QUIET" if not stderr else "SQLITE_EXPERIMENTAL_WARNING"


def instance_seal_exchange(sock,signer,uid,gid,argv,session,recheck,pins,end,*,proc_root=pathlib.Path("/proc")):
    """Same fixed parent-side seal exchange for the candidate and offline tests."""
    row=I["receive_authenticated"](sock,signer.pid,uid,gid,min(S["remaining"](end),session.remaining()))
    require(set(row)=={"event","session","nonce","snapshot_sha256","assessment_sha256"} and
            row["event"]=="SEAL_REQUEST" and row["session"]==session.session and I["pin"](row["nonce"]) and
            row["snapshot_sha256"]==pins["snapshot_sha256"] and row["assessment_sha256"]==pins["assessment_sha256"],"sign assessment mismatch")
    pidfd=os.pidfd_open(signer.pid,0)
    try:
        initial=I["identity"](signer.pid,uid,gid,argv,pins["executable_sha256"],proc_root)
        recheck()
        require(not select.select([pidfd],[],[],0)[0] and I["identity"](signer.pid,uid,gid,argv,pins["executable_sha256"],proc_root)==initial,"signer changed")
        session.check()
        sock.settimeout(min(S["remaining"](end),session.remaining()))
        allowed=I["encode"]({**row,"event":"SEAL_ALLOWED","deadline_ns":str(min(session.deadline,int(end*1e9)))})
        require(sock.send(allowed)==len(allowed),"seal channel")
    finally:os.close(pidfd)

def write_request(p,data,end,*,close=True):
    require(type(data) is bytes and 0<len(data)<=A["MAX_IPC"],"sign request bound")
    try:
        os.set_blocking(p.stdin.fileno(),False)
        with selectors.DefaultSelector() as sel:
            sel.register(p.stdin,selectors.EVENT_WRITE);pos=0
            while pos<len(data):
                require(sel.select(S["remaining"](end)),"sign request timeout")
                try:pos+=os.write(p.stdin.fileno(),data[pos:pos+4096])
                except BlockingIOError:continue
    finally:
        if close:p.stdin.close()

def stop_cell_child(p):
    # Do not reap/poll before killing the owned group: an exited leader may
    # still have descendants holding inherited pipes. Never signal reaped IDs.
    try:
        if p.returncode is None:
            try:os.killpg(p.pid,signal.SIGKILL)
            except ProcessLookupError:pass
        p.wait(timeout=5)
    finally:
        for f in (p.stdin,p.stdout,p.stderr):
            if f is not None and not f.closed:f.close()

def validate_fault_record(scenario,row):
    require(scenario in FAULTS and type(row) is dict and set(row)=={"condition","exit_signal","stdout_bytes","stderr_bytes","attempted_stdout_bytes"} and
        row["condition"]==FAULTS[scenario][1] and type(row["exit_signal"]) is int and row["exit_signal"]==signal.SIGKILL and
        all(type(row[k]) is int and 0<=row[k]<=S["LIMIT"] for k in ("stdout_bytes","stderr_bytes")) and
        (type(row["attempted_stdout_bytes"]) is int and row["attempted_stdout_bytes"]==S["LIMIT"]+1 if scenario=="fault-fence-overflow" else row["attempted_stdout_bytes"] is None),"fault observation mismatch")
    return row

def observe_fence_fault(scenario,io,end):
    require(scenario in FAULTS and isinstance(io,BoundedCellIO) and io.ready and io.limit==S["LIMIT"] and
            io.p.returncode is None,"fault endpoint unavailable")
    condition=FAULTS[scenario][1];attempted=None
    # Reserve the complete local deadline; an already exhausted overall
    # deadline is not evidence that the selected fault occurred.
    now=time.monotonic();require(end-now>5,"fault deadline budget")
    if condition!="FORCED_KILL":
        deadline=now+5
        try:io.finish(deadline,b"{}")
        except CellIOFault as e:
            require(e.condition==condition,"unexpected fault condition")
            attempted=e.attempted
        else:raise RuntimeError("fault endpoint unexpectedly completed")
    stop_cell_child(io.p)
    require(io.p.returncode==-signal.SIGKILL,"fault endpoint not forcibly reaped")
    return validate_fault_record(scenario,{"condition":condition,"exit_signal":9,"stdout_bytes":io.stdout_total,
        "stderr_bytes":len(io.stderr),"attempted_stdout_bytes":attempted})

def fresh_ids():
    ids=set()
    while len(ids)<5:ids.update(B["identity"]())
    chosen=sorted(ids)[:5]
    return dict(zip(("capture","holder","signer","reader"),chosen[:4])),chosen[4]

def sample_same_cell(cell,leaf,host):
    leaf_ready(leaf)
    namespace_guard(host)
    return O["capture"](cell,leaf,host,LIMITS,WORK_BYTES,ns_ids=F["ns_ids"],ns_distinct=F["ns_distinct"],
        read_mounts=lambda:O["bounded"](pathlib.Path("/proc/self/mountinfo"),1024*1024).decode("utf-8","surrogateescape").splitlines(),
        validate_mounts=validate_cell_mounts,mount_records=F["mount_records"],routes=native_routes)

# Fixed low-cap profile in the SAME owned leaf, never the parent.
# No subprocess runs unless the protected source/bootstrap chain is enabled.
RESOURCE_KINDS=("cpu","memory","pids")
RESOURCE_METRICS={"cpu":("cpu.stat",("nr_throttled","throttled_usec","usage_usec")),
                  "memory":("memory.events.local",("max","oom","oom_kill")),
                  "pids":("pids.events",("max",))}
RESOURCE_PROFILE={"cpu.max":"25000 100000","memory.max":"67108864","memory.swap.max":"0","memory.oom.group":"1","pids.max":"1"}

def resource_empty(leaf):
    return R["wait_empty"](leaf) and R["read"](leaf/"pids.current")=="0"

def resource_limits(leaf):
    leaf_path(leaf)
    return {k:O["text"](leaf/k,128) for k in LIMITS}

def resource_metric(leaf,kind):
    name,fields=RESOURCE_METRICS[kind]
    return O["counters"](O["text"](leaf/name),fields)

def resource_worker_args(kind,uid):
    require(kind in RESOURCE_KINDS,"fixed resource worker")
    guard=guarded_args("read",uid,(),["/work/roles/"+n for n in A["DIRECTORIES"]],"/fixed")
    # Same native Python as the measured guard, no agent-supplied script.
    return guard[:-2]+[B["PY"],"-I","-S","-B","-c",R["WORKERS"][kind]]

def set_resource_limits(leaf,limits):
    require(limits in (RESOURCE_PROFILE,LIMITS) and resource_empty(leaf),"resource limit transition")
    for k,v in limits.items():write_leaf(leaf,k,v)
    require(resource_limits(leaf)==limits,"resource limit readback")

def run_resource_workers(cell,leaf,uid,check_runtime):
    execution_gate()
    require(resource_empty(leaf) and resource_limits(leaf)==LIMITS,"resource initial readback")
    ident=O["inode"](leaf);rows=[]
    try:
        for kind in RESOURCE_KINDS:
            require(O["inode"](leaf)==ident and resource_empty(leaf),"resource leaf drift")
            check_runtime()
            set_resource_limits(leaf,RESOURCE_PROFILE)
            before=resource_metric(leaf,kind);p=None
            try:
                p=subprocess.Popen(resource_worker_args(kind,uid),cwd="/",env=B["ENV"],stdin=subprocess.DEVNULL,
                    stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=True,start_new_session=True,
                    preexec_fn=lambda:enter_cell(cell,leaf))
                rc=-signal.SIGKILL if kind=="memory" else 0
                out,err=BoundedCellIO(p,1024).finish(time.monotonic()+8,expected_rc=rc)
                expected={"cpu":b"CPU_DONE\n","memory":b"","pids":b"PID_DENIED\n"}[kind]
                require(p.returncode==rc and out==expected and err==b"" and resource_empty(leaf),"resource exit or population")
                after=resource_metric(leaf,kind)
                row={"kind":kind,"leaf":ident,"limits":resource_limits(leaf),"before":before,"after":after,
                    "exit":"SIGKILL_9" if kind=="memory" else "EXIT_0","stdout":out.decode("ascii").strip(),
                    "watchdog_timeout":False,"pids_current":0}
                O["validate_resource_row"](row,kind,ident)
                rows.append(row)
            finally:
                if p is not None:stop_cell_child(p)
                if not resource_empty(leaf):write_leaf(leaf,"cgroup.kill",1)
                require(resource_empty(leaf),"resource residue")
            check_runtime()
    finally:
        # Never restore larger limits while a probe is still alive.
        require(resource_empty(leaf) and O["inode"](leaf)==ident,"resource restore unsafe")
        set_resource_limits(leaf,LIMITS)
    require(leaf_ready(leaf)==leaf and resource_empty(leaf),"resource restored")
    return rows

# Fixed tmpfs-only bounded stress in the existing cell, never a block device.
IO_WORKERS={
"byte": """import errno,os
fd=os.open('/work/io-scope/data',os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
n=0
try:
 for _ in range(32):
  try: n+=os.write(fd,b'x'*131072)
  except OSError as e:
   if e.errno!=errno.ENOSPC: raise
   print(n,flush=True);break
 else: raise RuntimeError('no byte limit')
finally: os.close(fd)
""",
"inode": """import errno,os
for n in range(129):
 try: fd=os.open('/work/io-scope/i-%03d'%n,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
 except OSError as e:
  if e.errno!=errno.ENOSPC: raise
  print(n,flush=True);break
 else: os.close(fd)
else: raise RuntimeError('no inode limit')
"""
}

def io_worker_args(kind,uid):
    require(kind in IO_WORKERS,"fixed I/O worker")
    return guarded_args("read",uid,(),["/work/roles/"+n for n in A["DIRECTORIES"]],"/fixed")[:-2]+[B["PY"],"-I","-S","-B","-c",IO_WORKERS[kind]]

def io_capacity(path):
    v=os.statvfs(path)
    return {"bytes":v.f_frsize*v.f_blocks,"inodes":v.f_files,
            "free_bytes":v.f_frsize*v.f_bavail,"free_inodes":v.f_favail}

def run_io_scope(cell,leaf,uid,check_runtime,host):
    execution_gate();namespace_guard(host);leaf_ready(leaf)
    require(resource_empty(leaf) and resource_limits(leaf)==LIMITS,"I/O initial leaf")
    work=cell/"work";scratch=work/"io-scope"
    initial=sample_same_cell(cell,leaf,host)
    require(initial["work_capacity"]=={"bytes":WORK_BYTES,"inodes":4096},"I/O initial capacity")
    io_max=O["bounded"](leaf/"io.max",65536)
    max_pin={"sha256":A["sha"](io_max),"bytes":len(io_max)}
    ident=O["inode"](work)
    def remount(size,inodes):
        require(resource_empty(leaf) and O["inode"](work)==ident,"I/O remount unsafe")
        native_host_cmd("mount","-o",f"remount,size={size},nr_inodes={inodes},nosuid,nodev,noexec",str(work))
        c=io_capacity(work)
        require(c["bytes"]==size and c["inodes"]==inodes,"I/O capacity readback")
        m=O["mounts"](O["bounded"](pathlib.Path("/proc/self/mountinfo"),1024*1024).decode("utf-8","surrogateescape").splitlines(),cell,validate_cell_mounts,F["mount_records"])
        require(all(m[k]==initial["mounts"][k] for k in m if k!="/work") and
                all(m["/work"][k]==initial["mounts"]["/work"][k] for k in ("id","parent","device","type","flags")),"I/O mount drift")
    rows=[]
    check_runtime()
    scratch.mkdir(mode=0o700);os.chown(scratch,uid,uid)
    try:
        remount(1048576,128)
        for kind in ("byte","inode"):
            require(resource_empty(leaf) and not list(scratch.iterdir()),"I/O probe residue")
            check_runtime()
            pre=io_capacity(work);p=None
            try:
                p=subprocess.Popen(io_worker_args(kind,uid),cwd="/",env=B["ENV"],stdin=subprocess.DEVNULL,
                     stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=True,start_new_session=True,
                     preexec_fn=lambda:enter_cell(cell,leaf))
                out,err=BoundedCellIO(p,128).finish(time.monotonic()+8,expected_rc=0)
                require(p.returncode==0 and err==b"" and re.fullmatch(rb"[1-9][0-9]{0,6}\n",out) and resource_empty(leaf),"I/O worker exit")
                count=int(out);capacity=io_capacity(work)
                names=["data"] if kind=="byte" else [f"i-{n:03d}" for n in range(min(count,129))]
                require(set(names)=={x.name for x in scratch.iterdir()},"I/O file inventory")
                for name in names:
                    st=(scratch/name).lstat()
                    require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==uid and st.st_nlink==1 and
                        st.st_size==(count if kind=="byte" else 0) and
                        (kind!="byte" or st.st_blocks*512==count),"I/O file readback")
                row={"kind":kind,"count":count,"errno":"ENOSPC","before":pre,"capacity":capacity}
                O["validate_io_row"](row,kind)
                for name in names:(scratch/name).unlink()
                require(io_capacity(work)==pre,"I/O cleanup capacity drift")
                rows.append(row)
            finally:
                if p is not None:stop_cell_child(p)
                if not resource_empty(leaf):write_leaf(leaf,"cgroup.kill",1)
                require(resource_empty(leaf),"I/O worker residue")
    finally:
        # Never enlarge a mounted workspace while any probe remains alive.
        require(resource_empty(leaf) and O["inode"](work)==ident,"I/O restore unsafe")
        remount(WORK_BYTES,4096)
        # Do not traverse or remove unexpected worker files on error.
        if not list(scratch.iterdir()):scratch.rmdir()
    require(not scratch.exists() and O["bounded"](leaf/"io.max",65536)==io_max,"I/O residue or policy drift")
    check_runtime()
    restored=sample_same_cell(cell,leaf,host);O["compare_samples"](initial,restored)
    return {"format":"AISN-M09-TMPFS-SCOPE-v1","leaf":initial["leaf"],"mount":initial["mounts"]["/work"],
            "probes":rows,"io_max":max_pin,"block_device_enforcement":"NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET"}

def validate_negative_audit(proof,scenario,stage_pin,observed=None):
    _,count,code,outcome=scenario_spec(scenario)
    require(count is not None and type(proof) is dict and set(proof)=={"event","scenario","head","endpoint_capture",
        "endpoint_sha256","assessment_sha256","semantic_code","semantic_outcome","checkpoint"} and
        proof["event"]=="NEGATIVE_AUDIT" and proof["scenario"]==scenario and
        S["valid_head"](proof["head"],stage_pin,2*count) and proof["endpoint_capture"]=="EXACT_BYTE_MATCH" and
        A["hexpin"](proof["endpoint_sha256"]) and A["hexpin"](proof["assessment_sha256"]) and
        proof["semantic_code"]==code and proof["semantic_outcome"]==outcome and proof["checkpoint"]=="ABSENT",
        "negative audit mismatch")
    if observed is not None:
        require(proof["endpoint_sha256"]==A["sha"](json.dumps(observed,ensure_ascii=False,separators=(",",":")).encode()),"negative observation drift")
    return proof

def expected_negative_pipeline(result,scenario):
    return type(result) is dict and result.get("status")=="DENIED" and result.get("checkpoint_state")=="UNKNOWN" and \
        result.get("failed_phase")=="capture_hold" and result.get("code")==negative_exit(scenario)[1] and \
        result.get("partial_state")=="NO_RETRY_CUSTODY_UNVERIFIED" and result.get("runtime_admission")=="DENIED" and \
        all(result.get(k)==v for k,v in S["FLAGS"].items()) and "checkpoint_id" not in result and "result_sha256" not in result

def collect_negative(cell,leaf,roles,ids,issued,backend,result,retain,scenario,runtime_pin,native,native_pin):
    _,count,_,_=scenario_spec(scenario)
    require(count is not None and backend.negative_role_exit and expected_negative_pipeline(result,scenario),"unexpected negative pipeline")
    backend.quiescent()
    out,_=backend.endpoint_io.finish(time.monotonic()+5,b"{}")
    observed=S["strict_row"](out)
    require(R["wait_empty"](leaf),"negative endpoint not quiescent")
    # Retain exact closed prefix even if subsequent semantic audit fails.
    retain()
    for name in ("sign-out","hold-artifact","read-artifact"):
        require(not list(A["private_dir"](roles/name,ids[A["DIRECTORIES"][name]]).iterdir()),"negative checkpoint artifact present")
    audit=cell/"work"/"audit-negative";audit.mkdir(mode=0o700)
    history={"manifest.json":4096,**{f"{n:04d}.anchor":4096 for n in range(1+2*count)}}
    for src,dst,inv,uid in (("capture-db","db",A["DB"],ids["capture"]),("holder","holder",history,ids["holder"])):
        d=audit/dst;d.mkdir(mode=0o700)
        A["copy_closed_group"](roles/src,d,uid,0,inv)
    proof=fixture_call(cell,leaf,"--negative-audit",{"handoff":issued["handoff"],"scenario":scenario,"observed":observed},
        runtime_pin,native,native_pin)
    return validate_negative_audit(proof,scenario,issued["stage_sha256"],observed),base64.b64encode(out).decode("ascii")

def expected_fault_pipeline(result,scenario):
    return scenario in FAULTS and type(result) is dict and result.get("status")=="DENIED" and result.get("checkpoint_state")=="UNKNOWN" and \
        result.get("failed_phase")=="fence_drain" and result.get("code")==FAULTS[scenario][0] and \
        result.get("partial_state")=="NO_RETRY_CUSTODY_UNVERIFIED" and all(result.get(k)==v for k,v in S["FLAGS"].items()) and \
        result.get("runtime_admission")=="DENIED" and not any(k in result for k in ("checkpoint_id","result_sha256","fence_sha256"))

def validate_fault_audit(proof,scenario,stage_pin):
    require(type(proof) is dict and set(proof)=={"event","scenario","head","prefix_result_sha256","endpoint_capture","checkpoint","fault"} and
        proof["event"]=="FAULT_AUDIT" and proof["scenario"]==scenario and S["valid_head"](proof["head"],stage_pin,4) and
        A["hexpin"](proof["prefix_result_sha256"]) and proof["endpoint_capture"]=="UNAVAILABLE" and proof["checkpoint"]=="ABSENT","fault audit binding")
    validate_fault_record(scenario,proof["fault"])
    return proof

def collect_fault(cell,leaf,roles,ids,issued,backend,result,scenario,runtime_pin,native,native_pin):
    require(expected_fault_pipeline(result,scenario) and backend.fault_record is not None and
        backend.fault_prefix is not None and not backend.fenced and not backend.finalized and backend.observed is None,"unexpected fault pipeline")
    backend.quiescent_after_fault()
    for name in ("sign-out","hold-artifact","read-artifact"):
        require(not list(A["private_dir"](roles/name,ids[A["DIRECTORIES"][name]]).iterdir()),"fault checkpoint artifact present")
    audit=cell/"work"/"audit-fault";audit.mkdir(mode=0o700)
    for src,dst,inv,uid in (("capture-db","db",A["DB"],ids["capture"]),("holder","holder",A["PREFIX_HISTORY"],ids["holder"])):
        d=audit/dst;d.mkdir(mode=0o700);A["copy_closed_group"](roles/src,d,uid,0,inv)
    proof=fixture_call(cell,leaf,"--fault-prefix-audit",{"handoff":issued["handoff"],"scenario":scenario,**backend.fault_prefix},
        runtime_pin,native,native_pin)
    require(type(proof) is dict and set(proof)=={"event","scenario","head","prefix_result_sha256","endpoint_capture","checkpoint"} and
        all(proof[k]==v for k,v in backend.fault_prefix.items()),"fault prefix proof")
    return validate_fault_audit({**proof,"fault":backend.fault_record},scenario,issued["stage_sha256"])

# Fixed disposable canaries, never real keys or artifacts. Run only as
# part of the future explicitly approved paired scenario.
ACL_WORKER=r"""
import errno,json,os,socket,sys
role,run,dirs=json.loads(sys.argv[1])
root='/work/roles/'
body=('m09-acl-canary:'+run).encode('ascii')
def read(path):
 fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
 try:
  assert os.read(fd,256)==body and os.read(fd,1)==b''
 finally:os.close(fd)
def write_open(path):
 fd=os.open(path,os.O_WRONLY|os.O_NOFOLLOW);os.close(fd)
def deny(fn,codes):
 try:fn()
 except OSError as e:
  assert e.errno in codes
  return errno.errorcode[e.errno]
 raise RuntimeError('unexpected probe access')
acl=(errno.EACCES,errno.EPERM)
rows={}
own=[name for name,owner in dirs.items() if owner==role]
for name,owner in dirs.items():
 directory=root+name;path=directory+'/acl-canary'
 if owner==role:
  assert os.listdir(directory)==['acl-canary']
  read(path);write_open(path)
  rows[name]={'list':'OWN','read':'OWN','write_open':'OWN'}
 else:
  r={'list':deny(lambda:os.listdir(directory),acl),
     'read':deny(lambda:read(path),acl),
     'write_open':deny(lambda:write_open(path),acl),
     'rename':deny(lambda:os.rename(path,directory+'/acl-renamed'),acl),
     'unlink':deny(lambda:os.unlink(path),acl)}
  if own:
   link=root+own[0]+'/acl-link'
   os.symlink(path,link)
   try:
    # Follow the link on this deliberate synthetic read.
    def follow():
     fd=os.open(link,os.O_RDONLY);os.close(fd)
    r['symlink_read']=deny(follow,acl)
    r['hardlink']=deny(lambda:os.link(path,root+own[0]+'/acl-hardlink'),acl)
   finally:os.unlink(link)
  rows[name]=r
proc={p:deny(lambda:os.readlink(p),(errno.EACCES,errno.EPERM,errno.ENOENT))
      for p in ('/proc/1/root','/proc/1/cwd','/proc/1/ns/mnt')}
# Socket creation only: no connect, bind, send, raw packet or provider traffic.
def open_family(family,kind):
 with socket.socket(family,kind):pass
net={}
for name,family in (('inet',socket.AF_INET),('inet6',socket.AF_INET6),
                    ('netlink',socket.AF_NETLINK),('packet',socket.AF_PACKET),('vsock',40)):
 for label,kind in (('stream',socket.SOCK_STREAM),('datagram',socket.SOCK_DGRAM)):
  key=name+'_'+label
  if name=='inet' and role in ('capture','endpoint'):
   open_family(family,kind);net[key]='ALLOWED'
  else:net[key]=deny(lambda:open_family(family,kind),(errno.EPERM,))
print(json.dumps({'role':role,'rows':rows,'proc':proc,'network':net},sort_keys=True))
"""

PEER_WORKER=r"""
import errno,json,os,sys
run,peer=json.loads(sys.argv[1])
def read(token):
 fd=os.open('/work/.m09-pair-'+token,os.O_RDONLY|os.O_NOFOLLOW)
 try:return os.read(fd,128)
 finally:os.close(fd)
assert read(run)==('m09-pair:'+run).encode('ascii')
try:read(peer)
except FileNotFoundError as e:assert e.errno==errno.ENOENT
else:raise RuntimeError('foreign cell marker accessible')
print(json.dumps({'run':run,'peer':peer,'own':'EXACT','foreign':'ENOENT'},sort_keys=True))
"""

PAIR_WIRE_PORT=23457
WIRE_WORKER=r"""
import hashlib,http.client,json,re,sys
run,peer=json.loads(sys.argv[1])
assert all(re.fullmatch('[0-9a-f]{32}',x) for x in (run,peer)) and run!=peer
def raw(x):return json.dumps(x,separators=(',',':')).encode('ascii')
def sha(x):return hashlib.sha256(x).hexdigest()
rows=[]
for token,status,decision in ((peer,403,'DENIED'),(run,200,'MATCH')):
 body=raw(dict(format='AISN-M09-PAIR-WIRE-v1',run=token,id=1))
 expected=raw(dict(format='AISN-M09-PAIR-WIRE-RESPONSE-v1',endpoint_run=run,request_sha256=sha(body),decision=decision))
 c=http.client.HTTPConnection('127.0.0.1',23457,timeout=2)
 try:
  c.request('POST','/pair-wire',body=body,headers={'Content-Type':'application/json','Connection':'close'})
  r=c.getresponse()
  assert r.status==status and r.getheader('content-type')=='application/json' and r.getheader('content-length')==str(len(expected))
  payload=r.read(1025)
  assert payload==expected
  rows.append(dict(run=token,status=r.status,request_sha256=sha(body),response_sha256=sha(payload)))
 finally:c.close()
print(json.dumps(dict(event='PAIR_WIRE',endpoint_run=run,attempts=len(rows),exchanges=rows),sort_keys=True))
"""

def pair_wire_expected(run,peer):
    require(E["runid"](run) and E["runid"](peer) and peer!=run,"wire identity")
    def raw(x):return json.dumps(x,separators=(",",":")).encode("ascii")
    rows=[]
    for token,status,decision in ((peer,403,"DENIED"),(run,200,"MATCH")):
        body=raw(dict(format="AISN-M09-PAIR-WIRE-v1",run=token,id=1))
        request_pin=A["sha"](body)
        response=raw(dict(format="AISN-M09-PAIR-WIRE-RESPONSE-v1",endpoint_run=run,request_sha256=request_pin,decision=decision))
        rows.append(dict(run=token,status=status,request_sha256=request_pin,response_sha256=A["sha"](response)))
    return dict(event="PAIR_WIRE",endpoint_run=run,attempts=2,exchanges=rows)

def pair_wire_report(run,peer,client,endpoint):
    expected=pair_wire_expected(run,peer)
    require(client==expected and endpoint==expected,"pair wire exact observation")
    return {"address":"127.0.0.1","port":PAIR_WIRE_PORT,"client":client,"endpoint":endpoint}

def wire_args(uid,run,peer):
    pair_wire_expected(run,peer)
    denied=["/work/roles/"+n for n,owner in A["DIRECTORIES"].items() if owner!="capture"]
    return guarded_args("capture",uid,(),denied,"/fixed")[:-2]+[B["PY"],"-I","-S","-B","-c",WIRE_WORKER,json.dumps([run,peer])]

ACL_PHASES={"capture":"capture","holder":"hold","signer":"sign","reader":"read","endpoint":"endpoint"}
ACL_DENIED={"EACCES","EPERM"}

def acl_args(role,uid,run,peer=None):
    require(role in ACL_PHASES and E["runid"](run),"fixed ACL worker")
    denied=["/work/roles/"+n for n,owner in A["DIRECTORIES"].items() if owner!=role]
    args=guarded_args(ACL_PHASES[role],uid,(),denied,"/fixed")[:-2]
    if peer is not None:
        require(role=="endpoint" and E["runid"](peer) and peer!=run,"fixed peer identity")
        return args+[B["PY"],"-I","-S","-B","-c",PEER_WORKER,json.dumps([run,peer])]
    return args+[B["PY"],"-I","-S","-B","-c",ACL_WORKER,json.dumps([role,run,A["DIRECTORIES"]])]

def validate_acl_rows(rows):
    require(type(rows) is list and len(rows)==len(ACL_PHASES),"ACL role inventory")
    for role,row in zip(ACL_PHASES,rows):
        require(type(row) is dict and set(row)=={"role","rows","proc","network"} and row["role"]==role and
                type(row["rows"]) is dict and set(row["rows"])==set(A["DIRECTORIES"]),"ACL row shape")
        own=role in A["DIRECTORIES"].values()
        for name,owner in A["DIRECTORIES"].items():
            r=row["rows"][name]
            if role==owner:require(r=={"list":"OWN","read":"OWN","write_open":"OWN"},"ACL own readback")
            else:
                expected={"list","read","write_open","rename","unlink"}|({"symlink_read","hardlink"} if own else set())
                require(type(r) is dict and set(r)==expected and all(v in ACL_DENIED for v in r.values()),"ACL foreign access")
        require(type(row["proc"]) is dict and set(row["proc"])=={"/proc/1/root","/proc/1/cwd","/proc/1/ns/mnt"} and
                all(v in ACL_DENIED|{"ENOENT"} for v in row["proc"].values()),"ACL proc escape")
        require(row["network"]=={family+"_"+kind:("ALLOWED" if family=="inet" and role in ("capture","endpoint") else "EPERM")
            for family in ("inet","inet6","netlink","packet","vsock") for kind in ("stream","datagram")},"role network creation matrix")
    return rows

def acl_child(cell,leaf,args,expected_members):
    require(R["words"](leaf/"cgroup.procs")==expected_members,"ACL initial population")
    p=None
    try:
        p=subprocess.Popen(args,cwd="/",env=B["ENV"],stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
            close_fds=True,start_new_session=True,preexec_fn=lambda:enter_cell(cell,leaf))
        out,err=BoundedCellIO(p,16384).finish(time.monotonic()+8)
        require(not err and p.returncode==0 and out.count(b"\n")==1 and R["words"](leaf/"cgroup.procs")==expected_members,"ACL worker readback")
        return S["strict_row"](out,16384)
    finally:
        if p is not None:stop_cell_child(p)
        require(R["words"](leaf/"cgroup.procs")==expected_members,"ACL worker residue")

def pair_marker(cell,run):
    require(E["runid"](run),"pair marker identity")
    return cell/"work"/(".m09-pair-"+run)

def write_pair_marker(cell,run):
    path=pair_marker(cell,run)
    with path.open("xb") as f:f.write(("m09-pair:"+run).encode("ascii"))
    path.chmod(0o444)
    require(path.lstat().st_uid==0 and path.lstat().st_gid==0,"pair marker owner")
    return path

def run_acl_matrix(cell,leaf,roles,ids,endpoint_uid,run,check_runtime):
    execution_gate();leaf_ready(leaf)
    require(resource_empty(leaf),"ACL initial leaf")
    sample=O["inode"](leaf);body=("m09-acl-canary:"+run).encode("ascii")
    for name,owner in A["DIRECTORIES"].items():
        directory=A["private_dir"](roles/name,ids[owner])
        require(not list(directory.iterdir()),"ACL initial directory")
        path=directory/"acl-canary"
        with path.open("xb") as f:f.write(body)
        os.chown(path,ids[owner],ids[owner]);path.chmod(0o600)
    rows=[]
    for role in ACL_PHASES:
        check_runtime()
        rows.append(acl_child(cell,leaf,acl_args(role,endpoint_uid if role=="endpoint" else ids[role],run),set()))
    validate_acl_rows(rows)
    require(resource_empty(leaf) and O["inode"](leaf)==sample,"ACL leaf drift")
    for name,owner in A["DIRECTORIES"].items():
        directory=A["private_dir"](roles/name,ids[owner]);path=directory/"acl-canary"
        require({x.name for x in directory.iterdir()}=={"acl-canary"} and
                A["file_record"](path,256,0o600,owner=ids[owner])["sha256"]==A["sha"](body),"ACL canary drift")
        path.unlink()
        require(not list(directory.iterdir()),"ACL cleanup")
    check_runtime()
    return rows

def isolation_report(run,peer,leaf,ids,endpoint_uid,rows,marker,wire):
    require(E["runid"](run) and E["runid"](peer) and peer!=run and
            marker=={"run":run,"peer":peer,"own":"EXACT","foreign":"ENOENT"},"peer marker result")
    require(type(ids) is dict and set(ids)=={"capture","holder","signer","reader"} and
            len(set([*ids.values(),endpoint_uid]))==5 and all(type(v) is int and 200000<=v<700000 for v in [*ids.values(),endpoint_uid]),"ACL role identities")
    require(type(wire) is dict and wire==pair_wire_report(run,peer,wire.get("client"),wire.get("endpoint")),"wire report binding")
    body={"format":"AISN-M09-PAIR-ISOLATION-v1","run":run,"peer":peer,"leaf":leaf,
          "role_uids":ids,"endpoint_uid":endpoint_uid,"acl":validate_acl_rows(rows),"peer_marker":marker,"wire":wire,
          "scope":"SYNTHETIC_ACL_NETWORK_CREATION_PEER_MARKER_AND_WIRE","protected_qualification":"NOT_RUN","authority":"UNVERIFIED","coverage":"UNPROVEN"}
    return {**body,"isolation_sha256":O["digest"](body)}

def read_pair_frame(fd,size,end,*,eof=False):
    require(type(size) is int and 0<size<=36,"pair frame size")
    frame=b""
    while len(frame)<size+int(eof):
        require(select.select([fd],[],[],cell_remaining(end))[0],"pair frame timeout")
        part=os.read(fd,size+int(eof)-len(frame))
        if not part:break
        frame+=part
    require(len(frame)==size,"pair frame mismatch")
    return frame

def inner(work,leaf,host,reference_pin,run,scenario="normal",*,paired=False):
    execution_gate();scenario_spec(scenario);namespace_guard(host);leaf_ready(leaf)
    require(work.parent==pathlib.Path("/tmp") and work.name.startswith("aisn-m09-") and
            work.resolve(strict=True)==work and work.stat().st_uid==0 and stat.S_IMODE(work.stat().st_mode)==0o700,"workspace")
    require(E["runid"](run),"custody run");runs,_=E["store"]();E["private_dir"](runs/run,0)
    reference,(app,native,native_pin)=owner_reference()
    require(reference["candidate_sha256"]==reference_pin,"owner reference changed")
    runtime_pin=C["verify_staged"](A,HERE,DRIVER_FILES,work/"runtime",app)
    N["verify_source"](native,native_pin)
    cell=setup_cell(work,host,native,native_pin)
    tree=cell/"runtime";require(A["runtime_inventory"](tree)==runtime_pin,"runtime pin mismatch")
    before=sample_same_cell(cell,leaf,host)
    ids,endpoint_uid=fresh_ids();roles=A["provision_role_directories"](cell/"work"/"roles",ids)
    resource_rows=None;io_scope=None;isolation=None;acl_rows=None
    if paired:
        require(scenario=="normal","paired scenario")
        def check_acl_runtime():
            require(A["runtime_inventory"](tree)==runtime_pin,"ACL runtime drift")
            N["verify_mounted_usr"](cell/"usr",native,native_pin)
        acl_rows=run_acl_matrix(cell,leaf,roles,ids,endpoint_uid,run,check_acl_runtime)
        marker_path=write_pair_marker(cell,run)
    if scenario=="resource":
        def check_resource_runtime():
            require(A["runtime_inventory"](tree)==runtime_pin,"resource runtime drift")
            N["verify_mounted_usr"](cell/"usr",native,native_pin)
        resource_rows=run_resource_workers(cell,leaf,endpoint_uid,check_resource_runtime)
        io_scope=run_io_scope(cell,leaf,endpoint_uid,check_resource_runtime,host)
        restored=sample_same_cell(cell,leaf,host)
        O["compare_samples"](before,restored)
    args=guarded_args("endpoint",endpoint_uid,(),["/work/roles/"+n for n in A["DIRECTORIES"]],
                      "/runtime/src/scripts/t33/m09-cell-fixture.mjs","--endpoint-pair" if paired else scenario_spec(scenario)[0])
    if paired:args.append(run)
    require(A["runtime_inventory"](tree)==runtime_pin,"runtime pin mismatch")
    N["verify_mounted_usr"](cell/"usr",native,native_pin)
    p=subprocess.Popen(args,cwd="/",env=B["ENV"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                       close_fds=True,start_new_session=True,preexec_fn=lambda:enter_cell(cell,leaf))
    issued=None;retain=None;completed=False;retention_attempted=False;failure_phase="prepare";failure_code="INNER_FAILURE"
    try:
        io=BoundedCellIO(p,S["LIMIT"]);ready=io.read_ready(time.monotonic()+5);require(set(ready)=={"event","port"} and ready["event"]=="READY" and
                                          type(ready["port"]) is int and 1<=ready["port"]<=65535,"endpoint")
        issued=fixture_call(cell,leaf,"--issue",{"port":ready["port"],"role_uids":ids},runtime_pin,native,native_pin)
        require(set(issued)=={"handoff","plan_sha256","stage_sha256"},"issuer output")
        if paired:
            require(scenario=="normal","paired scenario")
            print(json.dumps({"event":"PAIR_READY","run":run,"before":before,
                "role_uids":ids,"endpoint_uid":endpoint_uid,"endpoint_ns_pid":p.pid,"port":ready["port"],
                "stage_sha256":issued["stage_sha256"],"plan_sha256":issued["plan_sha256"]},sort_keys=True),flush=True)
            # Fixed parent pipe; only the other reserved run ID is accepted.
            frame=read_pair_frame(sys.stdin.fileno(),36,time.monotonic()+75)
            require(re.fullmatch(rb"GO [0-9a-f]{32}\n",frame) is not None,"pair release mismatch")
            peer=frame[3:-1].decode("ascii");require(peer!=run,"pair peer identity")
            check_acl_runtime()
            marker=acl_child(cell,leaf,acl_args("endpoint",endpoint_uid,run,peer),{str(p.pid)})
            check_acl_runtime()
            client=acl_child(cell,leaf,wire_args(ids["capture"],run,peer),{str(p.pid)})
            endpoint=io.read_pair_isolation(time.monotonic()+5)
            wire=pair_wire_report(run,peer,client,endpoint)
            check_acl_runtime()
            isolation=isolation_report(run,peer,before["leaf"],ids,endpoint_uid,acl_rows,marker,wire)
            require(marker_path.read_bytes()==("m09-pair:"+run).encode("ascii"),"pair marker drift")
            # Hold both markers until the parent has verified both reports.
            print(json.dumps({"event":"PAIR_ISOLATION","report":isolation},sort_keys=True),flush=True)
            require(read_pair_frame(sys.stdin.fileno(),4,time.monotonic()+30,eof=True)==b"RUN\n","pair second release")
            marker_path.unlink();check_acl_runtime()
        def retain():
            nonlocal retention_attempted
            if retention_attempted:return
            retention_attempted=True
            E["retain_prefix"](E["STORE"],run,roles,ids,issued["handoff"],A["copy_closed_group"])
        backend=CellBackend(cell,leaf,p.pid,roles,tree,runtime_pin,ids,issued["handoff"],issued["plan_sha256"],native_candidate=native,native_pin=native_pin,endpoint_io=io,retain_prefix=retain,reference_pin=reference_pin,scenario="normal" if scenario=="resource" else scenario)
        result=S["_pipeline"](backend,issued["stage_sha256"])
        failure_phase=result.get("failed_phase","audit");failure_code=result.get("code","PIPELINE_DENIED")
        if scenario in FAULTS:
            proof=collect_fault(cell,leaf,roles,ids,issued,backend,result,scenario,runtime_pin,native,native_pin)
            require(R["wait_empty"](leaf) and A["runtime_inventory"](tree)==runtime_pin,"fault final readback")
            N["verify_mounted_usr"](cell/"usr",native,native_pin)
            after=sample_same_cell(cell,leaf,host)
            observation=O["compose_fault"](before,after,run=run,reference_pin=reference_pin,runtime_pin=runtime_pin,
                native_pin=native_pin,start_pin=issued["stage_sha256"],plan_pin=issued["plan_sha256"],scenario=scenario,audit=proof)
            E["record_reason"](E["STORE"],run,failure_phase,failure_code)
            print("M09_CELL_RESULT "+json.dumps({**FLAGS,"status":"FIXED_CELL_FAULT_CANDIDATE","scenario":scenario,
                "pipeline":result,"audit":proof,"role_uids":ids,"plan_sha256":issued["plan_sha256"],"stage_sha256":issued["stage_sha256"],
                "cell_observation_candidate":observation,"resource_stress":"NOT_RUN","io_enforcement":"NOT_RUN"},sort_keys=True),flush=True)
            completed=True
            return
        if scenario not in ("normal","resource"):
            proof,observed_b64=collect_negative(cell,leaf,roles,ids,issued,backend,result,retain,scenario,runtime_pin,native,native_pin)
            require(R["wait_empty"](leaf) and A["runtime_inventory"](tree)==runtime_pin,"negative final readback")
            N["verify_mounted_usr"](cell/"usr",native,native_pin)
            after=sample_same_cell(cell,leaf,host)
            observation=O["compose_negative"](before,after,run=run,reference_pin=reference_pin,runtime_pin=runtime_pin,
                native_pin=native_pin,start_pin=issued["stage_sha256"],plan_pin=issued["plan_sha256"],scenario=scenario,audit=proof)
            E["record_reason"](E["STORE"],run,failure_phase,failure_code)
            print("M09_CELL_RESULT "+json.dumps({**FLAGS,"status":"FIXED_CELL_NEGATIVE_CANDIDATE","scenario":scenario,
                "pipeline":result,"audit":proof,"observed_b64":observed_b64,"role_uids":ids,"plan_sha256":issued["plan_sha256"],"stage_sha256":issued["stage_sha256"],
                "cell_observation_candidate":observation,"resource_stress":"NOT_RUN","io_enforcement":"NOT_RUN"},sort_keys=True),flush=True)
            completed=True
            return
        require(result["status"]=="LAB_PIPELINE_COMPLETE","pipeline failed")
        failure_phase="audit";failure_code="INNER_FAILURE"
        observed=backend.observed
        require(backend.fenced and observed is not None,"missing independent fence")
        backend.quiescent()
        # Independent root-supervisor copies of final reader evidence, no key.
        audit=cell/"work"/"audit";audit.mkdir(mode=0o700)
        cp=result["checkpoint_id"]
        for src,dst,inv in (("read-db","db",A["DB"]),("read-hold","holder",{**A["HISTORY"],"latest.json":4096}),
                            ("read-artifact","artifact",{cp+".checkpoint":24*1024})):
            d=audit/dst;d.mkdir(mode=0o700)
            A["copy_closed_group"](roles/src,d,ids["reader"],0,inv)
        review={"handoff":issued["handoff"],"role_uids":ids,
                "plan_sha256":issued["plan_sha256"],"checkpoint_id":cp,"observed":observed,"fence":backend.fence_receipt,"instance":backend.instance_receipt}
        proof=fixture_call(cell,leaf,"--audit",review,runtime_pin,native,native_pin)
        require(proof.get("event")=="AUDIT" and proof.get("endpoint_capture")=="EXACT_BYTE_MATCH" and
                proof.get("checkpoint_id")==cp and proof.get("result_sha256")==result["result_sha256"] and
                proof.get("fence_sha256")==result["fence_sha256"],"audit mismatch")
        require(R["wait_empty"](leaf) and A["runtime_inventory"](tree)==runtime_pin,"final readback")
        N["verify_mounted_usr"](cell/"usr",native,native_pin)
        after=sample_same_cell(cell,leaf,host)
        observation=O["compose"](before,after,run=run,reference_pin=reference_pin,runtime_pin=runtime_pin,
            native_pin=native_pin,start_pin=result["head"]["identity"]["start_digest"],
            plan_pin=result["plan_sha256"],fence_pin=result["fence_sha256"],checkpoint=cp,result_pin=result["result_sha256"])
        resource=None
        if scenario=="resource":
            resource=O["compose_resource"](observation,resource_rows,restored,run=run,ref=reference_pin,runtime=runtime_pin,
                native=native_pin,host=host,io_scope=io_scope)
        capsule=E["stage_success"](E["STORE"],run,audit,review,proof,reference_pin,runtime_pin,A["copy_closed_group"],resource=resource)
        print("M09_CELL_RESULT "+json.dumps({**FLAGS,"status":"FIXED_CELL_PROVISIONAL","pipeline":result,
              "capsule":capsule,
              "audit":proof,"cell_observation_candidate":observation,"instance_admission":backend.instance_receipt,"limits_readback":dict(LIMITS),"resource_stress":"LOW_CAP_CANDIDATE" if resource else "NOT_RUN","io_enforcement":"NOT_RUN",
              **({"resource_candidate":resource} if resource else {}),**({"isolation_candidate":isolation} if paired else {})},sort_keys=True),flush=True)
        completed=True
    finally:
        try:stop_cell_child(p)
        finally:
            if not completed:
                # Best effort only; an already retained prefix is immutable.
                E["record_reason"](E["STORE"],run,failure_phase,failure_code)
                if retain is not None and R["wait_empty"](leaf):
                    try:retain()
                    except (RuntimeError,OSError,ValueError):pass

def stage_owned_cell(work,node,runtime_pin,app,native,native_pin):
    A["stage_runtime"](work/"runtime",node,runtime_pin)
    N["stage"](work/"native",native,native_pin)
    staged=work/"scripts"/"t33";staged.mkdir(parents=True)
    for f in DRIVER_FILES:
        dst=staged/f
        with dst.open("xb") as out:
            record=A["file_record"](HERE/f,4*1024*1024,0o400,output=out)
            require(record==app["candidate"]["drivers"][f],"driver changed during copy")
        dst.chmod(0o400)
    C["verify_staged"](A,staged,DRIVER_FILES,work/"runtime",app)
    return staged

def verify_positive_cell(result,leaf,run,reference,runtime_pin,native_pin):
    require(result.get("status")=="FIXED_CELL_PROVISIONAL" and
            result.get("pipeline",{}).get("status")=="LAB_PIPELINE_COMPLETE","positive cell result")
    require(result.get("capsule")==E["read_provisional"](E["STORE"],run) and
            result["capsule"]["checkpoint_id"]==result["pipeline"]["checkpoint_id"],"external custody pin mismatch")
    O["verify"](result["cell_observation_candidate"],run=run,reference_pin=reference["candidate_sha256"],
        runtime_pin=runtime_pin,native_pin=native_pin,start_pin=result["pipeline"]["head"]["identity"]["start_digest"],
        plan_pin=result["pipeline"]["plan_sha256"],fence_pin=result["pipeline"]["fence_sha256"],
        checkpoint=result["pipeline"]["checkpoint_id"],result_pin=result["pipeline"]["result_sha256"],leaf=leaf)

def pair_ready(rows,host,leaves,runs):
    require(len(rows)==len(leaves)==len(runs)==2 and len(set(runs))==2,"pair inventory")
    for row,leaf,run in zip(rows,leaves,runs):
        require(type(row) is dict and set(row)=={"event","run","before","role_uids","endpoint_uid","endpoint_ns_pid","port","stage_sha256","plan_sha256"} and
                row["event"]=="PAIR_READY" and row["run"]==run and E["runid"](run),"pair readiness")
        sample=row["before"]
        O["compare_samples"](sample,sample)
        require(sample["leaf"]==O["inode"](leaf) and F["ns_distinct"](host,sample["namespaces"]) and
                sample["limits"]==LIMITS,"pair cell binding")
        require(type(row["role_uids"]) is dict and set(row["role_uids"])=={"capture","holder","signer","reader"} and
                len(set([*row["role_uids"].values(),row["endpoint_uid"]]))==5 and
                all(type(u) is int and 200000<=u<700000 for u in [*row["role_uids"].values(),row["endpoint_uid"]]) and
                type(row["endpoint_ns_pid"]) is int and row["endpoint_ns_pid"]>1 and
                type(row["port"]) is int and 1<=row["port"]<=65535 and
                A["hexpin"](row["stage_sha256"]) and A["hexpin"](row["plan_sha256"]),"pair identity")
    a,b=rows;sa,sb=a["before"],b["before"]
    require(F["ns_distinct"](sa["namespaces"],sb["namespaces"]) and sa["leaf"]!=sb["leaf"] and
            sa["cell"]!=sb["cell"] and sa["mounts"]["/work"]["device"]!=sb["mounts"]["/work"]["device"] and
            a["stage_sha256"]!=b["stage_sha256"] and a["plan_sha256"]!=b["plan_sha256"] and
            not (set([*a["role_uids"].values(),a["endpoint_uid"]]) & set([*b["role_uids"].values(),b["endpoint_uid"]])),
            "pair cross-cell collision")
    return rows

def pair_endpoint_pin(row,leaf,*,proc_root=pathlib.Path("/proc")):
    leaf_ready(leaf)
    members=R["words"](leaf/"cgroup.procs")
    require(len(members)==1 and 0<int(R["read"](leaf/"pids.current"))<=int(LIMITS["pids.max"]),"pair endpoint population")
    host_pid=int(next(iter(members)));fd=os.pidfd_open(host_pid,0)
    try:
        proc=proc_root/str(host_pid)
        status=dict(line.split(":",1) for line in (proc/"status").read_text().splitlines() if ":" in line)
        ids=[int(n) for n in status["NSpid"].split()]
        require(len(ids)>=2 and ids[0]==host_pid and ids[-1]==row["endpoint_ns_pid"] and
                all([int(n) for n in status[k].split()]==[row["endpoint_uid"]]*4 for k in ("Uid","Gid")) and
                all(os.readlink(proc/"ns"/k)==v for k,v in row["before"]["namespaces"].items()) and
                not select.select([fd],[],[],0)[0] and R["words"](leaf/"cgroup.procs")==members,"pair live endpoint identity")
        return fd,host_pid
    except BaseException:
        os.close(fd);raise

def pair_report(rows,results,host,host_pids):
    require(len(rows)==len(results)==len(host_pids)==2 and len(set(host_pids))==2 and all(type(p) is int and p>1 for p in host_pids),"pair result inventory")
    checkpoints=[]
    for i,(row,result) in enumerate(zip(rows,results)):
        obs=result["cell_observation_candidate"]["observation"]
        require(obs["run"]==row["run"] and obs["before"]==row["before"] and
                obs["start_sha256"]==row["stage_sha256"] and obs["plan_sha256"]==row["plan_sha256"] and
                result["capsule"]["checkpoint_id"]==obs["checkpoint_id"],"pair result binding")
        report=result["isolation_candidate"]
        require(report==isolation_report(row["run"],rows[1-i]["run"],row["before"]["leaf"],row["role_uids"],
            row["endpoint_uid"],report["acl"],report["peer_marker"],report["wire"]),"pair isolation evidence drift")
        checkpoints.append(obs["checkpoint_id"])
    require(len(set(checkpoints))==2,"pair checkpoint collision")
    body={"format":"AISN-M09-PAIR-CANDIDATE-v1","ready":rows,"results":results,
          "host_namespaces":host,"endpoint_host_pids":host_pids,"overlap":"BOTH_ENDPOINTS_READY_BEFORE_RELEASE","marker_barrier":"BOTH_REPORTS_BEFORE_REMOVAL",
          "cleanup":"COMPLETE","host_readback":"UNCHANGED","protected_qualification":"NOT_RUN",
          **FLAGS}
    return {**body,"pair_sha256":O["digest"](body)}

def pair_capacity():
    require(R["inventory"](R["ROOT"],R["PARENT"])["status"]=="CANDIDATE_ONLY","dedicated parent unavailable")
    mem=next(int(l.split()[1])*1024 for l in pathlib.Path("/proc/meminfo").read_text().splitlines() if l.startswith("MemAvailable:"))
    require(mem>=2*1024**3,"pair host memory headroom")
    for base in (R["ROOT"],R["PARENT"]):
        for limit,current,minimum in (("memory.max","memory.current",2*1024**3),("pids.max","pids.current",160)):
            if (base/limit).is_file() and R["read"](base/limit)!="max":
                require(int(R["read"](base/limit))-int(R["read"](base/current))>=minimum,"pair parent capacity")

def cleanup_pair(owned):
    # Cleanup ALL owned cells even if the first cleanup fails. Never signal reaped ids.
    cleanup_errors=[]
    for x in reversed(owned):
        reaped=False;removed=False
        try:
            if x["p"] is not None:stop_cell_child(x["p"])
            reaped=True
        except BaseException as e:cleanup_errors.append(e)
        try:
            if x["leaf"] is not None:cleanup_leaf(x["leaf"])
            removed=True
        except BaseException as e:cleanup_errors.append(e)
        try:
            if x["work"] is not None:
                require(reaped and removed,"pair work cleanup unsafe")
                mounts=F["mount_records"](pathlib.Path("/proc/self/mountinfo").read_text().splitlines())
                require(not any(m==str(x["work"]) or m.startswith(str(x["work"])+"/") for m in mounts),"pair retained mount")
                shutil.rmtree(x["work"]);require(not x["work"].exists(),"pair workspace cleanup")
        except BaseException as e:cleanup_errors.append(e)
    require(not cleanup_errors,"pair incomplete cleanup")

def outer_pair(*,verified_reference=None):
    execution_gate()
    require(os.geteuid()==0 and os.uname().machine=="x86_64" and HERE==Q["INSTALL"],"root-installed driver chain required")
    reference,(app,native,native_pin)=owner_reference()
    require(verified_reference==reference,"verified bootstrap reference required")
    Q["verify_installed_drivers"](reference)
    runtime_pin=C["verify_source"](A,HERE,DRIVER_FILES,app);N["verify_source"](native,native_pin)
    node=pathlib.Path(app["candidate"]["node_path"]);pair_capacity()
    host=F["ns_ids"]();routes=native_routes();parent_before=R["parent_snapshot"]()
    def stop(_sig,_frame):raise KeyboardInterrupt()
    for sig in (signal.SIGTERM,signal.SIGHUP):signal.signal(sig,stop)
    owned=[];rows=[];results=[];host_pids=[];isolation_rows=[];failure=None
    try:
        # Prepare both before launching either. No arbitrary count or profile.
        for _ in range(2):
            run=secrets.token_hex(16);E["reserve"](E["STORE"],run,reference_pin=reference["candidate_sha256"],runtime_pin=runtime_pin)
            x={"run":run,"leaf":None,"work":None,"p":None};owned.append(x)
            x["leaf"]=create_leaf();x["work"]=pathlib.Path(tempfile.mkdtemp(prefix="aisn-m09-",dir="/tmp"))
            x["staged"]=stage_owned_cell(x["work"],node,runtime_pin,app,native,native_pin)
        require(owner_reference()[0]==reference,"owner reference changed");N["verify_source"](native,native_pin)
        end=time.monotonic()+150
        for x in owned:
            x["p"]=B["start"]([N["TOOL_PATHS"]["unshare"],"--mount","--net","--pid","--ipc","--fork","--kill-child=SIGKILL",
                "--propagation","private",B["PY"],"-I","-S",str(x["staged"]/"m09-cell-driver.py"),
                "--inner-pair",str(x["work"]),str(x["leaf"]),json.dumps(host),reference["candidate_sha256"],x["run"],"normal"])
            x["io"]=BoundedCellIO(x["p"],65536)
        ready_end=min(end,time.monotonic()+70)
        for x in owned:rows.append(x["io"].read_ready(ready_end))
        pair_ready(rows,host,[x["leaf"] for x in owned],[x["run"] for x in owned])
        # Bind both live processes with pidfds before releasing either pipe.
        fds=[]
        try:
            for x,row in zip(owned,rows):
                fd,pid=pair_endpoint_pin(row,x["leaf"]);fds.append(fd);host_pids.append(pid)
            require(len(set(host_pids))==2 and not select.select(fds,[],[],0)[0],"pair simultaneous endpoint identity")
            for i,x in enumerate(owned):write_request(x["p"],("GO "+owned[1-i]["run"]+"\n").encode("ascii"),ready_end,close=False)
        finally:
            for fd in fds:os.close(fd)
        isolation_end=min(end,time.monotonic()+25)
        for i,x in enumerate(owned):
            frame=x["io"].read_pair_isolation(isolation_end)
            require(type(frame) is dict and set(frame)=={"event","report"} and frame["event"]=="PAIR_ISOLATION","pair isolation frame")
            report=frame["report"];row=rows[i]
            require(report==isolation_report(row["run"],rows[1-i]["run"],row["before"]["leaf"],row["role_uids"],
                row["endpoint_uid"],report["acl"],report["peer_marker"],report["wire"]),"pair isolation frame binding")
            isolation_rows.append(report)
        # Both root supervisors still wait, so both marker paths coexist.
        for x in owned:write_request(x["p"],b"RUN\n",isolation_end)
        for i,x in enumerate(owned):
            out,err=x["io"].finish(end)
            require(out.startswith(b"M09_CELL_RESULT ") and out.count(b"\n")==1,"pair cell result")
            result=S["strict_row"](out.split(b" ",1)[1],65536)
            leaf_ready(x["leaf"]);require(R["wait_empty"](x["leaf"]),"pair post-inner leaf")
            require(result.get("isolation_candidate")==isolation_rows[i],"pair final isolation drift")
            verify_positive_cell(result,x["leaf"],x["run"],reference,runtime_pin,native_pin)
            measured=result["cell_observation_candidate"]["observation"]["after"]
            require(F["ns_distinct"](host,measured["namespaces"]) and measured["limits"]==LIMITS,"pair same-cell host binding")
            results.append(result)
    except BaseException as e:failure=e
    finally:
        cleanup_pair(owned)
        require(R["parent_snapshot"]()==parent_before and native_routes()==routes and F["ns_ids"]()==host,"pair host drift")
    if failure is not None:
        # Neither inner cell can publish a terminal success. Retain failure
        # pins for the stopped pair; staged content remains diagnostic only.
        runs,pins=E["store"]()
        for x in owned:
            if not (pins/(x["run"]+".json")).exists():
                receipt=E["publish_failure"](E["STORE"],x["run"])
                print("M09_FAILURE_PIN "+json.dumps(receipt,sort_keys=True),flush=True)
                print("M09_TERMINAL_REF "+json.dumps(E["terminal_ref"](E["STORE"],x["run"],receipt),sort_keys=True),flush=True)
        raise failure
    # Validate the aggregate before issuing any individual terminal pins.
    pair_report(rows,results,host,host_pids)
    for x,result in zip(owned,results):
        result["capsule"]=E["finalize_success"](E["STORE"],x["run"],result["capsule"],result["cell_observation_candidate"],"pair")
        result["terminal_ref"]=E["terminal_ref"](E["STORE"],x["run"],result["capsule"])
        result.update(status="FIXED_CELL_PROBE_PASS",cleanup="COMPLETE",host_readback="UNCHANGED")
    out={**pair_report(rows,results,host,host_pids),**FLAGS}
    case=aggregate_case("pair",out)
    out["aggregate_ref"]=E["publish_aggregate"](E["STORE"],"pair",[case])
    return out

def outer(*,verified_reference=None,scenario="normal"):
    execution_gate();scenario_spec(scenario)
    require(os.geteuid()==0 and os.uname().machine=="x86_64","owner root")
    require(HERE==Q["INSTALL"],"root-installed driver chain required")
    reference,(app,native,native_pin)=owner_reference()
    require(verified_reference==reference,"verified bootstrap reference required")
    Q["verify_installed_drivers"](reference)
    runtime_pin=C["verify_source"](A,HERE,DRIVER_FILES,app)
    N["verify_source"](native,native_pin)
    node=pathlib.Path(app["candidate"]["node_path"])
    host=F["ns_ids"]();routes=native_routes();parent_before=R["parent_snapshot"]()
    def stop(_sig,_frame):raise KeyboardInterrupt()
    for sig in (signal.SIGTERM,signal.SIGHUP):signal.signal(sig,stop)
    run=secrets.token_hex(16);E["reserve"](E["STORE"],run,reference_pin=reference["candidate_sha256"],runtime_pin=runtime_pin)
    leaf=None;work=None;p=None;stopped=False
    try:
        try:
            leaf=create_leaf()
            work=pathlib.Path(tempfile.mkdtemp(prefix="aisn-m09-",dir="/tmp"))
            staged=stage_owned_cell(work,node,runtime_pin,app,native,native_pin)
            require(owner_reference()[0]==reference,"owner reference changed")
            N["verify_source"](native,native_pin)
            p=B["start"]([N["TOOL_PATHS"]["unshare"],"--mount","--net","--pid","--ipc","--fork","--kill-child=SIGKILL",
                          "--propagation","private",B["PY"],"-I","-S",str(staged/"m09-cell-driver.py"),
                          "--inner",str(work),str(leaf),json.dumps(host),reference["candidate_sha256"],run,scenario])
            out,err=BoundedCellIO(p,65536).finish(time.monotonic()+90)
            require(out.startswith(b"M09_CELL_RESULT ") and out.count(b"\n")==1,"cell result")
            result=S["strict_row"](out.split(b" ",1)[1],65536)
            leaf_ready(leaf);require(R["wait_empty"](leaf),"post-inner leaf not empty")
            if scenario in FAULTS:
                require(result.get("status")=="FIXED_CELL_FAULT_CANDIDATE" and result.get("scenario")==scenario and
                    expected_fault_pipeline(result.get("pipeline"),scenario) and "capsule" not in result,"fault result")
                runs,pins=E["store"]();require(not (pins/(run+".json")).exists() and not list((runs/run).iterdir()),"fault success custody")
                proof=validate_fault_audit(result["audit"],scenario,result["stage_sha256"])
                O["verify_fault"](result["cell_observation_candidate"],leaf=leaf,run=run,
                    reference_pin=reference["candidate_sha256"],runtime_pin=runtime_pin,native_pin=native_pin,
                    start_pin=result["stage_sha256"],plan_pin=result["plan_sha256"],scenario=scenario,audit=proof)
            elif scenario not in ("normal","resource"):
                require(result.get("status")=="FIXED_CELL_NEGATIVE_CANDIDATE" and result.get("scenario")==scenario and
                    expected_negative_pipeline(result.get("pipeline"),scenario) and "capsule" not in result,"negative result")
                _,pins=E["store"]();require(not (pins/(run+".json")).exists(),"negative success pin")
                raw=base64.b64decode(result["observed_b64"],validate=True)
                require(base64.b64encode(raw).decode("ascii")==result["observed_b64"] and len(raw)<=S["LIMIT"],"negative endpoint wire")
                proof=validate_negative_audit(result["audit"],scenario,result["stage_sha256"],S["strict_row"](raw))
                O["verify_negative"](result["cell_observation_candidate"],leaf=leaf,run=run,
                    reference_pin=reference["candidate_sha256"],runtime_pin=runtime_pin,native_pin=native_pin,
                    start_pin=result["stage_sha256"],plan_pin=result["plan_sha256"],scenario=scenario,audit=proof)
            else:
                verify_positive_cell(result,leaf,run,reference,runtime_pin,native_pin)
            if scenario=="resource":
                resource=result["resource_candidate"]
                require(resource==O["compose_resource"](result["cell_observation_candidate"],resource["probes"],resource["restored"],
                    run=run,ref=reference["candidate_sha256"],runtime=runtime_pin,native=native_pin,host=host,io_scope=resource["io_scope"]),"resource report drift")
                require(E["provisional_resource_pin"](E["STORE"],run)==resource["resource_sha256"],"resource custody pin")
            measured=result["cell_observation_candidate"]["observation"]["after"]
            require(F["ns_distinct"](host,measured["namespaces"]) and measured["limits"]==LIMITS,
                    "same-cell host binding")
        finally:
            try:
                if p is not None:stop_cell_child(p)
            finally:
                if leaf is not None:cleanup_leaf(leaf)
            require(R["parent_snapshot"]()==parent_before and native_routes()==routes and F["ns_ids"]()==host,"host readback")
            if work is not None:
                mounts=F["mount_records"](pathlib.Path("/proc/self/mountinfo").read_text().splitlines())
                require(not any(m==str(work) or m.startswith(str(work)+"/") for m in mounts),"retained mounted workspace")
                shutil.rmtree(work)
                require(not work.exists(),"workspace cleanup")
            stopped=True
    except BaseException:
        if stopped and (p is None or p.returncode is not None):
            receipt=E["publish_failure"](E["STORE"],run)
            print("M09_FAILURE_PIN "+json.dumps(receipt,sort_keys=True),flush=True)
            print("M09_TERMINAL_REF "+json.dumps(E["terminal_ref"](E["STORE"],run,receipt),sort_keys=True),flush=True)
        raise
    if scenario in FAULTS:
        fault={k:result[k] for k in ("scenario","audit","role_uids","plan_sha256","stage_sha256","cell_observation_candidate")}
        fault.update(format="AISN-M09-FAULT-CUSTODY-v1",host_namespaces=host,cleanup="COMPLETE",host_readback="UNCHANGED")
        result["failure_pin"]=E["publish_failure"](E["STORE"],run,fault=fault)
    elif scenario not in ("normal","resource"):
        negative={k:result[k] for k in ("scenario","audit","observed_b64","role_uids","plan_sha256","stage_sha256","cell_observation_candidate")}
        negative.update(format="AISN-M09-NEGATIVE-CUSTODY-v1",host_namespaces=host,cleanup="COMPLETE",host_readback="UNCHANGED")
        result["failure_pin"]=E["publish_failure"](E["STORE"],run,negative=negative)
    else:
        result["capsule"]=E["finalize_success"](E["STORE"],run,result["capsule"],result["cell_observation_candidate"],scenario)
        result["status"]="FIXED_CELL_PROBE_PASS"
    result["terminal_ref"]=E["terminal_ref"](E["STORE"],run,result.get("capsule",result.get("failure_pin")))
    return {**result,**FLAGS,"host_readback":"UNCHANGED","cleanup":"COMPLETE"}

# One fixed, finite candidate schedule; each case uses the existing exact
# root-owned driver, independent run, custody, and cleanup. No retries.
SUITE_CASES=("normal","wrong-genesis","wrong-owner","duplicate-json",
             "fault-endpoint-kill","fault-fence-stall","fault-fence-overflow","resource","pair")
SUITE_FRAME_LIMIT=192*1024

def aggregate_case(case,result):
    cells=result["results"] if case=="pair" else [result]
    members=[]
    for cell in cells:
        report=cell["cell_observation_candidate"]
        ref=cell["terminal_ref"]
        require(set(ref)=={"run_id","pin_sha256"} and E["pin"](ref["pin_sha256"]) and
                ref["run_id"]==report["observation"]["run"],"terminal reference binding")
        members.append({**ref,"observation_sha256":report["observation_sha256"]})
    body={k:v for k,v in result.items() if k!="aggregate_ref"}
    wire=Q["canonical"](body)
    require(len(wire)<=SUITE_FRAME_LIMIT-1024,"aggregate case size")
    return {"case":case,"result_sha256":A["sha"](wire),"members":members,"result":body}

def suite_case(case,result,reference_pin,runtime_native,seen):
    require(case in SUITE_CASES and type(result) is dict and result.get("cleanup")=="COMPLETE" and
            result.get("host_readback")=="UNCHANGED" and all(result.get(k)==v for k,v in FLAGS.items()),
            "suite case readback")
    if case=="pair":
        require(result.get("format")=="AISN-M09-PAIR-CANDIDATE-v1" and E["pin"](result.get("pair_sha256")) and
                type(result.get("results")) is list and len(result["results"])==2,"suite pair receipt")
        cells=result["results"]
    else:cells=[result]
    rows=[]
    for cell in cells:
        report=cell["cell_observation_candidate"];obs=report["observation"];run=obs["run"]
        require(E["runid"](run) and run not in seen and run not in [r["run"] for r in rows] and
                obs["reference_sha256"]==reference_pin and E["pin"](obs["runtime_sha256"]) and
                E["pin"](obs["native_sha256"]) and report["observation_sha256"]==O["digest"](obs),"suite observation binding")
        binding=(obs["runtime_sha256"],obs["native_sha256"])
        if runtime_native is None:runtime_native=binding
        require(binding==runtime_native,"suite runtime drift")
        if case in ("normal","resource","pair"):
            receipt=cell["capsule"]
            require(cell["status"]=="FIXED_CELL_PROBE_PASS" and receipt["checkpoint_id"]==obs["checkpoint_id"] and
                    receipt.get("format")==E["PIN_FORMAT"] and receipt.get("terminal")=="COMPLETE" and
                    "failure_pin" not in cell,"suite positive result")
            if case=="resource":require(E["pin"](cell["resource_candidate"]["resource_sha256"]),"suite resource receipt")
            if case=="pair":require(E["pin"](cell["isolation_candidate"]["isolation_sha256"]),"suite isolation receipt")
        else:
            receipt=cell["failure_pin"]
            require(cell["status"]==("FIXED_CELL_FAULT_CANDIDATE" if case in FAULTS else "FIXED_CELL_NEGATIVE_CANDIDATE") and
                    cell["scenario"]==obs["scenario"]==case and obs["checkpoint_state"]=="UNKNOWN" and
                    "capsule" not in cell,"suite negative/fault result")
        require(receipt["run_id"]==run and E["pin"](receipt["manifest_sha256"]),"suite custody binding")
        rows.append({"run":run,"observation_sha256":report["observation_sha256"],
                     "custody_manifest_sha256":receipt["manifest_sha256"]})
    wire=Q["canonical"]({k:v for k,v in result.items() if k!="aggregate_ref"})
    require(len(wire)<=SUITE_FRAME_LIMIT-1024,"suite bounded result")
    return {"case":case,"result_sha256":A["sha"](wire),"runs":rows},runtime_native

def outer_suite(*,verified_reference=None):
    execution_gate()
    require(os.geteuid()==0 and HERE==Q["INSTALL"],"root-installed suite required")
    reference,_=owner_reference()
    require(reference==verified_reference,"verified bootstrap reference required")
    Q["verify_installed_drivers"](reference)
    runs,_=E["store"]()
    # Read-only capacity precheck. Every individual reservation still checks
    # its locked inventory; concurrent interference stops the suite.
    require(len(list(runs.iterdir()))+len(SUITE_CASES)+1<=E["MAX_RUNS"],"suite custody capacity")
    pin=reference["candidate_sha256"];seen=set();rows=[];aggregate_cases=[];runtime_native=None
    for case in SUITE_CASES:
        require(owner_reference()[0]==reference,"suite reference drift")
        result=outer_pair(verified_reference=reference) if case=="pair" else outer(verified_reference=reference,scenario=case)
        row,runtime_native=suite_case(case,result,pin,runtime_native,seen)
        seen.update(r["run"] for r in row["runs"]);rows.append(row)
        agg=aggregate_case(case,result)
        if case=="pair":agg["pair_ref"]=result["aggregate_ref"]
        aggregate_cases.append(agg)
        # Emit each complete bounded observation before the next case.
        # If any subsequent case stops, previous evidence remains available.
        frame=Q["canonical"]({"record":row,"result":result})
        require(len(frame)<=SUITE_FRAME_LIMIT,"suite frame limit")
        print("M09_SUITE_CASE "+frame.decode("ascii"),flush=True)
    require(owner_reference()[0]==reference and len(seen)==10,"suite final reference or inventory")
    body={**FLAGS,"format":"AISN-M09-FIXED-SUITE-CANDIDATE-v1","status":"FIXED_SCHEDULE_CANDIDATE_COMPLETE",
          "reference_sha256":pin,"runtime_sha256":runtime_native[0],"native_sha256":runtime_native[1],
          "cases":rows,"cleanup":"COMPLETE","host_readback":"UNCHANGED",
          "operational_resource_limits":"NOT_QUALIFIED","block_device_enforcement":"NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET"}
    body["aggregate_ref"]=E["publish_aggregate"](E["STORE"],"suite",aggregate_cases)
    return {**body,"suite_sha256":O["digest"](body)}

def main():
    if sys.argv[1:]==["--check"]:
        compile(GUARD,"<role guard>","exec")
        require(all((HERE/f).is_file() for f in DRIVER_FILES),"driver files")
        print("M09_CELL_STATIC "+json.dumps({**FLAGS,"status":"PASS","execution_gate":"LOCKED_PENDING_REVIEW",
              "resource_stress":"NOT_RUN","io_enforcement":"NOT_RUN","same_cell_observation":"NOT_RUN","negative_cell_scenarios":"NOT_RUN","negative_custody":"NOT_QUALIFIED","fault_scenarios":"NOT_RUN","fault_custody":"NOT_QUALIFIED","parallel_cells":"NOT_RUN","pair_acl_isolation":"NOT_RUN","pair_wire_identity":"NOT_RUN","pair_role_network_matrix":"NOT_RUN","fixed_suite":"NOT_RUN","resource_profile":"LOW_CAP_CANDIDATE_NOT_RUN","tmpfs_scope":"NOT_RUN","block_device_enforcement":"NOT_RUN_NO_APPROVED_WRITABLE_BLOCK_TARGET",
              "runtime_reference":"NOT_APPROVED","native_closure":"NOT_PINNED",
              "native_candidate":"SIGNED_REFERENCE_CANDIDATE"},sort_keys=True))
        return 0
    if len(sys.argv)==3 and sys.argv[1]=="--capture-runtime":
        require(os.geteuid()!=0,"capture must be unprivileged")
        print(json.dumps(C["capture"](A,HERE,DRIVER_FILES,pathlib.Path(sys.argv[2])),sort_keys=True))
        return 0
    if len(sys.argv)==3 and sys.argv[1] in ("--capture-native","--capture-combined"):
        try:
            node=pathlib.Path(sys.argv[2]);op=sys.argv[1]
            draft=N["capture"](node) if op=="--capture-native" else combined_draft(node)
            require(Q["sha"](Q["canonical"](draft["candidate"]))==draft["candidate_sha256"],"native draft digest")
            print(json.dumps(draft,sort_keys=True));return 0
        except (RuntimeError,OSError,ValueError) as e:
            print("M09_NATIVE_DRAFT_BLOCKED "+json.dumps({**FLAGS,"reason":str(e)[:320]},sort_keys=True))
            return 2
    execution_gate()
    if sys.argv[1:]==["--probe"]:
        raise RuntimeError("direct probe denied; root-installed bootstrap required")
    if len(sys.argv)==8 and sys.argv[1] in ("--inner","--inner-pair"):
        inner(pathlib.Path(sys.argv[2]),pathlib.Path(sys.argv[3]),json.loads(sys.argv[4]),sys.argv[5],sys.argv[6],sys.argv[7],paired=sys.argv[1]=="--inner-pair");return 0
    return 2
if __name__=="__main__":
    try:sys.exit(main())
    except (Exception,KeyboardInterrupt):
        print("M09_CELL_STOP "+json.dumps({**FLAGS,"status":"BLOCKED_OR_FAILED"},sort_keys=True))
        sys.exit(2)
