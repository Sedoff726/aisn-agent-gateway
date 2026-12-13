#!/usr/bin/env python3
"""Independent root-installed owner reference verifier. Verification only.

The owner must establish this bootstrap and distro Python/OpenSSL as TCB
outside mutable checkout. No install, key generation or signing CLI. Protected dispatch is source-locked.
"""
import hashlib
import json
import os
import pathlib
import re
import runpy
import stat
import subprocess
import sys

AUTHORITY=pathlib.Path("/etc/aisn/m09-runtime-authority.json")
APPROVAL=pathlib.Path("/etc/aisn/m09-runtime-approval.json")
INSTALL=pathlib.Path("/opt/aisn/m09/scripts/t33")
FORMAT="AISN-M09-OWNER-SIGNED-REFERENCE-v2"
DRAFT="AISN-M09-COMBINED-DRAFT-v2"
PROFILE="M09-FIXED-SYNTHETIC-CELL-v2"
AUTH_FORMAT="AISN-M09-OWNER-AUTHORITY-v1"
DOMAIN=b"AISN-M09-OWNER-REFERENCE-v2\0"
ED25519_PREFIX="302a300506032b6570032100"
MAX_REFERENCE=4*1024*1024
DRIVER_FILES=("m09-cell-driver.py","m09-runtime-supervisor.py","m09-runtime-adapter.py",
              "wsl-integrated-gate.py","wsl-proof-roles.py","wsl-lab-gate.py",
              "wsl-rootfs-gate.py","resource-gate.py","m09-runtime-closure.py",
              "m09-native-closure.py","m09-owner-bootstrap.py","m09-evidence-capsule.py","m09-instance-admission.py","m09-cell-observation.py")
OPENSSL="/usr/bin/openssl"
# Separate source interlock; only an independently accepted later patch may change it.
BOOTSTRAP_EXECUTION_ENABLED=False


def require(ok,why):
    if not ok:raise RuntimeError(why)


def canonical(x):
    return json.dumps(x,sort_keys=True,separators=(",",":"),ensure_ascii=True).encode("ascii")


def sha(b):return hashlib.sha256(b).hexdigest()


def hexval(x,n):return type(x) is str and len(x)==n and re.fullmatch(r"[a-f0-9]+",x) is not None


def unique(pairs):
    out={}
    for k,v in pairs:
        require(k not in out,"duplicate JSON key");out[k]=v
    return out


def stable(s):
    return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_gid,s.st_nlink,s.st_size,s.st_ctime_ns,s.st_mtime_ns)


def protected_bytes(path,limit):
    """Fixed root-owned, non-agent-writable trust anchor; no alternate CLI path."""
    path=pathlib.Path(path)
    require(path.is_absolute() and path.resolve(strict=True)==path,"unsafe owner-controlled path")
    for parent in path.parents:
        s=parent.lstat()
        require(stat.S_ISDIR(s.st_mode) and s.st_uid==s.st_gid==0 and not s.st_mode&0o022,
                "unsafe owner-controlled ancestor")
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    try:
        s=os.fstat(fd)
        require(stat.S_ISREG(s.st_mode) and s.st_uid==s.st_gid==0 and s.st_nlink==1 and
                stat.S_IMODE(s.st_mode)==0o400 and 0<s.st_size<=limit,"unsafe owner-controlled file")
        with os.fdopen(os.dup(fd),"rb") as stream:raw=stream.read(limit+1)
        require(len(raw)==s.st_size and stable(s)==stable(os.fstat(fd))==stable(path.lstat()),
                "owner-controlled file changed")
        return raw
    finally:os.close(fd)


def signing_bytes(pin):
    require(hexval(pin,64),"invalid reference digest")
    return DOMAIN+bytes.fromhex(pin)


def signature_valid(key,signature,pin):
    """OpenSSL Ed25519 verify; key/digest come from separate trusted authority."""
    require(hexval(key,88) and key.startswith(ED25519_PREFIX) and hexval(signature,128),
            "invalid owner Ed25519 key or signature")
    fds=[]
    try:
        # Anonymous seekable descriptors for OpenSSL Ed25519 one-shot input.
        for data in (bytes.fromhex(key),bytes.fromhex(signature),signing_bytes(pin)):
            fd=os.memfd_create("aisn-owner-verify",os.MFD_CLOEXEC);fds.append(fd)
            require(os.write(fd,data)==len(data),"signature input write")
            os.lseek(fd,0,os.SEEK_SET)
        keypath,sigpath,inpath=("/proc/self/fd/"+str(fd) for fd in fds)
        p=subprocess.run([OPENSSL,"pkeyutl","-verify","-pubin","-keyform","DER","-inkey",keypath,
                          "-sigfile",sigpath,"-rawin","-in",inpath],cwd="/",
                         env={"PATH":"/usr/bin:/usr/sbin","LANG":"C","LC_ALL":"C",
                              "HOME":"/","OPENSSL_CONF":"/dev/null"},
                         stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,
                         pass_fds=tuple(fds),timeout=10,check=False)
        return p.returncode==0
    finally:
        for fd in fds:os.close(fd)


