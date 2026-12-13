#!/usr/bin/env python3
"""R02b1 bounded Linux x86-64 native image draft; no executable loading.

The fixed cell image has no host ld.so cache, hwcaps, site packages or broad
distro bind. Host tools remain within the separately reviewed host TCB.
"""
import hashlib
import json
import os
import pathlib
import posixpath
import re
import stat
import struct

FORMAT="AISN-M09-NATIVE-DRAFT-v1"
PROFILE="M09-LINUX-X86_64-GLIBC-v1"
MAX_FILE=256*1024*1024
MAX_BYTES=512*1024*1024
MAX_ENTRIES=5000
MAX_VISITS=20000
ABI_DIR="/usr/lib/x86_64-linux-gnu"
LIBDIRS=(ABI_DIR,"/usr/lib64","/usr/lib")
HOST_TOOLS=("mount","unshare","ip","openssl")
SYSTEM_PREFIXES=("/usr/bin","/usr/sbin","/usr/lib","/usr/lib64","/bin","/sbin","/lib","/lib64")
TOOL_PATHS={"mount":"/usr/bin/mount","unshare":"/usr/bin/unshare",
            "ip":"/usr/sbin/ip","openssl":"/usr/bin/openssl"}
INTERP=("/lib64/ld-linux-x86-64.so.2","/lib/x86_64-linux-gnu/ld-linux-x86-64.so.2")
SAFE_PART=re.compile(r"[A-Za-z0-9._+@-]{1,160}\Z")
HEX=re.compile(r"[0-9a-f]{64}\Z")


def require(ok,why):
    if not ok:raise RuntimeError(why)


def canonical(x):
    return json.dumps(x,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii")


def digest(x):
    return hashlib.sha256(canonical(x)).hexdigest()


def stable(s):
    return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_ctime_ns,s.st_mtime_ns)


def safe_absolute(path):
    return (type(path) is str and 0<len(path)<=512 and path.startswith("/") and
            posixpath.normpath(path)==path and path!="/" and
            all(SAFE_PART.fullmatch(x) and x not in (".","..") for x in path[1:].split("/")))


def system_path(path):
    return safe_absolute(path) and any(path==p or path.startswith(p+"/") for p in SYSTEM_PREFIXES)


def image_path(path):
    # Cell image contains only fixed Python and setpriv, stdlib and libraries.
    return safe_absolute(path) and (path in ("/usr/bin/python3","/usr/bin/setpriv") or
        path.startswith(("/usr/lib/","/usr/lib64/")))


def owner_stat(s,owner):
    require(s.st_uid==owner and s.st_gid==owner and not s.st_mode&0o022,"unsafe native source owner or mode")


def resolve_system(root,logical,owner):
    """Resolve each system symlink in the selected root, without escaping it."""
    require(system_path(logical),"native source outside system boundary")
    root=pathlib.Path(root)
    require(root.is_absolute() and root.resolve(strict=True)==root and root.is_dir(),"native source root")
    owner_stat(root.lstat(),owner)
    pending=logical[1:].split("/");done=[];links={};hops=0
    while pending:
        name=pending.pop(0)
        if name in ("","."):continue
        if name=="..":
            require(bool(done),"native symlink escapes root")
            done.pop();continue
        require(SAFE_PART.fullmatch(name),"native symlink component")
        at="/"+"/".join([*done,name])
        require(system_path(at) or any(x.startswith(at+"/") for x in SYSTEM_PREFIXES),
                "native traversal escapes system boundary")
        q=root.joinpath(*done,name);s=q.lstat()
        if stat.S_ISLNK(s.st_mode):
            # Unix symlink mode is not meaningful; ownership and parents are.
            require(s.st_uid==s.st_gid==owner,"unsafe native symlink owner")
            target=os.readlink(q);require(len(target)<=512,"native symlink limit")
            at="/"+"/".join([*done,name]);links[at]=target
            logical_target=posixpath.normpath(target if target.startswith("/") else "/"+"/".join(done+[target]))
            require(system_path(logical_target),"native symlink escapes system boundary")
            hops+=1;require(hops<=16,"native symlink loop")
            # Preserve .. traversal order: a preceding symlink may change its
            # parent. Lexical normalization alone is not kernel path resolution.
            if target.startswith("/"):done=[]
            pending=target.split("/")+pending
        else:
            owner_stat(s,owner);done.append(name)
            if pending:require(stat.S_ISDIR(s.st_mode),"native ancestor is not directory")
    physical="/"+"/".join(done)
    require(system_path(physical),"native resolved path")
    return root.joinpath(*done),physical,links


