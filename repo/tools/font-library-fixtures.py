#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Prepare full, pinned font fixtures for check-font-library.mjs in scratch.

Install the two encoder dependencies first:
    python3 -m pip install fonttools==4.61.1 Brotli==1.2.1
    python3 repo/tools/font-library-fixtures.py --out /tmp/font-library-fixtures

No subsets, installed fonts, browser credentials, or API keys are used.
"""
import argparse
import hashlib
import json
import urllib.request
from pathlib import Path

import brotli
import fontTools
from fontTools.ttLib import TTFont


def digest(data):
    return hashlib.sha384(data).hexdigest()


def verified(path, expected):
    if not path.is_file():
        return None
    data = path.read_bytes()
    return data if len(data) == expected["bytes"] and digest(data) == expected["sha384"] else None


def obtain(directory, spec):
    path = directory / spec["name"]
    data = verified(path, spec)
    if data is None:
        request = urllib.request.Request(spec["url"], headers={"User-Agent": "Rapier font fixture preparation"})
        with urllib.request.urlopen(request, timeout=60) as response:
            data = response.read(spec["bytes"] + 1)
        if len(data) != spec["bytes"] or digest(data) != spec["sha384"]:
            raise RuntimeError("The pinned source changed: " + spec["name"])
        path.write_bytes(data)
    return path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    pins = json.loads((Path(__file__).resolve().parent / "fixtures/font-library/sources.json").read_text())
    if fontTools.__version__ != pins["encoder"]["fontTools"] or brotli.__version__ != pins["encoder"]["brotli"]:
        raise RuntimeError("Use fonttools==4.61.1 and Brotli==1.2.1 for these fixture pins.")
    output = args.out.resolve()
    output.mkdir(parents=True, exist_ok=True)
    families = []
    for family in pins["families"]:
        directory = output / family["directory"]
        directory.mkdir(exist_ok=True)
        license_spec = family["license"]
        license_path = obtain(directory, license_spec)
        files = []
        for spec in family["files"]:
            source_path = obtain(directory, spec)
            path = source_path.with_suffix(".woff2")
            with TTFont(source_path, recalcTimestamp=False) as before:
                expected = spec["woff2"]
                data = verified(path, expected)
                if data is None:
                    before.flavor = "woff2"
                    before.save(path)
                    data = path.read_bytes()
                with TTFont(path, recalcTimestamp=False) as after:
                    if before.getBestCmap() != after.getBestCmap() or before["maxp"].numGlyphs != after["maxp"].numGlyphs:
                        raise RuntimeError("WOFF2 changed font coverage: " + spec["name"])
                axes = [{"tag": axis.axisTag, "min": axis.minValue, "default": axis.defaultValue, "max": axis.maxValue}
                        for axis in before["fvar"].axes] if "fvar" in before else []
                if len(data) != expected["bytes"] or digest(data) != expected["sha384"]:
                    raise RuntimeError("WOFF2 encoder bytes changed: " + spec["name"])
                files.append({"path": str(path), "filename": path.name, "sourcePath": str(source_path),
                              "sourceUrl": spec["url"], "sourceBytes": spec["bytes"], "sourceSha384": spec["sha384"],
                              "bytes": len(data), "sha384": digest(data), "axes": axes,
                              "cmapCodepoints": len(before.getBestCmap()), "glyphs": before["maxp"].numGlyphs,
                              "encoding": "Full pinned upstream font encoded with fontTools 4.61.1 and Brotli 1.2.1; cmap and glyph count unchanged"})
        families.append({"family": family["name"], "sourceCommit": pins["sourceRevision"],
                         "licenses": [{"path": str(license_path), "source": license_spec["url"],
                                       "bytes": license_spec["bytes"], "sha384": license_spec["sha384"]}], "files": files})
        print(family["name"] + ": " + str(sum(file["bytes"] for file in files)) + " WOFF2 bytes", flush=True)
    manifest = {"purpose": "Full pinned upstream font proof fixtures; seven selected files, not a production catalog", "families": families}
    (output / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
