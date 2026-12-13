"""Unprivileged structural tests for D2 closed snapshot handoff, no UID claim."""
import hashlib
import os
import pathlib
import runpy
import tempfile
import unittest

ROOT=pathlib.Path(__file__).resolve().parents[2]
G=runpy.run_path(str(ROOT/"scripts/t33/wsl-vig-gate.py"))

class Copy(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix="aisn-vigd2-copy-")
        self.addCleanup(self.temp.cleanup)
        self.root=pathlib.Path(self.temp.name)
        self.uid=os.getuid()
        self.source=self.root/"source";self.source.mkdir(mode=0o700)
        self.target=self.root/"target";self.target.mkdir(mode=0o700)
        self.id=hashlib.sha256(b"sealed checkpoint").hexdigest()
        for d,files in (("journal",{"broker.sqlite":b"closed bytes"}),
                        ("holder",{"manifest.json":b"manifest","0000.anchor":b"anchor","latest.json":b"latest"}),
                        ("checkpoint",{self.id+".checkpoint":b"sealed checkpoint"})):
            sub=self.source/d;sub.mkdir(mode=0o700)
            for name,body in files.items():
                p=sub/name;p.write_bytes(body);p.chmod(0o600)
        self.cp={"journal":{"directory":str(self.source/"journal"),"identity":{"start_digest":"x"}},
                 "holder":{"directory":str(self.source/"holder"),"identity":{"start_digest":"x"}},
                 "directory":str(self.source/"checkpoint"),"expectedId":self.id}
    def transfer(self):
        return G["snapshot_for_owner"](self.cp,self.uid,self.target,self.uid,1)
    def test_finite_predicate_module_is_in_both_staged_closures(self):
        for path in ("packages/evidence/finite-fixture-predicates.mjs","packages/evidence/finite-result-evidence.mjs","packages/evidence/finite-auxiliary-predicates.mjs"):
            self.assertIn(path,G["FILES"])
            self.assertIn(path,G["LIVE_FILES"])
            self.assertTrue((ROOT/path).is_file())
    def test_exact_bytes_and_pin(self):
        result=self.transfer()
        self.assertEqual(result["expectedId"],self.id)
        self.assertEqual(result["journal"]["identity"],self.cp["journal"]["identity"])
        for src in self.source.rglob("*"):
            dst=self.target/src.relative_to(self.source)
            if src.is_file():self.assertEqual(src.read_bytes(),dst.read_bytes());self.assertEqual(dst.stat().st_mode&0o777,0o600)
            else:self.assertEqual(dst.stat().st_mode&0o777,0o700)
    def test_unknown_journal_file_denied(self):
        (self.source/"journal"/"broker.sqlite-wal").write_bytes(b"live")
        with self.assertRaisesRegex(RuntimeError,"closed snapshot inventory"):self.transfer()
    def test_checkpoint_digest_denied(self):
        (self.source/"checkpoint"/(self.id+".checkpoint")).write_bytes(b"wrong")
        with self.assertRaisesRegex(RuntimeError,"checkpoint transfer"):self.transfer()

if __name__=="__main__":unittest.main()
