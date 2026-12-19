#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Acquire full pinned Google Fonts sources and encode a resumable WOFF2 catalog.

Python 3.10+, fontTools 4.61.1 and Brotli 1.2.1 are required for inspection.
The native Google WOFF2 encoder is supplied explicitly. Its adjacent JSON receipt
must contain sourceRevision, sha384 and brotliVersion; the executable is hashed
before use. This tool never subsets, instantiates variable fonts, or publishes.

Public website popularity can contain ties. sourceRank preserves Google's value;
popularityOrdinal is the position after sorting by (popularity, family name).
Missing canonical sources/licenses and existing intake size/embedding refusals
are explicit eligibility exclusions. Network, integrity, decoding and encoding
errors fail the run rather than alter selection.
"""

import argparse
import base64
import concurrent.futures
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import struct
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request

from fontTools.ttLib import TTFont


METADATA_URL = "https://fonts.google.com/metadata/fonts"
LICENSE_NAMES = {"OFL.TXT", "LICENSE.TXT", "LICENCE.TXT", "UFL.TXT", "APACHE.TXT"}
MAX_SOURCE_BYTES = 128 * 1024 * 1024
MAX_WOFF2_BYTES = 32 * 1024 * 1024
MAX_DECODED_BYTES = 32 * 1024 * 1024
MAX_FAMILY_BYTES = 128 * 1024 * 1024


class IneligibleFamily(ValueError):
    def __init__(self, reason, **evidence):
        super().__init__(reason)
        self.details = {"reason": reason, **evidence}


def digest(data):
    return hashlib.sha384(data).hexdigest()


def utc_now():
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def atomic_write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        handle.write(data)
    temporary.replace(path)


def write_json(path, value):
    atomic_write(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode())


def get_bytes(url, maximum):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "Rapier-font-catalog/1"})
            with urllib.request.urlopen(request, timeout=90) as response:
                data = response.read(maximum + 1)
            if len(data) > maximum:
                raise ValueError("response exceeds byte limit: " + url)
            return data
        except (OSError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(attempt + 1)


def git_blob_sha(data):
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()


class Producer:
    def __init__(self, args):
        self.work = args.work.resolve()
        self.work.mkdir(parents=True, exist_ok=True)
        self.revision = args.revision
        self.encoder_path = args.encoder.resolve()
        receipt = json.loads(Path(str(self.encoder_path) + ".json").read_text())
        self.encoder = {key: receipt[key] for key in ("sourceRevision", "sha384", "brotliVersion")}
        if not re.fullmatch(r"[0-9a-f]{40}", self.encoder["sourceRevision"]):
            raise ValueError("encoder sourceRevision must be a full Git commit SHA")
        if not re.fullmatch(r"\d+\.\d+\.\d+", self.encoder["brotliVersion"]):
            raise ValueError("encoder receipt requires the actual Brotli encoder version")
        if digest(self.encoder_path.read_bytes()) != self.encoder["sha384"]:
            raise ValueError("encoder executable differs from its adjacent receipt")

        metadata_path = self.work / "metadata.json"
        if args.metadata:
            metadata_bytes = args.metadata.read_bytes()
        elif metadata_path.exists():
            metadata_bytes = metadata_path.read_bytes()
        else:
            metadata_bytes = get_bytes(METADATA_URL, 16 * 1024 * 1024)
        metadata_json = json.loads(metadata_bytes)
        rows = metadata_json["familyMetadataList"]
        names = [row["family"] for row in rows]
        if len(set(names)) != len(names):
            raise ValueError("website metadata contains duplicate family names")
        for row in rows:
            rank = row.get("popularity")
            if isinstance(rank, bool) or not isinstance(rank, int) or not 0 <= rank <= 10000:
                raise ValueError("website family lacks an integer popularity value in 0..10000: " + row["family"])
        self.ordered = sorted(rows, key=lambda row: (row["popularity"], row["family"]))
        metadata_sha = digest(metadata_bytes)
        metadata_receipt = self.work / "metadata-receipt.json"
        old = json.loads(metadata_receipt.read_text()) if metadata_receipt.exists() else {}
        self.metadata = {
            "url": METADATA_URL,
            "sha384": metadata_sha,
            "capturedAt": old.get("capturedAt", utc_now()) if old.get("sha384") == metadata_sha else utc_now(),
        }
        self.additions = []
        if args.addition_pin:
            pin = json.loads(args.addition_pin)
            metadata_sri = "sha384-" + base64.b64encode(hashlib.sha384(metadata_bytes).digest()).decode()
            if (not isinstance(pin, dict) or pin.get("revision") != self.revision
                    or pin.get("metadataSri") != metadata_sri
                    or not isinstance(pin.get("families"), list) or not pin["families"]):
                raise ValueError("curated additions do not match the pinned source and metadata")
            seen = set()
            for entry in pin["families"]:
                if not isinstance(entry, dict):
                    raise ValueError("invalid curated addition")
                position = entry.get("sourcePosition")
                if isinstance(position, bool) or not isinstance(position, int) or not 1 <= position <= len(self.ordered):
                    raise ValueError("invalid curated addition source position")
                row = self.ordered[position - 1]
                stable_id = "gf-" + hashlib.sha256(row["family"].encode()).hexdigest()[:24]
                if (entry.get("name") != row["family"] or entry.get("sourceRank") != row["popularity"]
                        or entry.get("id") != stable_id or row["family"] in seen):
                    raise ValueError("curated addition identity or source rank does not match")
                seen.add(row["family"])
                self.additions.append(entry)
            if args.limit + len(self.additions) > 10000:
                raise ValueError("ranked families and curated additions exceed the catalog limit")
        atomic_write(metadata_path, metadata_bytes)
        write_json(metadata_receipt, self.metadata)

        tree_path = self.work / "tree.json"
        if tree_path.exists():
            tree = json.loads(tree_path.read_bytes())
        else:
            tree_bytes = get_bytes(
                "https://api.github.com/repos/google/fonts/git/trees/" + self.revision + "?recursive=1",
                32 * 1024 * 1024,
            )
            tree = json.loads(tree_bytes)
            atomic_write(tree_path, tree_bytes)
        if tree.get("truncated") is not False or tree.get("sha") != self.revision:
            raise ValueError("tree must be complete and bound to the requested pinned revision")
        self.tree = {}
        for entry in tree["tree"]:
            path = entry["path"]
            parts = PurePosixPath(path).parts
            if path.startswith("/") or ".." in parts or "\\" in path or "\0" in path:
                raise ValueError("unsafe source tree path")
            if entry["type"] == "blob":
                if not re.fullmatch(r"[0-9a-f]{40}", entry["sha"]):
                    raise ValueError("source tree has an invalid Git blob SHA")
                self.tree[path] = entry
        self.work.joinpath("sources").mkdir(exist_ok=True)
        self.work.joinpath("receipts").mkdir(exist_ok=True)
        self.workers = args.workers

    def source(self, source_path):
        entry = self.tree[source_path]
        if entry["size"] > MAX_SOURCE_BYTES:
            raise ValueError("source exceeds 128 MiB: " + source_path)
        cache = self.work / "sources" / entry["sha"]
        url = "https://raw.githubusercontent.com/google/fonts/" + self.revision + "/" + urllib.parse.quote(source_path, safe="/")
        data = cache.read_bytes() if cache.exists() else get_bytes(url, MAX_SOURCE_BYTES)
        if len(data) != entry["size"] or git_blob_sha(data) != entry["sha"]:
            raise ValueError("source Git blob verification failed: " + source_path)
        if not cache.exists():
            atomic_write(cache, data)
        return data, {
            "sourcePath": source_path,
            "sourceUrl": url,
            "sourceBlobSha": entry["sha"],
            "sourceFile": "sources/" + entry["sha"],
        }

    def family_map(self):
        paths = sorted(path for path in self.tree if re.fullmatch(r"(?:ofl|apache|ufl)/[^/]+/METADATA\.pb", path))

        def read_name(path):
            body, _ = self.source(path)
            match = re.search(r'^name:\s*("(?:[^"\\]|\\.)*")', body.decode("utf-8"), re.MULTILINE)
            if not match:
                raise ValueError("missing exact top-level family name: " + path)
            return json.loads(match.group(1)), path

        with concurrent.futures.ThreadPoolExecutor(max_workers=self.workers) as pool:
            items = list(pool.map(read_name, paths))
        mapping = {}
        for name, path in items:
            if name in mapping:
                raise ValueError("ambiguous exact family metadata: " + name)
            mapping[name] = path
        write_json(self.work / "family-map.json", {"revision": self.revision, "families": mapping})
        return mapping

    def select(self, limit, rejected):
        mapping = self.family_map()
        selected, exclusions, ids = [], [], set()

        def candidate(position, row):
            family = row["family"]
            base = {"family": family, "sourceRank": row["popularity"], "popularityOrdinal": position}
            if family in rejected:
                return None, {**base, **rejected[family]}
            metadata_path = mapping.get(family)
            reason = None
            if row.get("isOpenSource") is not True:
                reason = "website metadata does not mark family open source"
            elif metadata_path is None:
                reason = "no exact family METADATA.pb at pinned source revision"
            if reason is not None:
                return None, {**base, "reason": reason}
            directory = metadata_path.rsplit("/", 1)[0]
            paths = sorted(path for path in self.tree if path.rsplit("/", 1)[0] == directory)
            fonts = [path for path in paths if path.lower().endswith((".ttf", ".otf"))]
            licenses = [path for path in paths if path.rsplit("/", 1)[-1].upper() in LICENSE_NAMES]
            if not fonts or not licenses:
                return None, {**base, "sourceDirectory": directory,
                              "reason": "no full root TTF/OTF source" if not fonts else "no family license file at pinned source revision"}
            if len({self.tree[path]["sha"] for path in licenses}) != 1:
                raise ValueError("family needs explicit review of multiple license files: " + family)
            oversized = next((path for path in fonts if self.tree[path]["size"] > MAX_DECODED_BYTES), None)
            if oversized:
                return None, {**base, "sourceDirectory": directory, "sourcePath": oversized,
                              "sourceBytes": self.tree[oversized]["size"], "code": "drawing_font_limit",
                              "reason": "canonical source exceeds the existing 32 MiB per-font intake limit"}
            family_id = directory.rsplit("/", 1)[-1].replace("_", "-")
            if not re.fullmatch(r"[a-z0-9][a-z0-9-]*", family_id) or family_id in ids:
                raise ValueError("unsafe or duplicate family directory id: " + family_id)
            output_names = [str(PurePosixPath(path).with_suffix(".woff2").name) for path in fonts]
            if len(set(output_names)) != len(output_names):
                raise ValueError("font output filename collision: " + family)
            ids.add(family_id)
            return {**base, "id": family_id, "sourceDirectory": directory,
                    "metadataPath": metadata_path, "fontPaths": fonts, "licensePath": licenses[0]}, None

        for position, row in enumerate(self.ordered, start=1):
            family, exclusion = candidate(position, row)
            if exclusion:
                exclusions.append(exclusion)
            else:
                selected.append(family)
            if len(selected) == limit:
                break
        if len(selected) != limit:
            raise ValueError("not enough eligible families: requested %d, found %d" % (limit, len(selected)))
        ranked_end = selected[-1]["popularityOrdinal"]
        for entry in self.additions:
            position = entry["sourcePosition"]
            if position <= ranked_end:
                raise ValueError("curated addition overlaps the ranked source: " + entry["name"])
            family, exclusion = candidate(position, self.ordered[position - 1])
            if exclusion:
                raise ValueError("curated addition is ineligible: " + entry["name"] + ": " + exclusion["reason"])
            selected.append(family)
        return selected, exclusions

    def measure(self, candidate):
        family_id = candidate["id"]
        receipt_path = self.work / "receipts" / (family_id + ".json")
        prior = json.loads(receipt_path.read_text()) if receipt_path.exists() else {}
        if prior.get("revision") != self.revision or prior.get("encoder") != self.encoder:
            prior = {}
        old_files = {row["sourcePath"]: row for row in prior.get("family", {}).get("files", [])}
        license_data, license_source = self.source(candidate["licensePath"])
        license_row = {**license_source, "path": license_source["sourceFile"],
                       "sha384": digest(license_data), "bytes": len(license_data)}
        files = []
        family_dir = self.work / "families" / family_id
        family_dir.mkdir(parents=True, exist_ok=True)
        decoded_bytes = 0
        for source_path in candidate["fontPaths"]:
            source_data, source = self.source(source_path)
            source_sha = digest(source_data)
            with TTFont(io.BytesIO(source_data), lazy=True) as original:
                if "OS/2" not in original:
                    raise ValueError("source lacks OS/2 permissions: " + source_path)
                os2 = original["OS/2"]
                version, fs_type = os2.version, os2.fsType
                length = original.reader.tables["OS/2"].length
                if version > 5 or length < [78, 86, 96, 96, 96, 100][version]:
                    raise IneligibleFamily("source has invalid embedding permission metadata", sourcePath=source_path,
                                           code="drawing_font_permission", os2Version=version, fsType=fs_type)
                permission = fs_type & 15
                editable = (not permission or not (permission & 1) and bool(permission & 8)) if version < 3 else permission in (0, 8)
                if not editable or version >= 2 and fs_type & 0x200:
                    raise IneligibleFamily("source embedding flags fail existing editable-document intake; flags are not rewritten",
                                           sourcePath=source_path, code="drawing_font_permission", os2Version=version, fsType=fs_type)
            output = family_dir / PurePosixPath(source_path).with_suffix(".woff2").name
            old = old_files.get(source_path, {})
            encoded = None
            if output.exists() and old.get("sourceSha384") == source_sha:
                encoded = output.read_bytes()
                if len(encoded) != old.get("bytes") or digest(encoded) != old.get("sha384"):
                    raise ValueError("cached WOFF2 receipt mismatch: " + str(output))
            if encoded is None:
                with tempfile.TemporaryDirectory(prefix="encode-", dir=self.work) as temporary:
                    local_source = Path(temporary) / PurePosixPath(source_path).name
                    local_source.write_bytes(source_data)
                    result = subprocess.run([str(self.encoder_path), str(local_source)],
                                            capture_output=True, timeout=900)
                    if result.returncode:
                        raise ValueError("WOFF2 encoder failed for " + source_path + ": " + result.stderr.decode("utf-8", "replace")[-500:])
                    encoded = local_source.with_suffix(".woff2").read_bytes()
                atomic_write(output, encoded)
            if len(encoded) < 48 or not encoded.startswith(b"wOF2"):
                raise ValueError("invalid WOFF2 header: " + source_path)
            decoded_size = struct.unpack(">I", encoded[16:20])[0]
            if len(encoded) > MAX_WOFF2_BYTES or decoded_size > MAX_DECODED_BYTES:
                raise IneligibleFamily("WOFF2 exceeds existing 32 MiB encoded/decoded per-font intake limit",
                                       sourcePath=source_path, code="drawing_font_limit", bytes=len(encoded), decodedBytes=decoded_size)
            decoded_bytes += decoded_size
            with TTFont(io.BytesIO(source_data), lazy=True) as before, TTFont(io.BytesIO(encoded), lazy=True) as after:
                cmap = before.getBestCmap() or {}
                if cmap != (after.getBestCmap() or {}) or before["maxp"].numGlyphs != after["maxp"].numGlyphs:
                    raise ValueError("WOFF2 changed source cmap or glyph count: " + source_path)
                if before.getTableData("cmap") != after.getTableData("cmap"):
                    raise ValueError("WOFF2 changed a source cmap table: " + source_path)
                axes = [{"tag": axis.axisTag, "min": axis.minValue, "default": axis.defaultValue, "max": axis.maxValue}
                        for axis in before["fvar"].axes] if "fvar" in before else []
                files.append({**source, "path": output.relative_to(self.work).as_posix(),
                              "sourceSha384": source_sha, "sourceBytes": len(source_data),
                              "sha384": digest(encoded), "bytes": len(encoded), "axes": axes,
                              "decodedBytes": decoded_size,
                              "cmapCodepoints": len(cmap), "glyphs": before["maxp"].numGlyphs})
        if decoded_bytes > MAX_FAMILY_BYTES or sum(file["bytes"] for file in files) > MAX_FAMILY_BYTES:
            raise IneligibleFamily("family exceeds existing 128 MiB intake limit", code="drawing_font_limit",
                                   decodedBytes=decoded_bytes, bytes=sum(file["bytes"] for file in files))
        family = {key: candidate[key] for key in ("family", "sourceRank", "popularityOrdinal", "id", "sourceDirectory", "metadataPath")}
        family.update({"license": license_row, "files": files})
        write_json(receipt_path, {"schema": 1, "revision": self.revision, "encoder": self.encoder, "family": family})
        return family


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    parser.add_argument("--metadata", type=Path, help="existing exact public metadata response; omitted to capture/reuse")
    parser.add_argument("--revision", required=True, help="full pinned google/fonts Git revision")
    parser.add_argument("--encoder", type=Path, required=True, help="native woff2_compress with adjacent .json identity receipt")
    parser.add_argument("--limit", type=int, default=1000, help="number of eligible families")
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--addition-pin", help="canonical curated-addition pin supplied by font-catalog.mjs")
    args = parser.parse_args()
    if not re.fullmatch(r"[0-9a-f]{40}", args.revision) or not 1 <= args.limit <= 10000 or not 1 <= args.workers <= 16:
        parser.error("revision must be a full lowercase SHA; limit 1..10000; workers 1..16")
    producer = Producer(args)
    completed, rejected = {}, {}
    target = args.limit + len(producer.additions)
    added_names = {entry["name"] for entry in producer.additions}
    while len(completed) < target:
        candidates, exclusions = producer.select(args.limit, rejected)
        write_json(producer.work / "exclusions.json", exclusions)
        with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
            futures = {pool.submit(producer.measure, row): row for row in candidates if row["family"] not in completed}
            for future in concurrent.futures.as_completed(futures):
                candidate = futures[future]
                try:
                    family = future.result()
                except IneligibleFamily as error:
                    if candidate["family"] in added_names:
                        raise ValueError("curated addition failed complete-family admission: " + candidate["family"]) from error
                    rejected[candidate["family"]] = {"sourceDirectory": candidate["sourceDirectory"], **error.details}
                    print(json.dumps({"excluded": candidate["family"], **error.details}), flush=True)
                    continue
                completed[family["family"]] = family
                if len(completed) % 25 == 0 or len(completed) == target:
                    print(json.dumps({"measuredFamilies": len(completed), "targetFamilies": target,
                                      "last": family["family"]}), flush=True)
    families = [completed[row["family"]] for row in candidates]
    result = {"schema": 1, "metadata": producer.metadata, "revision": producer.revision,
              "encoder": producer.encoder, "families": families, "exclusions": exclusions,
              "additions": producer.additions,
              "totals": {"families": len(families), "files": sum(len(row["files"]) for row in families),
                         "woff2Bytes": sum(file["bytes"] for row in families for file in row["files"]),
                         "sourceBytes": sum(file["sourceBytes"] for row in families for file in row["files"]),
                         "licenseBytes": sum(row["license"]["bytes"] for row in families)}}
    write_json(producer.work / "receipts.json", result)
    print(json.dumps(result["totals"]), flush=True)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(type(error).__name__ + ": " + str(error), file=sys.stderr)
        raise SystemExit(1)

