#!/usr/bin/env python3
"""B4b finite synthetic UID separation probe. No arbitrary agent code or production keys."""
import hashlib
import json
import os
import pathlib
import runpy
import secrets
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time

HERE=pathlib.Path(__file__).resolve().parent
BASE=HERE.parents[1]
B2=runpy.run_path(str(HERE/"wsl-lab-gate.py"))
ENV=B2["ENV"];PY=B2["PY"]
FILES=(
 "scripts/t33/wsl-proof-roles.py","scripts/t33/wsl-lab-gate.py","scripts/t33/fixture-proof-role.mjs",
 "packages/broker/wire.mjs","packages/broker/journal/primitives.mjs","packages/broker/journal/storage-core.mjs",
 "packages/broker/collector/fixture-ledger.mjs","packages/broker/collector/fixture-storage.mjs",
 "packages/broker/collector/fixture-holdout.mjs","packages/broker/collector/fixture-holdout-pipe.mjs",
 "packages/broker/collector/fixture-checkpoint.mjs",
)
def emit(tag,**data):print(tag,json.dumps(data,sort_keys=True),flush=True)
def require(ok,why):
    if not ok:raise RuntimeError(why)
def sha(b):return hashlib.sha256(b).hexdigest()
def uidset(excluded=()):
    ids=set()
    while len(ids)<4:ids.update(set(B2["identity"]())-set(excluded))
    return sorted(ids)[:4]
def directory(p,uid=0,mode=0o755):
    p.mkdir();os.chown(p,uid,uid);p.chmod(mode);return p
def cfg(p,uid,**data):
    p.write_text(json.dumps({"uid":uid,**data}));os.chown(p,uid,uid);p.chmod(0o400);return str(p)
def launch(root,config,uid,fds=()):
    return subprocess.Popen(["/usr/bin/setpriv","--reuid",str(uid),"--regid",str(uid),"--clear-groups",
       "--inh-caps=-all","--ambient-caps=-all","--bounding-set=-all","--no-new-privs",
       PY,"-I","-S","-c",B2["FILTER"]+"\nimport sys; os.execv(sys.argv[1],sys.argv[1:])",
       str(root/"node"),str(root/"src/scripts/t33/fixture-proof-role.mjs"),config],
       cwd="/",env=ENV,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,close_fds=True,pass_fds=fds,text=True,start_new_session=True)
def stop(p):
    if p.returncode is None:B2["abort_group"](p)
def finish(p,event,timeout=12):
    try:
        out,err=B2["bounded_finish"](p,timeout)
        require(p.returncode==0,"role failed: "+err[-1200:])
        require(out.endswith("\n"),"incomplete terminal line")
        rows=[json.loads(line) for line in out.splitlines()]
        require(len(rows)==2 and rows[0]["event"]=="acl" and rows[1]["event"]==event,"unexpected role output")
        require(all(rows[0]["checks"].values()),"ACL denial failed")
        return rows[1],rows[0]["checks"]
    finally:stop(p)
def one(root,config,uid,event):return finish(launch(root,config,uid),event)

