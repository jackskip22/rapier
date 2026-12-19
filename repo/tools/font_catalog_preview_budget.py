#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Measure the exact local preview set with one explicit Python/zlib gzip basis."""
import argparse
import base64
import gzip
import hashlib
import json
from pathlib import Path
import platform
import zlib


def serialized(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()


def sri(data):
    return "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode()


def compressed(data):
    return len(gzip.compress(data, compresslevel=9, mtime=0))


def measure(output):
    data = (output / "manifest.json").read_bytes()
    manifest = json.loads(data)
    counts = {"names": 0, "primarySamples": 0, "unavailable": 0, "secondarySamples": 0, "italicFallbacks": 0}
    problems = {key: [] for key in ("unavailable", "nameUnavailable", "sampleUnavailable")}
    shards, largest = [], []
    for at, entry in enumerate(manifest["shards"], start=1):
        name = "previews-%04d.json" % at
        if entry["name"] != name:
            raise ValueError("unexpected preview shard identity")
        raw = (output / name).read_bytes()
        if len(raw) != entry["bytes"] or sri(raw) != entry["sri"]:
            raise ValueError("preview shard differs from its manifest pin")
        shard = json.loads(raw)
        shards.append({"first": entry["first"], "bytes": len(raw), "gzipBytes": compressed(raw)})
        for row in shard["families"]:
            preview = row["preview"]
            counts["unavailable" if preview is None else "names" if preview["kind"] == "name" else "primarySamples"] += 1
            counts["secondarySamples"] += int("sample" in row)
            counts["italicFallbacks"] += int(row.get("italicFallback") is True)
            for key, values in problems.items():
                if key in row:
                    values.append({"id": row["id"], "name": row["name"], **row[key]})
            independent = serialized(row)
            largest.append({"id": row["id"], "name": row["name"], "jsonBytes": len(independent), "gzipBytes": compressed(independent)})
    largest.sort(key=lambda row: (-row["gzipBytes"], row["id"]))
    manifest_gzip = compressed(data)
    groups = []
    for requested in dict.fromkeys((100, 300, 1000, manifest["families"])):
        included = [row for row in shards if row["first"] <= requested]
        raw_bytes = sum(row["bytes"] for row in included)
        gzip_bytes = sum(row["gzipBytes"] for row in included)
        groups.append({"families": min(requested, manifest["families"]), "complete": manifest["families"] >= requested,
                       "jsonBytes": raw_bytes, "gzipBytes": gzip_bytes,
                       "withManifestJsonBytes": raw_bytes + len(data), "withManifestGzipBytes": gzip_bytes + manifest_gzip})
    return {"schema": 1, "source": manifest["source"],
            "gzip": {"level": 9, "mtime": 0, "python": platform.python_version(), "zlib": zlib.ZLIB_RUNTIME_VERSION,
                     "estimate": "Local gzip measurements; other compressors or versions may produce different transfer sizes."},
            "manifestBytes": len(data), "manifestGzipBytes": manifest_gzip, "counts": counts, **problems,
            "independentRowEncoding": "Compact UTF-8 JSON plus LF, independently gzip-compressed; not additive to shared-dictionary shard gzip.",
            "largestRows": largest[:5], "groups": groups}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True, help="directory containing the preview manifest and shards")
    args = parser.parse_args()
    print(serialized(measure(args.out)).decode(), end="")
