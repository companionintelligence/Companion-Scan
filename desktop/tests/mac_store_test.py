"""Synthetic distribution profiles. No Apple account or signing keys required."""
from datetime import datetime
from pathlib import Path
import runpy
import unittest


entitlements = runpy.run_path(str(Path(__file__).resolve().parents[2] /
                                  "scripts/native/mac-store-entitlements.py"))["entitlements"]


class MacStore(unittest.TestCase):
    def setUp(self):
        self.info = {"CFBundleIdentifier": "computer.ci.scan.desktop"}
        self.profile = {
            "TeamIdentifier": ["TEAM"], "ApplicationIdentifierPrefix": ["APP"],
            "ExpirationDate": datetime(2100, 1, 1), "DeveloperCertificates": [b"fixture"],
            "Entitlements": {
                "com.apple.application-identifier": "APP.computer.ci.scan.desktop",
                "com.apple.developer.team-identifier": "TEAM",
            },
        }

    def test_sandbox(self):
        values = entitlements(self.info, self.profile, "TEAM", "1")
        self.assertTrue(values["com.apple.security.app-sandbox"])
        self.assertNotIn("com.apple.security.device.camera", values)
        self.assertNotIn("com.apple.security.get-task-allow", values)

    def test_refusals(self):
        for delta in ({"ExpirationDate": datetime(2000, 1, 1)}, {"ProvisionedDevices": []},
                      {"ProvisionsAllDevices": True}, {"TeamIdentifier": ["other"]},
                      {"DeveloperCertificates": []}, {"ApplicationIdentifierPrefix": ["other"]},
                      {"Entitlements": dict(self.profile["Entitlements"], **{"get-task-allow": True})}):
            with self.subTest(delta=delta), self.assertRaises(SystemExit):
                entitlements(self.info, {**self.profile, **delta}, "TEAM", "1")
        with self.assertRaises(SystemExit):
            entitlements(self.info, self.profile, "TEAM", "0")


if __name__ == "__main__":
    unittest.main()
