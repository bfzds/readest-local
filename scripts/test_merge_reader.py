import codecs
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).resolve().parents[1] / "merge-reader.py"


class MergeReaderTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "chapters"
        self.source.mkdir()

    def run_cli(self, *args, menu=None):
        return subprocess.run(
            [sys.executable, "-X", "utf8", SCRIPT, *args],
            cwd=self.root, input=menu, capture_output=True, encoding="utf-8",
        )

    def test_external_output_with_same_name_and_normalized_text(self):
        name = "第千章.txt"
        (self.source / name).write_bytes(codecs.BOM_UTF8 + b"A\r\n\r\n\r\n  B\n")
        (self.source / "第999章.txt").write_bytes(b"before\n")
        (self.source / "extra.txt").mkdir()
        out = self.root / name
        out.write_bytes(b"previous output")
        result = self.run_cli("--dir", self.source, "--out", out)
        self.assertEqual(result.returncode, 0, result.stderr)
        raw = out.read_bytes()
        self.assertTrue(raw.startswith(codecs.BOM_UTF8))
        self.assertEqual(raw.count(codecs.BOM_UTF8), 1)
        self.assertNotIn(b"\n", raw.replace(b"\r\n", b""))
        self.assertNotIn(b"\r", raw.replace(b"\r\n", b""))
        self.assertIn(b"A\r\n\r\n  B", raw)
        self.assertLess(raw.index(b"before"), raw.index(b"A\r\n"))

    def test_empty_input_keeps_previous_output(self):
        out = self.source / "output.txt"
        out.write_bytes(b"previous output")
        result = self.run_cli("--dir", self.source, "--out", out)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(out.read_bytes(), b"previous output")

    def test_interactive_preview_and_relative_output(self):
        (self.source / "source.txt").write_bytes(b"sample")
        out = self.source / "output.txt"
        out.write_bytes(b"previous output")
        result = self.run_cli(menu="3\nchapters\n2\noutput.txt\n4\ny\n\n0\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("待合并 1 个 txt", result.stdout)
        self.assertIn(b"sample", out.read_bytes())
        self.assertNotIn(b"previous output", out.read_bytes())
        self.assertFalse((self.root / "output.txt").exists())


if __name__ == "__main__":
    unittest.main()
