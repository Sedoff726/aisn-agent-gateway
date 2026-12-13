import copy
import json
import os
import pathlib
import runpy
import subprocess
import tempfile
import unittest
from unittest.mock import patch

BASE=pathlib.Path(__file__).resolve().parents[2]
Q=runpy.run_path(str(BASE/"scripts/t33/m09-owner-bootstrap.py"))
D=runpy.run_path(str(BASE/"scripts/t33/m09-cell-driver.py"))


class OwnerBootstrap(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.root=pathlib.Path(self.temp.name).resolve()
        self.addCleanup(self.temp.cleanup)
        self.key=self.root/"fixture.key";pub=self.root/"fixture.der"
        self.openssl("genpkey","-algorithm","ED25519","-out",str(self.key))
        self.openssl("pkey","-in",str(self.key),"-pubout","-outform","DER","-out",str(pub))
        self.c={"profile":Q["PROFILE"],"application":{"drivers":{}},
                "native":{"fixture":"unsigned until approved"}}
        self.pin=Q["sha"](Q["canonical"](self.c))
        self.authority={"format":Q["AUTH_FORMAT"],"expected_candidate_sha256":self.pin,
                        "owner_public_key_der_hex":pub.read_bytes().hex()}
        self.ref={"format":Q["FORMAT"],"candidate":self.c,"candidate_sha256":self.pin,
                  "signature_hex":self.sign(self.pin)}
    def openssl(self,*args):
        subprocess.run(["/usr/bin/openssl",*args],env={"PATH":"/usr/bin","LANG":"C","OPENSSL_CONF":"/dev/null"},
                       cwd="/",stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=10,check=True)
    def sign(self,pin):
        data=self.root/"fixture.input";sig=self.root/"fixture.sig"
        data.write_bytes(Q["signing_bytes"](pin))
        self.openssl("pkeyutl","-sign","-inkey",str(self.key),"-rawin","-in",str(data),"-out",str(sig))
        return sig.read_bytes().hex()
    def verify(self,ref=None,authority=None):
        return Q["verify_signed"](self.authority if authority is None else authority,self.ref if ref is None else ref)

    def test_real_ed25519_signature_and_independent_digest(self):
        self.assertEqual(self.verify(),self.c)
        changed=copy.deepcopy(self.ref);changed["candidate"]["native"]["fixture"]="new"
        changed["candidate_sha256"]=Q["sha"](Q["canonical"](changed["candidate"]))
        changed["signature_hex"]=self.sign(changed["candidate_sha256"])
        with self.assertRaisesRegex(RuntimeError,"independent candidate digest mismatch"):self.verify(changed)

    def test_signature_tamper_wrong_key_and_wrong_domain(self):
        bad={**self.ref,"signature_hex":("00" if self.ref["signature_hex"][:2]!="00" else "ff")+self.ref["signature_hex"][2:]}
        with self.assertRaisesRegex(RuntimeError,"owner signature mismatch"):self.verify(bad)
        other=self.root/"other.key";pub=self.root/"other.der"
        self.openssl("genpkey","-algorithm","ED25519","-out",str(other))
        self.openssl("pkey","-in",str(other),"-pubout","-outform","DER","-out",str(pub))
        with self.assertRaisesRegex(RuntimeError,"owner signature mismatch"):
            self.verify(authority={**self.authority,"owner_public_key_der_hex":pub.read_bytes().hex()})
        with self.assertRaisesRegex(RuntimeError,"invalid owner Ed25519"):
            self.verify(authority={**self.authority,"owner_public_key_der_hex":"00"*44})

    def test_unsigned_draft_and_reference_selected_key_rejected(self):
        for row in ({**self.ref,"format":Q["DRAFT"]},{**self.ref,"owner_public_key_der_hex":self.authority["owner_public_key_der_hex"]},{}):
            with self.assertRaises(RuntimeError):self.verify(row)
        for authority in ({},{**self.authority,"expected_candidate_sha256":"a"*64}):
            with self.assertRaises(RuntimeError):self.verify(authority=authority)

    def test_fixed_root_authority_and_reference_locations(self):
        self.assertEqual(str(Q["AUTHORITY"]),"/etc/aisn/m09-runtime-authority.json")
        self.assertEqual(str(Q["APPROVAL"]),"/etc/aisn/m09-runtime-approval.json")
        self.assertEqual(str(Q["INSTALL"]),"/opt/aisn/m09/scripts/t33")
        fn=Q["load_signed"]
        with patch.object(os,"geteuid",return_value=1000):
            with self.assertRaisesRegex(RuntimeError,"owner root required"):fn()
        f=self.root/"authority.json";f.write_text(json.dumps(self.authority));f.chmod(0o400)
        with self.assertRaisesRegex(RuntimeError,"unsafe owner-controlled ancestor"):
            Q["protected_bytes"](f,4096)
        requests=[]
        def fixture_bytes(path,limit):
            requests.append(path);return json.dumps(self.authority if path==Q["AUTHORITY"] else self.ref).encode()
        with patch.object(os,"geteuid",return_value=0),patch.dict(fn.__globals__,{"protected_bytes":fixture_bytes}):
            self.assertEqual(fn(),self.ref)
        self.assertEqual(requests,[Q["AUTHORITY"],Q["APPROVAL"]])

    def test_bootstrap_pins_every_driver_before_loading(self):
        data={name:("fixture "+name).encode() for name in Q["DRIVER_FILES"]}
        reference=copy.deepcopy(self.ref)
        reference["candidate"]["application"]["drivers"]={name:{"sha256":Q["sha"](raw),"bytes":len(raw),"mode":0o400}
                                                           for name,raw in data.items()}
        fn=Q["verify_installed_drivers"]
        with patch.dict(fn.__globals__,{"protected_bytes":lambda p,limit:data[p.name]}):
            self.assertTrue(fn(reference))
            data["m09-runtime-closure.py"]=b"modified"
            with self.assertRaisesRegex(RuntimeError,"installed driver pin mismatch"):fn(reference)
        self.assertEqual(set(Q["DRIVER_FILES"]),set(D["DRIVER_FILES"]))

    def test_duplicate_json_and_nonfinite_constants_rejected(self):
        with self.assertRaisesRegex(RuntimeError,"duplicate JSON key"):Q["unique"]([("format","x"),("format","y")])
        with self.assertRaisesRegex(RuntimeError,"invalid JSON constant"):Q["reject_constant"]("NaN")

    def test_bootstrap_direct_checkout_and_protected_gate_remain_locked(self):
        result=subprocess.run([os.environ.get("PYTHON","/usr/bin/python3"),"-I","-S",
                  str(BASE/"scripts/t33/m09-owner-bootstrap.py"),"--verify-only"],capture_output=True,check=False)
        self.assertEqual(result.returncode,2)
        self.assertIn(b"M09_BOOTSTRAP_DENIED",result.stdout)
        self.assertFalse(Q["BOOTSTRAP_EXECUTION_ENABLED"])
        fn=Q["main"]
        with patch.object(os,"geteuid",return_value=0),patch.dict(fn.__globals__,{
                "__file__":str(Q["INSTALL"]/"m09-owner-bootstrap.py"),
                "load_signed":lambda: self.fail("locked bootstrap must not load authority")}):
            import sys
            for mode in ("--probe","--probe-suite"):
                with patch.object(sys,"argv",["bootstrap",mode]):
                    with self.assertRaisesRegex(RuntimeError,"bootstrap execution locked"):fn()
        with self.assertRaisesRegex(RuntimeError,"execution locked"):D["execution_gate"]()


if __name__=="__main__":unittest.main()
