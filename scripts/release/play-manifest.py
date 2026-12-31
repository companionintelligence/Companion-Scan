"""Validate bundletool's base manifest dump independently of the APK."""
from pathlib import Path
import sys
import xml.etree.ElementTree as ET

ANDROID = "{http://schemas.android.com/apk/res/android}"


def verify(root, version, code):
    expected = {
        "package": "com.companionintelligence.scan",
        ANDROID + "versionCode": code,
        ANDROID + "versionName": version,
    }
    if root.tag != "manifest" or any(root.get(k) != v for k, v in expected.items()):
        raise ValueError("Unexpected Play package, version or build")
    if len(root.findall("application")) != 1:
        raise ValueError("Missing or duplicate application")
    application = root.find("application")
    for key in ("debuggable", "testOnly"):
        if application.get(ANDROID + key, "false") != "false":
            raise ValueError(f"Release cannot set {key}")
    sdk = root.find("uses-sdk")
    if sdk is None or sdk.get(ANDROID + "targetSdkVersion") != "36":
        raise ValueError("Review the Play target SDK before release")
    permissions = {node.get(ANDROID + "name") for node in root if node.tag.startswith("uses-permission")}
    # ACCESS_NETWORK_STATE is for the opt-in delivery job of a Quick capture, which waits for a network
    # (ScanDeliveryPlugin.java). Android grants it without asking, and it collects nothing to disclose.
    expected_permissions = {
        "android.permission.ACCESS_NETWORK_STATE",
        "android.permission.INTERNET", "android.permission.CAMERA", "android.permission.RECORD_AUDIO",
        "android.permission.ACCESS_FINE_LOCATION", "android.permission.ACCESS_COARSE_LOCATION",
        # The WebView needs this one too to record a Quick capture's voice note. Android grants it without asking.
        "android.permission.MODIFY_AUDIO_SETTINGS",
        "com.companionintelligence.scan.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION",
    }
    if permissions != expected_permissions:
        raise ValueError("Review the merged permissions against store disclosures")
    for service in application.findall("service"):
        types = service.get(ANDROID + "foregroundServiceType", "")
        if "location" in {value.strip() for value in types.split("|")}:
            raise ValueError("Unexpected foreground location service")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit("usage: play-manifest.py bundle-manifest.xml version build")
    verify(ET.parse(sys.stdin if sys.argv[1] == "-" else Path(sys.argv[1])).getroot(), sys.argv[2], sys.argv[3])
    print("Verified Play package, build, SDK and foreground permission boundary")
