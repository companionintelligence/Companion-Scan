"""Check the Editor distribution profile and produce sandbox entitlements for codesign."""
import datetime
import os
import pathlib
import plistlib
import re
import sys


def require(value, message):
    if not value:
        raise SystemExit(message)


def read(path):
    with open(path, "rb") as source:
        return plistlib.load(source)


def entitlements(info, profile, team, build):
    bundle = info["CFBundleIdentifier"]
    require(bundle == "computer.ci.scan.desktop", "Unexpected Editor bundle ID")
    require(re.fullmatch(r"[1-9][0-9]*", build), "Invalid release build number")
    require(team and team in profile["TeamIdentifier"], "Team does not match")
    require(profile["ExpirationDate"] > datetime.datetime.now(datetime.timezone.utc).replace(tzinfo=None),
            "Expired distribution profile")
    allowed = profile["Entitlements"]
    require(not any(k in profile for k in ("ProvisionedDevices", "ProvisionsAllDevices"))
            and not allowed.get("get-task-allow") and not allowed.get("com.apple.security.get-task-allow"),
            "A store distribution profile is required")
    require(profile.get("DeveloperCertificates"), "Missing distribution certificate")
    prefix = profile["ApplicationIdentifierPrefix"][0]
    app_id = prefix + "." + bundle
    require(allowed.get("com.apple.application-identifier") == app_id, "Wrong application identifier")
    require(allowed.get("com.apple.developer.team-identifier") == team, "Wrong entitlement team")
    return {
        "com.apple.application-identifier": app_id,
        "com.apple.developer.team-identifier": team,
        "com.apple.security.app-sandbox": True,
        "com.apple.security.network.client": True,
        "com.apple.security.network.server": True,
        "com.apple.security.files.user-selected.read-write": True,
        "com.apple.security.files.downloads.read-write": True,
    }


if __name__ == "__main__":
    info, profile = map(read, sys.argv[1:3])
    target = pathlib.Path(sys.argv[3])
    app = entitlements(info, profile, os.environ["MAS_TEAM_ID"], os.environ["MAS_BUILD"])
    if sys.argv[4:] == ["--verify"]:
        require(read(target / "signed.plist") == app, "Unexpected signed entitlements")
        require((target / "signer0").read_bytes() in profile["DeveloperCertificates"],
                "Signed application certificate does not match profile")
    else:
        (target / "app.plist").write_bytes(plistlib.dumps(app))
        (target / "helper.plist").write_bytes(plistlib.dumps({
            "com.apple.security.app-sandbox": True, "com.apple.security.inherit": True,
        }))