def _read(fd,offset,size,total):
    require(type(offset) is int and type(size) is int and 0<=offset<=total and
            0<=size<=total-offset,"ELF bounds")
    data=os.pread(fd,size,offset)
    require(len(data)==size,"ELF truncated")
    return data


def elf_info(fd,size):
    """Strict ELF64 little-endian x86-64 program-header parser, no ldd/exec."""
    head=_read(fd,0,64,size)
    require(head[:7]==b"\x7fELF\x02\x01\x01","unsupported ELF class or encoding")
    etype,machine,version=struct.unpack_from("<HHI",head,16)
    phoff=struct.unpack_from("<Q",head,32)[0]
    ehsize,phentsize,phnum=struct.unpack_from("<HHH",head,52)
    require(etype in (2,3) and machine==62 and version==1 and ehsize==64 and
            phentsize==56 and 0<phnum<=128,"unsupported ELF header")
    ph=[];interp=None;dyn=None
    for i in range(phnum):
        tag,flags,off,va,pa,fs,ms,align=struct.unpack("<IIQQQQQQ",_read(fd,phoff+56*i,56,size))
        require(off<=size and fs<=size-off,"ELF segment bounds")
        if tag==1:ph.append((off,va,fs))
        if tag==3:
            require(interp is None and 1<fs<=128,"ELF interpreter")
            raw=_read(fd,off,fs,size)
            require(raw.endswith(b"\0") and b"\0" not in raw[:-1],"ELF interpreter framing")
            interp=raw[:-1].decode("ascii");require(interp in INTERP,"unsupported ELF interpreter")
        if tag==2:
            require(dyn is None and 0<fs<=1024*1024 and fs%16==0,"ELF dynamic segment")
            dyn=_read(fd,off,fs,size)
    if dyn is None:return {"interpreter":interp,"needed":[]}
    tags={};needed=[];terminated=False
    for i in range(0,len(dyn),16):
        tag,val=struct.unpack_from("<qQ",dyn,i)
        if tag==0:terminated=True;break
        # Reject dynamic side-loading, search path override and audit/filter.
        require(tag not in (15,29,0x6ffffefb,0x6ffffefc,0x7ffffffd,0x7fffffff),"unsupported ELF dynamic search or audit")
        if tag==1:needed.append(val)
        elif tag in (5,10):
            require(tag not in tags,"duplicate ELF string table tag");tags[tag]=val
    require(terminated and len(needed)<=128,"ELF dynamic framing")
    if not needed:return {"interpreter":interp,"needed":[]}
    require(set(tags)=={5,10} and 0<tags[10]<=16*1024*1024,"ELF string table")
    offsets=[off+tags[5]-va for off,va,fs in ph if va<=tags[5] and tags[5]+tags[10]<=va+fs]
    require(len(offsets)==1,"ELF string table mapping")
    table=_read(fd,offsets[0],tags[10],size);names=[]
    for n in needed:
        require(n<len(table),"ELF dependency offset")
        end=table.find(b"\0",n,min(n+161,len(table)))
        require(end>n,"ELF dependency name")
        name=table[n:end].decode("ascii")
        require(SAFE_PART.fullmatch(name) and name not in (".",".."),"unsupported ELF dependency path")
        names.append(name)
    require(len(set(names))==len(names),"duplicate ELF dependency")
    return {"interpreter":interp,"needed":sorted(names)}


def measure(path,*,owner=None,elf=False,output=None):
    """Hash and inspect the same descriptor, with before/after identity checks."""
    path=pathlib.Path(path)
    require(path.is_absolute() and path.resolve(strict=True)==path,"native file path")
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and 0<=s.st_size<=MAX_FILE,"native file limit or kind")
        if owner is not None:owner_stat(s,owner)
        info=elf_info(fd,s.st_size) if elf else None
        h=hashlib.sha256();count=0
        while True:
            data=os.read(fd,min(65536,MAX_FILE-count+1))
            if not data:break
            count+=len(data);require(count<=MAX_FILE,"native byte limit")
            h.update(data)
            if output is not None:output.write(data)
        require(count==s.st_size and stable(s)==stable(os.fstat(fd))==stable(path.lstat()),"native file changed")
        return {"sha256":h.hexdigest(),"bytes":count,"source_mode":stat.S_IMODE(s.st_mode),"elf":info}
    finally:os.close(fd)


def projected_path(logical):
    for old,new in (("/lib64/","/usr/lib64/"),("/lib/","/usr/lib/")):
        if logical.startswith(old):return new+logical[len(old):]
    return logical


