#!/usr/bin/env python3
"""R02a: offline draft versus independently retained local-owner reference.

No approval writer, admission or executable launch. Native TCB pinning/signature
and actual host qualification are separate, mandatory remaining gates.
"""
import json
import os
import pathlib
import re
import stat

APPROVAL=pathlib.Path("/etc/aisn/m09-runtime-approval.json")
PROFILE="M09-FIXED-SYNTHETIC-CELL"
DRAFT="AISN-M09-RUNTIME-DRAFT-v1"
APPROVED="AISN-M09-OWNER-REFERENCE-v1"
MAX_REFERENCE=4*1024*1024
# Independent activation interlock; signed native candidate code is not qualification.
NATIVE_CLOSURE_IMPLEMENTED=False


def require(ok,why):
    if not ok:raise RuntimeError(why)


def driver_records(A,here,names,*,staged=False):
    here=A["root_path"](here)
    if staged:
        require({p.name for p in here.iterdir()}==set(names),"staged driver inventory")
        for p in (here,here.parent,here.parent.parent):
            st=p.lstat()
            require(stat.S_ISDIR(st.st_mode) and st.st_uid==st.st_gid==0 and
                    not st.st_mode&0o022,"unsafe staged driver ancestor")
    return {f:A["file_record"](here/f,4*1024*1024,0o400,owner=0 if staged else None)
            for f in names}


def capture(A,here,names,node):
    node=pathlib.Path(node)
    runtime=A["projected_runtime"](node)
    candidate={"profile":PROFILE,"node_path":str(node),"runtime":runtime,
               "drivers":driver_records(A,here,names),"native_closure":"NOT_PINNED"}
    return {"format":DRAFT,"candidate":candidate,"candidate_sha256":A["sha"](A["canonical"](candidate))}


def validate_reference(A,names,reference):
    require(type(reference) is dict and set(reference)=={"format","candidate","candidate_sha256"}
            and reference["format"]==APPROVED,"independent owner reference required")
    c=reference["candidate"]
    require(type(c) is dict and set(c)=={"profile","node_path","runtime","drivers","native_closure"}
            and c["profile"]==PROFILE and c["native_closure"]=="NOT_PINNED","unsupported runtime reference")
    path=c["node_path"]
    require(type(path) is str and len(path)<=4096 and pathlib.Path(path).is_absolute()
            and str(pathlib.Path(path))==path and ".." not in pathlib.Path(path).parts,
            "invalid Node reference path")
    A["validate_runtime_records"](c["runtime"])
    drivers=c["drivers"]
    require(type(drivers) is dict and set(drivers)==set(names),"driver reference inventory")
    for row in drivers.values():
        require(type(row) is dict and set(row)=={"sha256","bytes","mode"} and
                A["hexpin"](row["sha256"]) and type(row["bytes"]) is int and
                0<row["bytes"]<=4*1024*1024 and type(row["mode"]) is int and
                row["mode"]==0o400,"invalid driver reference")
    require(A["hexpin"](reference["candidate_sha256"]) and
            A["sha"](A["canonical"](c))==reference["candidate_sha256"],"owner reference digest mismatch")
    return c


def _unique_pairs(pairs):
    out={}
    for k,v in pairs:
        require(k not in out,"duplicate reference key");out[k]=v
    return out


def _read_owner_reference(path,owner):
    """Fixed root-controlled filesystem trust anchor (testable with a fixture UID).
    Parent directories are not agent-writable; no symlinks or hardlinks.
    """
    path=pathlib.Path(path)
    require(path.is_absolute() and path.resolve(strict=True)==path,"unsafe owner reference path")
    for parent in path.parents:
        st=parent.lstat()
        require(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,
                "unsafe owner reference ancestor")
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        st=os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_uid==st.st_gid==owner and st.st_nlink==1 and
                stat.S_IMODE(st.st_mode)==0o400 and 0<st.st_size<=MAX_REFERENCE,
                "unsafe owner reference file")
        with os.fdopen(os.dup(fd),"rb") as stream:raw=stream.read(MAX_REFERENCE+1)
        end=os.fstat(fd);current=path.lstat()
        def identity(s):
            return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_ctime_ns,s.st_mtime_ns)
        require(len(raw)==st.st_size and identity(st)==identity(end)==identity(current),"owner reference changed")
        return json.loads(raw,object_pairs_hook=_unique_pairs)
    finally:os.close(fd)


def load_reference(A,names):
    require(os.geteuid()==0,"owner root required")
    raise RuntimeError("unsigned v1 owner reference retired; signed combined reference required")


def verify_source(A,here,names,reference):
    c=validate_reference(A,names,reference)
    observed=capture(A,here,names,c["node_path"])
    require(observed["candidate"]==c and observed["candidate_sha256"]==reference["candidate_sha256"],
            "approved source closure mismatch")
    return A["validate_runtime_records"](c["runtime"])


def verify_staged(A,here,names,tree,reference):
    c=validate_reference(A,names,reference)
    require(driver_records(A,here,names,staged=True)==c["drivers"],"approved staged driver mismatch")
    expected=A["validate_runtime_records"](c["runtime"])
    require(A["runtime_inventory"](tree)==expected,"approved staged runtime mismatch")
    return expected