def copy_private(src,dst,owner,target,maxbytes):
    # Closed, exact fixed files only; validate owner, mode and link count; do not follow symlinks.
    fd=os.open(src,os.O_RDONLY|os.O_NOFOLLOW)
    try:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid==owner and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and s.st_size<=maxbytes,"unsafe snapshot source")
        with os.fdopen(os.dup(fd),"rb") as f: data=f.read(maxbytes+1)
        require(len(data)==s.st_size,"snapshot changed or oversized")
    finally:os.close(fd)
    fd=os.open(dst,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
    with os.fdopen(fd,"wb") as f:
        f.write(data);f.flush();os.fsync(f.fileno());os.fchown(f.fileno(),target,target)
    return data
def copy_history(src,dst,h,other,count,latest=False):
    names=["manifest.json",*[f"{i:04d}.anchor" for i in range(count)]]
    if latest:names.append("latest.json")
    require(set(p.name for p in src.iterdir())==set(names),"holder unexpected files")
    for n in names:copy_private(src/n,dst/n,h,other,4096)
def check_live_file(p,owner):
    s=p.lstat();require(stat.S_ISREG(s.st_mode) and s.st_uid==owner and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1,"private data permissions")

def scenario(root,ids,name):
    c,h,s,r=ids;d=directory(root/name)
    dirs={}
    for n,u in (("journal",c),("holder",h),("keys",s),("sign-db",s),("sign-hold",s),("sign-out",s),("hold-db",h),("hold-artifact",h),
                ("read-db",r),("read-hold",r),("read-artifact",r),("pc",c),("ph",h),("ps",s),("pr",r)):
        dirs[n]=directory(d/n,u,0o700)
    db=dirs["journal"]/"broker.sqlite";manifest=dirs["holder"]/"manifest.json";key=dirs["keys"]/"signer.pk8"
    out,_=one(root,cfg(dirs["ps"]/"keygen",s,role="keygen",keyDirectory=str(dirs["keys"])),s,"key")
    check_live_file(key,s);public=out["public_key"]
    start=secrets.token_hex(32);registry={"backend_id":"fixture-store","namespace":"b4b"}
    identity={**registry,"scope":"synthetic","task_id":"fixture","run_id":name,"start_digest":start}
    approval={"startDigest":start,"runId":name,"address":"1"*32,"deadline":int(time.time()*1000)+25000,"byteLimit":4096,
       "maxCalls":2,"sources":{"collector":"collector","broker":"broker","endpoint":"endpoint"},
       "steps":[{"method":m,"status":200,"responseDigest":sha(b),"retryOn":[]} for m,b in (("getGenesisHash",b"genesis"),("getAccountInfo",b"account"))]}
    base={"registry":registry,"identity":identity,"approval":approval}
    holder_base={"identity":identity,"approval":approval,"public_key":public}
    def journal(n):return {**base,"directory":str(dirs[n])}
    def holder(n):return {**holder_base,"directory":str(dirs[n])}
    def deny(**paths):return {k:str(v) for k,v in paths.items()}
    rqread,rqwrite=os.pipe();ackread,ackwrite=os.pipe()
    fds=[rqread,rqwrite,ackread,ackwrite];children=[]
    try:
        hc=cfg(dirs["ph"]/"hold",h,role="hold",holder=holder("holder"),pipe={"inputFd":rqread,"outputFd":ackwrite},denied=deny(key=key,collectorDb=db))
        cc=cfg(dirs["pc"]/"collect",c,role="collector",journal=journal("journal"),scenario=name,
               pipe={"inputFd":ackread,"outputFd":rqwrite},denied=deny(key=key,holderManifest=manifest))
        hp=launch(root,hc,h,(rqread,ackwrite));children.append(hp)
        cp=launch(root,cc,c,(ackread,rqwrite));children.append(cp)
        for fd in fds:os.close(fd)
        fds=[]
        collected,collector_acl=finish(cp,"collected");held,holder_acl=finish(hp,"held")
    finally:
        for fd in fds:os.close(fd)
        for p in reversed(children):stop(p)
    summary=collected["summary"];count=held["count"];want=1 if name=="conflict" else 2
    require(count==2+5*want and summary["revoked"] and not summary["fault"] and summary["reserved"]==want,"head count")
    require(set(p.name for p in dirs["journal"].iterdir())=={"broker.sqlite"},"live journal did not close cleanly")
    check_live_file(db,c);check_live_file(manifest,h)
    # Sole trusted supervisor copies bounded closed bytes into independently owned private dirs.
    copy_private(db,dirs["sign-db"]/"broker.sqlite",c,s,64*1024*1024)
    copy_history(dirs["holder"],dirs["sign-hold"],h,s,count)
    sr={"journal":journal("sign-db"),"holder":holder("sign-hold"),"directory":str(dirs["sign-out"])}
    sc=cfg(dirs["ps"]/"sign",s,role="sign",keyDirectory=str(dirs["keys"]),request=sr,denied=deny(collectorDb=db,holderManifest=manifest))
    signed,signer_acl=one(root,sc,s,"signed");proof=signed["result"]
    id=proof["id"];require(len(id)==64 and all(x in "0123456789abcdef" for x in id),"invalid id")
    artifact=dirs["sign-out"]/(id+".checkpoint")
    require(not (dirs["holder"]/"latest.json").exists() and not (dirs["sign-hold"]/"latest.json").exists(),"signer published latest")
    copy_private(db,dirs["hold-db"]/"broker.sqlite",c,h,64*1024*1024)
    copied=copy_private(artifact,dirs["hold-artifact"]/artifact.name,s,h,24*1024)
    require(sha(copied)==id,"checkpoint transfer mismatch")
    hr={"journal":journal("hold-db"),"holder":holder("holder"),"directory":str(dirs["hold-artifact"]),"id":id}
    hc=cfg(dirs["ph"]/"publish",h,role="publish",request=hr,denied=deny(key=key,collectorDb=db,signerArtifact=artifact))
    published,publisher_acl=one(root,hc,h,"published");require(published["result"]["id"]==id,"latest mismatch")
    latest=dirs["holder"]/"latest.json";check_live_file(latest,h)
    copy_private(db,dirs["read-db"]/"broker.sqlite",c,r,64*1024*1024)
    copy_history(dirs["holder"],dirs["read-hold"],h,r,count,latest=True)
    copy_private(artifact,dirs["read-artifact"]/artifact.name,s,r,24*1024)
    rr={"journal":journal("read-db"),"holder":holder("read-hold"),"directory":str(dirs["read-artifact"]),"expectedId":id}
    rc=cfg(dirs["pr"]/"read",r,role="read",request=rr,denied=deny(key=key,collectorDb=db,holderLatest=latest,signerArtifact=artifact))
    resolved,reader_acl=one(root,rc,r,"resolved");result=resolved["result"]
    require(result["id"]==id and result["summary"]==summary and result["authority"]=="UNVERIFIED","reader mismatch")
    require(all(x["comparison"]==("CONFLICT" if name=="conflict" else "MATCH") for x in summary["attempts"]),"comparison")
    emit("B4B_SCENARIO",status="PROBE_PASS",scenario=name,roles={"collector":c,"holder":h,"signer":s,"reader":r},
         collector_acl=collector_acl,holder_acl=holder_acl,publisher_acl=publisher_acl,signer_acl=signer_acl,reader_acl=reader_acl,
         anchor_count=count,checkpoint_state=result["checkpoint_state"],comparison=[x["comparison"] for x in summary["attempts"]],
         stale_denied=resolved["staleDenied"],missing_denied=resolved["missingDenied"],checkpoint_id=id,authority="UNVERIFIED",core_admission="NOT_RUN")

def inner(root,host_net,host_mnt):
    require(os.geteuid()==0 and os.getpid()==1 and os.readlink("/proc/self/ns/net")!=host_net and
          os.readlink("/proc/self/ns/mnt")!=host_mnt,"namespace not isolated")
    require(root.parent==pathlib.Path("/tmp") and root.name.startswith("aisn-b4-") and root.stat().st_uid==0,"invalid staging")
    B2["cmd"]("mount","--make-rprivate","/");B2["cmd"]("ip","link","set","lo","up")
    snapshot=B2["route_snapshot"]()
    require([x[1] for x in snapshot["links"]]==["lo"] and all(x.get("dev") in (None,"lo") and x.get("dst")!="default" for x in snapshot["v4"]+snapshot["v6"]),"unexpected route")
    ids=uidset();scenario(root,ids,"normal");scenario(root,uidset(ids),"conflict")
    emit("B4B_INNER",status="PROBE_PASS",interfaces=["lo"],rootfs_isolation="NOT_RUN",resource_stress="NOT_RUN")
def main():
    if sys.argv[1:]==["--check"]:
        for f in FILES:require((BASE/f).is_file(),"missing "+f)
        emit("B4B_STATIC",status="PASS",wsl="microsoft" in os.uname().release.lower(),files=len(FILES));return 0
    if len(sys.argv)==5 and sys.argv[1]=="--inner":
        inner(pathlib.Path(sys.argv[2]),sys.argv[3],sys.argv[4]);return 0
    require(len(sys.argv)==3 and sys.argv[1]=="--node" and os.geteuid()==0 and
         "microsoft" in os.uname().release.lower() and os.uname().machine=="x86_64","explicit owner WSL x86_64 sudo only")
    node=pathlib.Path(sys.argv[2]);require(node.is_absolute() and node.resolve().is_file(),"provide installed absolute Node binary")
    require(B2["filter_self_test"]()==0,"B2 filter preflight failed")
    for x in ("unshare","ip","mount","setpriv"):require(shutil.which(x,path=ENV["PATH"]),"missing "+x)
    before=B2["route_snapshot"]();net=os.readlink("/proc/self/ns/net");mnt=os.readlink("/proc/self/ns/mnt")
    root=pathlib.Path(tempfile.mkdtemp(prefix="aisn-b4-",dir="/tmp"));root.chmod(0o755)
    proc=None;ok=False;clean=False
    def interrupt(*_):raise KeyboardInterrupt
    signal.signal(signal.SIGTERM,interrupt);signal.signal(signal.SIGHUP,interrupt)
    try:
        shutil.copyfile(node.resolve(),root/"node");(root/"node").chmod(0o555)
        for f in FILES:
            src=BASE/f;dst=root/"src"/f;require(src.is_file() and not src.is_symlink(),"unsafe source "+f)
            dst.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(src,dst);dst.chmod(0o444)
        proc=B2["start"](["unshare","--mount","--net","--pid","--fork","--kill-child=SIGKILL","--propagation","private",
               PY,"-I","-S",str(root/"src/scripts/t33/wsl-proof-roles.py"),"--inner",str(root),net,mnt])
        out,err=B2["bounded_finish"](proc,70,stdout_limit=B2["OUTER_LIMIT"]);print(out,end="",flush=True)
        if err:emit("B4B_STDERR",message=err[-1500:])
        ok=proc.returncode==0
    finally:
        if proc is not None:B2["stop_owned"](proc)
        shutil.rmtree(root);clean=not root.exists();unchanged=before==B2["route_snapshot"]()
        emit("B4B_GATE",status="PROBE_PASS" if ok and clean and unchanged else "BLOCKED_OR_FAILED",cleanup_ok=clean,host_routes_unchanged=unchanged,
             combined_core_http="NOT_RUN",rootfs_isolation="NOT_RUN",full_qualification="NOT_RUN",production_operations=0)
    return 0 if ok and clean and unchanged else 2
if __name__=="__main__":
    try:raise SystemExit(main())
    except (Exception,KeyboardInterrupt) as e:
        emit("B4B_STOP",reason=str(e));raise SystemExit(2)