def verify_signed(authority,reference):
    require(type(authority) is dict and set(authority)=={"format","expected_candidate_sha256","owner_public_key_der_hex"}
            and authority["format"]==AUTH_FORMAT and hexval(authority["expected_candidate_sha256"],64),
            "independent authority record required")
    require(type(reference) is dict and set(reference)=={"format","candidate","candidate_sha256","signature_hex"}
            and reference["format"]==FORMAT,"signed owner reference required")
    c=reference["candidate"]
    require(type(c) is dict and set(c)=={"profile","application","native"} and c["profile"]==PROFILE,
            "combined runtime candidate identity")
    raw=canonical(c);pin=reference["candidate_sha256"]
    require(len(raw)<=MAX_REFERENCE and pin==authority["expected_candidate_sha256"] and sha(raw)==pin,
            "independent candidate digest mismatch")
    require(signature_valid(authority["owner_public_key_der_hex"],reference["signature_hex"],pin),
            "owner signature mismatch")
    return c


def reject_constant(_):raise RuntimeError("invalid JSON constant")

def load_signed():
    require(os.geteuid()==0,"owner root required")
    authority=json.loads(protected_bytes(AUTHORITY,4096),object_pairs_hook=unique,parse_constant=reject_constant)
    reference=json.loads(protected_bytes(APPROVAL,MAX_REFERENCE),object_pairs_hook=unique,parse_constant=reject_constant)
    verify_signed(authority,reference)
    return reference


def verify_installed_drivers(reference):
    # This file itself must already have been independently installed and
    # invoked by the owner from INSTALL, never from an agent-writable checkout.
    app=reference["candidate"]["application"]
    require(type(app) is dict and type(app.get("drivers")) is dict and
            set(app["drivers"])==set(DRIVER_FILES),"installed driver inventory")
    for name in DRIVER_FILES:
        row=app["drivers"][name];raw=protected_bytes(INSTALL/name,4*1024*1024)
        require(row=={"sha256":sha(raw),"bytes":len(raw),"mode":0o400},"installed driver pin mismatch")
    return True


def main():
    args=sys.argv[1:]
    negative=len(args)==2 and args[0]=="--probe-negative" and args[1] in ("wrong-genesis","wrong-owner","duplicate-json")
    fault=len(args)==2 and args[0]=="--probe-fault" and args[1] in ("fault-endpoint-kill","fault-fence-stall","fault-fence-overflow")
    resource=args==["--probe-resource"]
    pair=args==["--probe-pair"]
    suite=args==["--probe-suite"]
    require((args in (["--verify-only"],["--probe"]) or negative or fault or resource or pair or suite) and os.geteuid()==0 and
            pathlib.Path(__file__).absolute()==INSTALL/"m09-owner-bootstrap.py" and
            pathlib.Path(__file__).resolve()==INSTALL/"m09-owner-bootstrap.py",
            "root-installed bootstrap required")
    if args==["--probe"] or negative or fault or resource or pair or suite:
        require(BOOTSTRAP_EXECUTION_ENABLED,"bootstrap execution locked")
    ref=load_signed();verify_installed_drivers(ref)
    if args==["--probe"] or negative or fault or resource or pair or suite:
        # Import only the separately validated, root-owned driver chain.
        driver=runpy.run_path(str(INSTALL/"m09-cell-driver.py"))
        if suite:
            result=driver["outer_suite"](verified_reference=ref)
            print("M09_SUITE_RESULT "+json.dumps(result,sort_keys=True));return 0
        result=driver["outer_pair"](verified_reference=ref) if pair else driver["outer"](verified_reference=ref,scenario=args[1] if negative or fault else "resource" if resource else "normal")
        print("M09_CELL_GATE "+json.dumps(result,sort_keys=True));return 0
    print("M09_BOOTSTRAP_SIGNATURE_MATCH "+json.dumps({
        "candidate_sha256":ref["candidate_sha256"],"status":"SIGNATURE_AND_DRIVER_PINS_MATCH",
        "authority":"UNVERIFIED","runtime_admission":"DENIED","protected_qualification":"NOT_RUN",
        "live_execution":"NOT_RUN","host_policy_changes":0,"production_operations":0},sort_keys=True))
    return 0


if __name__=="__main__":
    try:sys.exit(main())
    except (RuntimeError,OSError,ValueError,subprocess.SubprocessError):
        print("M09_BOOTSTRAP_DENIED");sys.exit(2)