class Projection:
    def __init__(self,root,owner):
        self.root=pathlib.Path(root);self.owner=owner;self.files={};self.host={};self.total=0;self.visits=0
    def resolved(self,logical):
        return resolve_system(self.root,logical,self.owner)
    def library(self,name):
        require(type(name) is str and SAFE_PART.fullmatch(name),"native dependency name")
        # No host cache, hwcap directory, RUNPATH, or agent-selected path.
        for folder in LIBDIRS:
            p=folder+"/"+name
            try:return p,self.resolved(p)
            except FileNotFoundError:continue
        raise RuntimeError("native dependency unavailable: "+name)
    def add(self,logical,*,cell,elf):
        key=projected_path(logical) if cell else logical
        records=self.files if cell else self.host
        if key in records:return
        require(image_path(key) if cell else system_path(key),"unsupported native destination")
        p,physical,links=self.resolved(logical)
        row=measure(p,owner=self.owner,elf=elf)
        require(not row["source_mode"]&0o7000 or (not cell and logical==TOOL_PATHS["mount"]),
                "unexpected native privilege bits")
        row.update({"source":logical,"resolved":physical,"links":links,
                    "mode":0o555 if row["source_mode"]&0o111 else 0o444})
        records[key]=row;self.total+=row["bytes"]
        require(len(self.files)+len(self.host)<=MAX_ENTRIES and self.total<=MAX_BYTES,"native closure limit")
        if elf:self.dependencies(row["elf"],cell)
    def dependencies(self,info,cell):
        if info["interpreter"]:self.add(info["interpreter"],cell=cell,elf=True)
        for lib in info["needed"]:
            logical,_=self.library(lib)
            self.add(logical,cell=cell,elf=True)
    def python(self):
        _,physical,_=self.resolved("/usr/bin/python3")
        require(re.fullmatch(r"/usr/bin/python3\.[0-9]{1,2}",physical) is not None,"unsupported distro Python executable")
        version=physical.rsplit("/",1)[1]
        self.add("/usr/bin/python3",cell=True,elf=True)
        self.add("/usr/bin/python3",cell=False,elf=True)
        base="/usr/lib/"+version;p,_,_=self.resolved(base)
        require(p.is_dir(),"Python standard library absent")
        # No site, user package, cached bytecode, test/UI package or build config.
        skipped={"__pycache__","site-packages","dist-packages","test","tests","idlelib","tkinter","ensurepip"}
        for parent,dirs,names in os.walk(p,followlinks=False):
            dirs[:]=sorted(d for d in dirs if d not in skipped and not d.startswith("config-"))
            self.visits+=len(dirs)+len(names);require(self.visits<=MAX_VISITS,"Python inventory limit")
            for d in dirs:
                q=pathlib.Path(parent)/d
                require(not q.is_symlink(),"unsupported Python directory symlink");owner_stat(q.lstat(),self.owner)
            for name in sorted(names):
                q=pathlib.Path(parent)/name;rel=q.relative_to(p).as_posix()
                if name=="sitecustomize.py" or not (name.endswith(".py") or name.endswith(".so")):continue
                self.add(base+"/"+rel,cell=True,elf=name.endswith(".so"))
        for rel in ("os.py","json/__init__.py","encodings/__init__.py","ctypes/__init__.py","socket.py"):
            require(base+"/"+rel in self.files,"incomplete Python standard library")
        require(any(k.startswith(base+"/lib-dynload/_ctypes.") and k.endswith(".so") for k in self.files),
                "Python ctypes extension absent")
        # A zip on CPython's fixed search path could shadow the standard library.
        zip_path="/usr/lib/"+version.replace(".","")+".zip"
        require(not os.path.lexists(self.root/zip_path.lstrip("/")),"unsupported Python zip import")
        return version
    def build(self,node):
        node=pathlib.Path(node)
        node_row=measure(node,elf=True)
        require(node_row["source_mode"]&0o111 and not node_row["source_mode"]&0o7000 and
                node_row["elf"]["interpreter"] in INTERP,"unsupported Node executable")
        version=self.python()
        self.add("/usr/bin/setpriv",cell=True,elf=True)
        seccomp,_=self.library("libseccomp.so.2");self.add(seccomp,cell=True,elf=True)
        self.dependencies(node_row["elf"],True)
        for name in HOST_TOOLS:self.add(TOOL_PATHS[name],cell=False,elf=True)
        return {"profile":PROFILE,"python":version,"node":{"path":str(node),**node_row},
                "cell_files":self.files,"host_files":self.host,"system_boundary":"ROOT_CONTROLLED_HOST_TCB"}


def capture(node):
    require(os.geteuid()!=0 and os.uname().machine=="x86_64","unprivileged x86-64 capture only")
    c=Projection(pathlib.Path("/"),0).build(pathlib.Path(node))
    return {"format":FORMAT,"candidate":c,"candidate_sha256":digest(c)}


