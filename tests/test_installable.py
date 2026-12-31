"""What a phone or Mac needs to install the web app without a browser around it."""

import json
import re
import struct
import tempfile
import unittest
from pathlib import Path

try:
    from fastapi.testclient import TestClient

    from finance_tracker.api import create_app
except ImportError:
    TestClient = None

FRONTEND = Path(__file__).resolve().parent.parent / "frontend"
PUBLIC = FRONTEND / "public"
MANIFEST = json.loads((PUBLIC / "manifest.webmanifest").read_text())


class InstallFilesTests(unittest.TestCase):
    def test_the_manifest(self):
        self.assertEqual({k: MANIFEST[k] for k in ("id", "start_url", "scope", "display")},
                         {"id": "/", "start_url": "/", "scope": "/", "display": "standalone"})

    def test_icons_are_there_and_the_size_they_say(self):
        kinds = set()
        for icon in MANIFEST["icons"]:
            data = (PUBLIC / icon["src"].lstrip("/")).read_bytes()
            width, height = struct.unpack(">II", data[16:24])
            self.assertEqual(f"{width}x{height}", icon["sizes"], icon["src"])
            kinds.add((icon["purpose"], width))
        self.assertEqual(kinds, {("any", 192), ("any", 512), ("maskable", 192), ("maskable", 512)})

    def test_they_are_all_kept_for_offline(self):
        kept = re.search(r"const LOOKS = \[(.*?)\]", (PUBLIC / "sw.js").read_text(), re.S).group(1)
        kept = set(re.findall(r'"(/[^"]+)"', kept))
        self.assertEqual(kept - {"/" + f.name for f in PUBLIC.iterdir()}, set())  # nothing that's gone
        needed = {icon["src"] for icon in MANIFEST["icons"]} | {"/manifest.webmanifest", "/apple-touch-icon.png"}
        self.assertEqual(needed - kept, set())

    def test_the_status_bar_matches_the_page(self):
        styles = (FRONTEND / "src/styles.css").read_text()
        light, *dark = re.findall(r"--page: (#\w+);", styles)
        self.assertEqual(len(set(dark)), 1)
        page = (FRONTEND / "index.html").read_text()
        self.assertIn(f'content="{light}" media="(prefers-color-scheme: light)"', page)
        self.assertIn(f'content="{dark[0]}" media="(prefers-color-scheme: dark)"', page)
        self.assertIn(f'theme === "dark" ? "{dark[0]}" : "{light}"', page)
        self.assertIn(f'light: "{light}", dark: "{dark[0]}"', (FRONTEND / "src/hooks.ts").read_text())
        self.assertEqual((MANIFEST["theme_color"], MANIFEST["background_color"]), (light, light))

    @unittest.skipIf(TestClient is None, "install requirements-dev.txt to test the web API")
    def test_served_before_signing_in(self):
        with tempfile.TemporaryDirectory() as folder:
            with TestClient(create_app(str(Path(folder) / "t.db"), static_dir=PUBLIC)) as c:
                self.assertEqual(c.get("/api/goals").status_code, 401)
                manifest = c.get("/manifest.webmanifest")
                self.assertEqual((manifest.status_code, manifest.headers["content-type"]),
                                 (200, "application/manifest+json"))
                for src in [icon["src"] for icon in MANIFEST["icons"]] + ["/apple-touch-icon.png"]:
                    icon = c.get(src)
                    self.assertEqual((icon.status_code, icon.headers["content-type"]), (200, "image/png"), src)


if __name__ == "__main__":
    unittest.main()
