#!/usr/bin/env python3
"""Check exact signed APKs, not source manifests. Does not claim device/OAuth/backup execution.

Requires Android SDK apkanalyzer + apksigner on PATH and kotlinc + java + node. Uses the SAME permission
policy as the mandatory Gradle MERGED_MANIFEST transform. Never changes either APK.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def run(*args: str) -> str:
    result = subprocess.run(args, capture_output=True, text=True, timeout=120)
    if result.returncode:
        raise RuntimeError(f"{args[0]} failed ({result.returncode}): {result.stderr.strip()}")
    return result.stdout.strip()


def signer(output: str) -> str:
    values = re.findall(r"^Signer #\d+ certificate SHA-256 digest: ([0-9a-fA-F]{64})$", output, re.M)
    if len(values) != 1:
        raise ValueError("Require exactly one APK signer, not unsigned/multiple/stamp-only evidence")
    return values[0].lower()


def verify_setup_assets(archive: ZipFile, expected: dict[str, dict]) -> None:
    assets = [entry for entry in archive.infolist() if entry.filename.startswith("assets/") and not entry.is_dir()]
    if len(assets) != len(expected) or {entry.filename for entry in assets} != set(expected):
        raise ValueError("Companion assets differ from the reviewed list")
    for entry in assets:
        row = expected[entry.filename]
        data = archive.read(entry)
        if len(data) != row["bytes"] or hashlib.sha256(data).hexdigest() != row["sha256"]:
            raise ValueError(f"Companion setup asset differs from its source: {entry.filename}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rapier", required=True, type=Path)
    parser.add_argument("--sync", required=True, type=Path)
    parser.add_argument("--expected-certificate", required=True, help="Trusted installed app-signing SHA-256 (not upload-key guess)")
    parser.add_argument("--receipt", required=True, type=Path)
    args = parser.parse_args()
    if args.receipt.resolve() in {args.rapier.resolve(), args.sync.resolve()}:
        parser.error("--receipt must not name either APK")
    args.receipt.unlink(missing_ok=True)
    expected = args.expected_certificate.replace(":", "").lower()
    if not re.fullmatch(r"[0-9a-f]{64}", expected):
        parser.error("--expected-certificate must be a SHA-256 certificate fingerprint")
    for tool in ("apkanalyzer", "apksigner", "kotlinc", "java", "node"):
        if not shutil.which(tool):
            raise RuntimeError(f"Required tool absent: {tool}; no release receipt written")
    products = (ROOT / "family/products.mjs").as_uri()
    identities = json.loads(run("node", "--input-type=module", "-e",
        "import {familyProduct, ANDROID_SYNC_IDENTITY} from " + json.dumps(products) + ";"
        "console.log(JSON.stringify({rapier:familyProduct('android-rapier').identity.id,sync:ANDROID_SYNC_IDENTITY.id}))"))
    records = {}
    with tempfile.TemporaryDirectory(prefix="rapier-release-boundary-") as temporary:
        scratch = Path(temporary)
        jar = scratch / "permissions.jar"
        run("kotlinc", str(ROOT / "android/buildSrc/src/main/kotlin/ManifestPolicy.kt"),
            str(ROOT / "android/buildSrc/tests/CheckPackagePermissions.kt"), "-include-runtime", "-d", str(jar))
        expected_assets: dict[str, dict] = {}
        for side, apk in (("rapier", args.rapier), ("sync", args.sync)):
            apk = apk.resolve(strict=True)
            manifest = run("apkanalyzer", "manifest", "print", str(apk))
            application_id = run("apkanalyzer", "manifest", "application-id", str(apk))
            permissions = run("apkanalyzer", "manifest", "permissions", str(apk))
            permission_file = scratch / f"{side}-permissions.txt"
            permission_file.write_text(permissions + "\n")
            policy = run("java", "-jar", str(jar), side, application_id, str(permission_file))
            actual_signer = signer(run("apksigner", "verify", "--print-certs", str(apk)))
            if actual_signer != expected:
                raise ValueError(f"{side}: signer does not match the trusted certificate")
            version_name = run("apkanalyzer", "manifest", "version-name", str(apk))
            version_code = int(run("apkanalyzer", "manifest", "version-code", str(apk)))
            if version_code < 1 or not re.fullmatch(r"\d+\.\d+\.\d+(?:-debug|-alpha)?", version_name) or version_name.startswith("0.0.0"):
                raise ValueError(f"{side}: missing real application version")
            if side == "sync":
                with ZipFile(apk) as archive:
                    verify_setup_assets(archive, expected_assets)
            with apk.open("rb") as file:
                artifact_hash = hashlib.file_digest(file, "sha256").hexdigest()
            records[side] = {"apk": apk.name, "bytes": apk.stat().st_size,
                "sha256": artifact_hash,
                "certificateSha256": actual_signer, "applicationId": application_id,
                "versionName": version_name, "versionCode": version_code,
                "permissions": permissions.splitlines(), "policy": policy,
                "decodedManifestSha256": hashlib.sha256(manifest.encode()).hexdigest()}
        if records["sync"]["applicationId"] != identities["sync"] + records["rapier"]["applicationId"].removeprefix(identities["rapier"]):
            raise ValueError("The APK build variants do not pair")
    receipt = {"kind": "rapier-signed-apk-boundary-v1", "apkChecks": "passed", "artifacts": records,
        "notMeasured": ["installed permission grants or separate UIDs", "real Binder calls or attacker rejection",
            "compiled backup resource behavior", "private-file isolation", "OAuth/provider transfers or credentials",
            "vault-key isolation under compromise", "conflict/recovery UX"]}
    args.receipt.parent.mkdir(parents=True, exist_ok=True)
    args.receipt.write_text(json.dumps(receipt, indent=2) + "\n")
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError) as error:
        raise SystemExit(f"REFUSED: {error}")