def validate(candidate):
    require(type(candidate) is dict and set(candidate)=={"profile","python","node","cell_files","host_files","system_boundary"} and
            candidate["profile"]==PROFILE and candidate["system_boundary"]=="ROOT_CONTROLLED_HOST_TCB" and
            type(candidate["python"]) is str and re.fullmatch(r"python3\.[0-9]{1,2}",candidate["python"]),"native candidate identity")
    node=candidate["node"];require(type(node) is dict and set(node)=={"path","sha256","bytes","source_mode","elf"}
        and safe_absolute(node["path"]) and type(node["sha256"]) is str and HEX.fullmatch(node["sha256"])
        and type(node["bytes"]) is int and 0<node["bytes"]<=MAX_FILE and type(node["source_mode"]) is int
        and node["source_mode"]&0o111 and not node["source_mode"]&0o7000,"native Node record")
    def elf(x):
        require(type(x) is dict and set(x)=={"interpreter","needed"} and x["interpreter"] in (None,*INTERP)
                and type(x["needed"]) is list and len(x["needed"])<=128 and
                all(type(k) is str and SAFE_PART.fullmatch(k) and k not in (".","..") for k in x["needed"])
                and x["needed"]==sorted(set(x["needed"])),"native ELF record")
    elf(node["elf"]);require(node["elf"]["interpreter"] in INTERP,"Node interpreter")
    cell=candidate["cell_files"];host=candidate["host_files"]
    require(type(cell) is dict and type(host) is dict and 0<len(cell)+len(host)<=MAX_ENTRIES and
            {"/usr/bin/python3","/usr/bin/setpriv"}<=cell.keys() and
            {"/usr/bin/python3",*TOOL_PATHS.values()}<=host.keys(),"native file inventory")
    total=0
    for records,is_cell in ((cell,True),(host,False)):
        for path,row in records.items():
            require(image_path(path) if is_cell else system_path(path),"native record path")
            require(type(row) is dict and set(row)=={"source","resolved","links","sha256","bytes","source_mode","mode","elf"}
                    and system_path(row["source"]) and system_path(row["resolved"])
                    and (projected_path(row["source"]) if is_cell else row["source"])==path
                    and type(row["links"]) is dict and len(row["links"])<=16
                    and all(system_path(k) and type(v) is str and 0<len(v)<=512 for k,v in row["links"].items())
                    and type(row["sha256"]) is str and HEX.fullmatch(row["sha256"])
                    and type(row["bytes"]) is int and 0<=row["bytes"]<=MAX_FILE
                    and type(row["source_mode"]) is int and 0<=row["source_mode"]<=0o7777
                    and not row["source_mode"]&0o022
                    and (not row["source_mode"]&0o7000 or (not is_cell and path==TOOL_PATHS["mount"]))
                    and type(row["mode"]) is int and row["mode"]==(0o555 if row["source_mode"]&0o111 else 0o444),
                    "native file record")
            if row["elf"] is not None:elf(row["elf"])
            total+=row["bytes"];require(total<=MAX_BYTES,"native closure limit")
    # Validate that the declared graph is closed, including explicit dlopen.
    def check_graph(records,infos,is_cell):
        for info in infos:
            if info is None:continue
            if info["interpreter"]:
                k=projected_path(info["interpreter"]) if is_cell else info["interpreter"]
                require(k in records and records[k]["elf"] is not None,"missing ELF interpreter")
            for name in info["needed"]:
                require(any(d+"/"+name in records and records[d+"/"+name]["elf"] is not None for d in LIBDIRS),
                        "missing ELF dependency")
    check_graph(cell,[node["elf"],*(r["elf"] for r in cell.values())],True)
    check_graph(host,[r["elf"] for r in host.values()],False)
    require(any(d+"/libseccomp.so.2" in cell and cell[d+"/libseccomp.so.2"]["elf"] for d in LIBDIRS),"missing libseccomp dlopen target")
    require(all(cell[k]["elf"] is not None and cell[k]["mode"]==0o555 for k in ("/usr/bin/python3","/usr/bin/setpriv"))
            and all(host[k]["elf"] is not None and host[k]["mode"]==0o555 for k in ("/usr/bin/python3",*TOOL_PATHS.values())),
            "native launch executable")
    base="/usr/lib/"+candidate["python"]
    require(all(base+"/"+x in cell for x in ("os.py","json/__init__.py","encodings/__init__.py","ctypes/__init__.py","socket.py"))
            and any(k.startswith(base+"/lib-dynload/_ctypes.") and k.endswith(".so") and cell[k]["elf"] for k in cell),
            "native Python inventory")
    return digest(candidate)


def verify_source(candidate,expected_pin,*,root=pathlib.Path("/"),owner=0):
    require(validate(candidate)==expected_pin,"independent native pin mismatch")
    observed=Projection(root,owner).build(pathlib.Path(candidate["node"]["path"]))
    require(observed==candidate,"native source closure mismatch")
    return expected_pin


def _usr_inventory(usr,*,owner):
    usr=pathlib.Path(usr);require(usr.is_absolute() and usr.resolve(strict=True)==usr,"native staged root")
    files={};found=set();total=0
    for parent,dirs,names in os.walk(usr,followlinks=False):
        for d in [pathlib.Path(parent),*(pathlib.Path(parent)/x for x in dirs)]:
            s=d.lstat();require(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==owner and
                               stat.S_IMODE(s.st_mode)==0o555,"unsafe staged native directory")
            found.add(d.relative_to(usr).as_posix());require(len(found)<=MAX_ENTRIES*2,"native directory limit")
        for name in names:
            f=pathlib.Path(parent)/name;path="/usr/"+f.relative_to(usr).as_posix()
            require(image_path(path),"unexpected staged native path")
            st=f.lstat();require(stat.S_ISREG(st.st_mode) and st.st_nlink==1 and st.st_uid==st.st_gid==owner and
                stat.S_IMODE(st.st_mode) in (0o444,0o555),"unsafe staged native file")
            row=measure(f,owner=owner)
            require(row["source_mode"]==stat.S_IMODE(st.st_mode),"staged native mode changed")
            files[path]={"sha256":row["sha256"],"bytes":row["bytes"],"mode":row["source_mode"]}
            total+=row["bytes"];require(len(files)<=MAX_ENTRIES and total<=MAX_BYTES,"staged native limit")
    dirs={p.as_posix() for f in files for p in pathlib.PurePosixPath(f[len("/usr/"):]).parents}
    require(found==dirs,"unexpected staged native directory")
    return files


def staged_inventory(tree,*,owner):
    tree=pathlib.Path(tree);s=tree.lstat()
    require(tree.is_absolute() and tree.resolve(strict=True)==tree and stat.S_ISDIR(s.st_mode)
            and s.st_uid==s.st_gid==owner and stat.S_IMODE(s.st_mode)==0o555
            and {p.name for p in tree.iterdir()}=={"usr"},"unsafe native staged root")
    return _usr_inventory(tree/"usr",owner=owner)


def verify_mounted_usr(usr,candidate,expected_pin,*,owner=0):
    require(validate(candidate)==expected_pin,"independent native pin mismatch")
    expected={k:{x:r[x] for x in ("sha256","bytes","mode")} for k,r in candidate["cell_files"].items()}
    require(_usr_inventory(usr,owner=owner)==expected,"mounted native closure mismatch")
    return expected_pin

def verify_staged(tree,candidate,expected_pin,*,owner=0):
    require(validate(candidate)==expected_pin,"independent native pin mismatch")
    expected={k:{x:r[x] for x in ("sha256","bytes","mode")} for k,r in candidate["cell_files"].items()}
    require(staged_inventory(tree,owner=owner)==expected,"staged native closure mismatch")
    return expected_pin


def _stage(tree,candidate,expected_pin,*,root,source_owner,stage_owner):
    verify_source(candidate,expected_pin,root=root,owner=source_owner)
    tree=pathlib.Path(tree);require(tree.is_absolute() and tree.parent.resolve(strict=True)==tree.parent,"native stage path")
    tree.mkdir(mode=0o700)
    for path,row in sorted(candidate["cell_files"].items()):
        p,physical,links=resolve_system(root,row["source"],source_owner)
        require(physical==row["resolved"] and links==row["links"],"native source path changed")
        out=tree/path[1:];out.parent.mkdir(parents=True,exist_ok=True)
        with out.open("xb") as stream:measured=measure(p,owner=source_owner,elf=row["elf"] is not None,output=stream)
        require(measured=={k:row[k] for k in ("sha256","bytes","source_mode","elf")},"native source changed during copy")
        out.chmod(row["mode"])
    for parent,_,_ in os.walk(tree,topdown=False):pathlib.Path(parent).chmod(0o555)
    verify_staged(tree,candidate,expected_pin,owner=stage_owner)


def stage(tree,candidate,expected_pin):
    require(os.geteuid()==0,"root supervisor required")
    _stage(tree,candidate,expected_pin,root=pathlib.Path("/"),source_owner=0,stage_owner=0)
