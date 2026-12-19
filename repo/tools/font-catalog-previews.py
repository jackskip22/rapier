#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Build pinned, unhinted SVG path previews from the catalog's exact source faces.

Requires fontTools 4.61.1 and uharfbuzz 0.57.0 (HarfBuzz 15.0.0).
Coordinates are em units, baseline y=0, positive y down. No paint or font fallback.
"""
import argparse
import concurrent.futures
import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import time
import unicodedata
import urllib.parse
import urllib.request

import fontTools
import fontTools.pens.svgPathPen as outline_pen
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.teePen import TeePen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.unicodedata import script
import uharfbuzz as hb
import uharfbuzz._harfbuzz as hb_native
from font_catalog_preview_budget import measure


PRECISION = 4
SCRIPT_MEMBERS = {"Jpan": {"Hani", "Hira", "Kana"}, "Kore": {"Hang", "Hani"}, "Hang": {"Hang", "Hani"}, "Hans": {"Hani"}, "Hant": {"Hani"}}
MAX_TEXT = 160
LANGUAGE_DIRECTORY = "lang/Lib/gflanguages/data/languages/"


def sha384(data):
    return hashlib.sha384(data).hexdigest()


def sri(data):
    import base64
    return "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode()


def serialized(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()


def write(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    pending = path.with_name(path.name + ".tmp")
    pending.write_bytes(data)
    pending.replace(path)


def number(value):
    value = round(value, PRECISION)
    return 0 if value == 0 else value


def number_string(value):
    return format(number(value), ".4f").rstrip("0").rstrip(".") or "0"


def quoted(literal):
    body, out, at = literal[1:-1], bytearray(), 0
    simple = {"a": 7, "b": 8, "f": 12, "n": 10, "r": 13, "t": 9, "v": 11, "\\": 92, "'": 39, '"': 34, "?": 63}
    while at < len(body):
        character = body[at]
        at += 1
        if character != "\\":
            out.extend(character.encode("utf-8"))
            continue
        if at == len(body):
            raise ValueError("truncated TextFormat escape")
        escape = body[at]
        at += 1
        if escape in simple:
            out.append(simple[escape])
        elif escape in "01234567":
            digits = escape
            while at < len(body) and len(digits) < 3 and body[at] in "01234567":
                digits += body[at]
                at += 1
            out.append(int(digits, 8))
        elif escape in "xuU":
            maximum = {"x": 2, "u": 4, "U": 8}[escape]
            digits = ""
            while at < len(body) and len(digits) < maximum and body[at] in "0123456789abcdefABCDEF":
                digits += body[at]
                at += 1
            if not digits or escape != "x" and len(digits) != maximum:
                raise ValueError("invalid TextFormat numeric escape")
            value = int(digits, 16)
            out.extend(bytes([value]) if escape == "x" else chr(value).encode("utf-8"))
        else:
            raise ValueError("unknown TextFormat escape")
    return out.decode("utf-8")


def fields(text, name, indent=""):
    pattern = r"^" + indent + re.escape(name) + r':[ \t]*("(?:[^"\\\r\n]|\\.)*")[ \t]*(?:#.*)?\r?$'
    return [quoted(match.group(1)) for match in re.finditer(pattern, text, re.MULTILINE)]


def first(text, name):
    values = fields(text, name)
    return values[0] if values else ""


def language_record(text, source):
    match = re.search(r"^sample_text\s*\{\s*\n(.*?)^\}", text, re.MULTILINE | re.DOTALL)
    body = match.group(1) if match else ""
    population = re.search(r"^population:\s*(\d+)\s*$", text, re.MULTILINE)
    return {"id": first(text, "id"), "script": first(text, "script"), "population": int(population.group(1)) if population else 0,
            "texts": [("autonym", first(text, "autonym"))] + [("sample_text." + key, (fields(body, key, r"[ \t]+") or [""])[0]) for key in ("masthead_full", "masthead_partial")], "source": source}


def contains_script(text, target):
    return any(script(character) in SCRIPT_MEMBERS.get(target, {target}) for character in text)


class Unavailable(Exception):
    def __init__(self, reason, **details):
        self.details = {"reason": reason, **details}
        super().__init__(reason)


class Face:
    def __init__(self, data):
        self.font = TTFont(io.BytesIO(data), lazy=True)
        self.cmap = self.font.getBestCmap() or {}
        self.order = self.font.getGlyphOrder()
        self.upem = self.font["head"].unitsPerEm
        self.source_axes = [{"tag": axis.axisTag, "min": axis.minValue, "default": axis.defaultValue, "max": axis.maxValue} for axis in self.font["fvar"].axes] if "fvar" in self.font else []
        self.location = {axis["tag"]: max(axis["min"], min(400.0, axis["max"])) if axis["tag"] == "wght" else axis["default"] for axis in self.source_axes}
        self.glyphs = self.font.getGlyphSet(location=self.location)
        self.hb_font = hb.Font(hb.Face(data))
        self.hb_font.scale = (self.upem, self.upem)
        self.hb_font.set_variations(self.location)
        self.ascent = number(self.font["hhea"].ascent / self.upem)
        self.descent = number(-self.font["hhea"].descent / self.upem)
        self.color_bases = set()
        if "COLR" in self.font:
            colr = self.font["COLR"]
            if colr.version == 0:
                self.color_bases.update(colr.ColorLayers)
            elif colr.table.BaseGlyphList:
                self.color_bases.update(row.BaseGlyph for row in colr.table.BaseGlyphList.BaseGlyphPaintRecord)
        self.tables = sorted(self.font.reader.keys())

    def close(self):
        self.font.close()

    def shape(self, text, kind, language=""):
        if not isinstance(text, str) or not text or len(text) > MAX_TEXT or any(unicodedata.category(c) == "Cc" for c in text):
            raise Unavailable("unsupported-text")
        missing = sorted({ord(c) for c in text if ord(c) not in self.cmap and unicodedata.category(c) != "Cf" and not 0xFE00 <= ord(c) <= 0xFE0F and not 0xE0100 <= ord(c) <= 0xE01EF})
        if missing:
            raise Unavailable("missing-cmap", missing=missing)
        buffer = hb.Buffer()
        buffer.add_str(text)
        buffer.language = language.replace("_", "-") if language else "und"
        buffer.guess_segment_properties()
        if buffer.script is None and all(script(c) in ("Zyyy", "Zinh") for c in text):
            buffer.script = "Zyyy"
            buffer.direction = "ltr"
        if buffer.script in (None, "Zzzz"):
            raise Unavailable("shaper-script-unavailable", script=buffer.script)
        hb.shape(self.hb_font, buffer)
        infos, positions = buffer.glyph_infos, buffer.glyph_positions
        if not infos or any(info.codepoint == 0 or info.codepoint >= len(self.order) for info in infos):
            raise Unavailable("missing-shaped-glyph")
        pen = SVGPathPen(self.glyphs, ntos=number_string)
        bounds = BoundsPen(self.glyphs)
        cursor_x = cursor_y = 0
        audit = []
        for info, position in zip(infos, positions):
            glyph_name = self.order[info.codepoint]
            if glyph_name in self.color_bases:
                probe = BoundsPen(self.glyphs)
                self.glyphs[glyph_name].draw(probe)
                character = text[info.cluster] if info.cluster < len(text) else ""
                invisible = character.isspace() or unicodedata.category(character or "\0") == "Cf"
                if probe.bounds is None and not invisible:
                    raise Unavailable("color-glyph-paint-required", glyph=info.codepoint, tables=[tag for tag in self.tables if tag in ("COLR", "CPAL", "SVG ", "CBDT", "CBLC", "sbix")])
            transform = (1 / self.upem, 0, 0, -1 / self.upem,
                         (cursor_x + position.x_offset) / self.upem, -(cursor_y + position.y_offset) / self.upem)
            self.glyphs[glyph_name].draw(TransformPen(TeePen(pen, bounds), transform))
            audit.append({"gid": info.codepoint, "cluster": info.cluster, "advance": [position.x_advance, position.y_advance], "offset": [position.x_offset, position.y_offset]})
            cursor_x += position.x_advance
            cursor_y += position.y_advance
        d = pen.getCommands()
        if not d or bounds.bounds is None:
            reason = "color-glyph-paint-required" if any(tag in self.font for tag in ("COLR", "SVG ", "CBDT", "sbix")) else "no-scalable-outline"
            raise Unavailable(reason, tables=self.tables)
        if cursor_y or cursor_x <= 0:
            raise Unavailable("unsupported-advance-direction")
        return {"kind": kind, "text": text, "d": d, "w": number(cursor_x / self.upem), "ascent": self.ascent, "descent": self.descent,
                "bounds": [number(value) for value in bounds.bounds], "script": buffer.script, "direction": buffer.direction, "language": buffer.language}, audit


class Sources:
    def __init__(self, work, revision):
        self.work = work
        self.revision = revision
        tree = json.loads((work / "tree.json").read_bytes())
        if tree.get("sha") != revision or tree.get("truncated") is not False:
            raise ValueError("preview source tree must match the full pinned catalog revision")
        self.tree = {row["path"]: row for row in tree["tree"] if row["type"] == "blob"}

    def read(self, path):
        entry = self.tree[path]
        target = self.work / "sources" / entry["sha"]
        url = "https://raw.githubusercontent.com/google/fonts/" + self.revision + "/" + urllib.parse.quote(path, safe="/")
        if target.exists():
            data = target.read_bytes()
        else:
            for attempt in range(3):
                try:
                    with urllib.request.urlopen(url, timeout=60) as response:
                        data = response.read(entry["size"] + 1)
                    break
                except (OSError, TimeoutError):
                    if attempt == 2:
                        raise
                    time.sleep(attempt + 1)
        blob = hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()
        if len(data) != entry["size"] or blob != entry["sha"]:
            raise ValueError("preview source Git blob mismatch: " + path)
        if not target.exists():
            write(target, data)
        return data, {"url": url, "bytes": len(data), "sri": sri(data)}


def metadata_for(family, website, receipts, sources):
    receipt = receipts[family["name"]]
    data, _ = sources.read(receipt["metadataPath"])
    text = data.decode("utf-8")
    if first(text, "name") != family["name"]:
        raise ValueError("preview METADATA family name mismatch")
    row = website[family["name"]]
    language = row.get("primaryLanguage") or first(text, "primary_language")
    target = row.get("primaryScript") or first(text, "primary_script") or (language.rsplit("_", 1)[-1] if "_" in language else "")
    return {"primaryScript": target, "primaryLanguage": language, "languages": fields(text, "languages"), "sourceDirectory": receipt["sourceDirectory"]}


def language_paths(metadata, sources):
    needed = [row for row in metadata.values() if row["primaryScript"] not in ("", "Latn")]
    explicit = {row["primaryLanguage"] for row in needed if row["primaryLanguage"]}
    declared = {language for row in needed for language in row["languages"]}
    targets = {row["primaryScript"] for row in needed}
    if "Hang" in targets:
        targets.add("Kore")
    return sorted(path for path in sources.tree if path.startswith(LANGUAGE_DIRECTORY) and path.endswith(".textproto") and
                  (Path(path).stem in explicit | declared or Path(path).stem.rsplit("_", 1)[-1] in targets))


def candidates(meta, records, target):
    population_order = lambda record: (-record["population"], record["id"])
    def matching(record):
        return record["script"] == target or target == "Hang" and record["script"] == "Kore"
    seen = set()
    ordered = ([records[meta["primaryLanguage"]]] if meta["primaryLanguage"] in records else [])
    ordered += sorted((records[name] for name in meta["languages"] if name in records and matching(records[name])), key=population_order)
    ordered += sorted((row for row in records.values() if matching(row)), key=population_order)
    for row in ordered:
        if row["id"] not in seen:
            seen.add(row["id"])
            yield row


def sample(face, meta, records):
    target = meta["primaryScript"]
    if not target:
        counts = {}
        for cp in face.cmap:
            tag = script(chr(cp))
            if tag not in ("Zyyy", "Zinh", "Zzzz") and unicodedata.category(chr(cp)).startswith("L"):
                counts[tag] = counts.get(tag, 0) + 1
        target = min(counts, key=lambda tag: (-counts[tag], tag)) if counts else "Zyyy"
    failures = []
    for language in candidates(meta, records, target):
        for field, text in language["texts"]:
            if not text or len(text) > 64 or not contains_script(text, target):
                continue
            if any(script(c) not in SCRIPT_MEMBERS.get(target, {target}) | {"Zyyy", "Zinh"} for c in text):
                continue
            try:
                preview, audit = face.shape(text, "autonym" if field == "autonym" else "masthead", language["id"])
                preview["sampleSource"] = {**language["source"], "field": field, "language": language["id"], "targetScript": target}
                return preview, audit
            except Unavailable as error:
                failures.append(error.details)
                if error.details["reason"] == "color-glyph-paint-required":
                    raise
    values = [cp for cp in sorted(face.cmap) if script(chr(cp)) in SCRIPT_MEMBERS.get(target, {target}) and
              (unicodedata.category(chr(cp)).startswith("L") or unicodedata.category(chr(cp)) == "Cn" and target != "Zzzz" or
               target == "Zyyy" and unicodedata.category(chr(cp)).startswith(("S", "N")))]
    for start in range(min(len(values), 32)):
        text = "".join(chr(cp) for cp in values[start:start + 3])
        if not text:
            break
        try:
            preview, audit = face.shape(text, "source-characters")
            preview["sampleSource"] = {"targetScript": target, "codepoints": [ord(c) for c in text]}
            return preview, audit
        except Unavailable as error:
            failures.append(error.details)
            if error.details["reason"] == "color-glyph-paint-required":
                raise
    raise Unavailable("no-supported-script-sample", targetScript=target, last=failures[-1] if failures else None)


def selected_face(family):
    options = []
    for file in family["files"]:
        for variant in file["variants"]:
            base = variant.split("-", 1)[0]
            weight = 400 if base in ("regular", "italic") else int(base.removesuffix("italic"))
            options.append({"file": file, "base": base, "weight": weight, "italic": "italic" in base})
    upright = [row for row in options if not row["italic"]]
    chosen = min(upright or options, key=lambda row: (row["base"] != "regular", abs(row["weight"] - 400), -row["weight"]))
    return chosen["file"], not upright


def verify_source_axes(family, face):
    for actual in face.source_axes:
        declared = next((axis for axis in family["axes"] if axis["tag"] == actual["tag"]), None)
        if declared is None or actual["min"] < declared["start"] or actual["max"] > declared["end"] or not actual["min"] <= actual["default"] <= actual["max"]:
            raise ValueError("selected source axis exceeds catalog family range: " + family["name"])


def owner_source(family, file, catalog_dir, root):
    """An owner family's face: the repository file its provenance names, checked against its pin."""
    provenance = json.loads((catalog_dir / "families" / family["id"] / "provenance.json").read_bytes())
    source = provenance["source"]
    if provenance.get("owner") is not True or provenance.get("name") != family["name"] or source["url"] != file["sourceUrl"]:
        raise ValueError("owner family provenance does not match the catalog: " + family["name"])
    path = (root / source["path"]).resolve()
    if root.resolve() not in path.parents:
        raise ValueError("owner family source is outside the repository")
    data = path.read_bytes()
    if len(data) != source["bytes"] or sri(data) != source["sri"]:
        raise ValueError("owner family source differs from its pin: " + family["name"])
    return data, {"url": source["url"], "bytes": len(data), "sri": source["sri"]}


def build_family(family, meta, records, sources, owner=None):
    file, italic_fallback = selected_face(family)
    if owner is not None:
        data, pin = owner_source(family, file, *owner)
        records = {}
    else:
        prefix = "https://raw.githubusercontent.com/google/fonts/" + sources.revision + "/"
        if not file["sourceUrl"].startswith(prefix):
            raise ValueError("selected preview face is not pinned to the catalog source")
        data, pin = sources.read(urllib.parse.unquote(file["sourceUrl"][len(prefix):]))
    face = Face(data)
    row = {"id": family["id"], "name": family["name"], "fileSri": file["sri"], "sourceFont": pin, "sourceAxes": face.source_axes, "location": face.location,
           "primaryScript": meta["primaryScript"], "primaryLanguage": meta["primaryLanguage"]}
    custody = {"id": family["id"], "sourceFont": pin, "sourceAxes": face.source_axes, "location": face.location, "upem": face.upem}
    if italic_fallback:
        row["italicFallback"] = True
    try:
        verify_source_axes(family, face)
        try:
            row["preview"], custody["preview"] = face.shape(family["name"], "name")
        except Unavailable as error:
            row["nameUnavailable"] = {"text": family["name"], **error.details}
            try:
                row["preview"], custody["preview"] = sample(face, meta, records)
            except Unavailable as sample_error:
                row["preview"] = None
                row["unavailable"] = sample_error.details
                return row, custody
        target = meta["primaryScript"]
        if row["preview"]["kind"] == "name" and target and not all(script(c) in SCRIPT_MEMBERS.get(target, {target}) | {"Zyyy", "Zinh"} for c in family["name"]):
            try:
                row["sample"], custody["sample"] = sample(face, meta, records)
            except Unavailable as error:
                row["sampleUnavailable"] = error.details
        return row, custody
    finally:
        face.close()


OWNER_META = {"primaryScript": "", "primaryLanguage": "", "languages": [], "sourceDirectory": ""}


def replay_source(revision, metadata_sri):
    if fontTools.__version__ != "4.61.1" or hb.__version__ != "0.57.0" or hb.version_string() != "15.0.0":
        raise ValueError("preview replay requires fontTools 4.61.1, uharfbuzz 0.57.0 and its HarfBuzz 15.0.0")
    return {"revision": revision, "metadataSri": metadata_sri, "fontTools": fontTools.__version__,
            "harfBuzz": hb.version_string(), "uharfbuzz": hb.__version__, "shaperSri": sri(Path(hb_native.__file__).read_bytes()),
            "shaperSource": "https://pypi.org/project/uharfbuzz/" + hb.__version__ + "/",
            "fontToolsSource": "https://pypi.org/project/fonttools/" + fontTools.__version__ + "/", "outlinePenSri": sri(Path(outline_pen.__file__).read_bytes()),
            "coordinates": "em-baseline-y-down", "precision": PRECISION, "hinting": False}


def shard_entry(name, data, first, last, count):
    return {"name": name, "url": name, "bytes": len(data), "sri": sri(data), "first": first, "last": last,
            "families": count, "gzipBytes": len(gzip.compress(data, compresslevel=9, mtime=0))}


def append_owner(published, catalog_path, output, root=Path(__file__).resolve().parents[1]):
    """The owner's families join a published preview set: every published shard is kept byte for byte, the owner rows
    fill the last shard (and further shards of 100), and the manifest is written anew. No Google source is read."""
    catalog = json.loads(catalog_path.read_bytes())
    source = replay_source(catalog["source"]["revision"], catalog["source"]["metadata"]["sri"])
    manifest = json.loads((published / "manifest.json").read_bytes())
    if manifest.get("source") != source:
        raise ValueError("this machine's shaper does not replay the published previews")
    owned = {row["id"] for row in catalog.get("owner", [])}
    held = manifest["families"]
    families = catalog["families"]
    if not owned or any(family["id"] in owned for family in families[:held]) or {family["id"] for family in families[held:]} != owned:
        raise ValueError("only the owner families may follow the published previews")
    shards, data = [], {}
    for entry in manifest["shards"]:
        raw = (published / entry["name"]).read_bytes()
        if len(raw) != entry["bytes"] or sri(raw) != entry["sri"]:
            raise ValueError("published preview shard differs from its pin: " + entry["name"])
        data[entry["name"]] = raw
        shards.append(entry)
    last = shards.pop()
    rows = json.loads(data[last["name"]])["families"]
    if serialized(json.loads(data[last["name"]])) != data[last["name"]]:
        raise ValueError("the last published shard does not reserialize byte for byte")
    first = last["first"]
    for i, family in enumerate(families[held:], start=held + 1):
        row, custody = build_family(family, OWNER_META, {}, None, (catalog_path.parent, root))
        rows.append(row)
        write(output / "receipts" / (family["id"] + ".json"), serialized({"source": source, **custody}))
        if len(rows) == 100 or i == len(families):
            name = "previews-%04d.json" % (len(shards) + 1)
            body = serialized({"schema": 1, "first": first, "last": i, "families": rows})
            data[name] = body
            shards.append(shard_entry(name, body, first, i, len(rows)))
            rows, first = [], i + 1
    for entry in shards:
        write(output / entry["name"], data[entry["name"]])
    manifest = {"schema": 1, "source": source, "families": len(families), "shards": shards}
    body = serialized(manifest)
    write(output / "manifest.json", body)
    write(output / "budget.json", serialized(measure(output)))
    print(json.dumps({"manifest": {"url": "previews/manifest.json", "bytes": len(body), "sri": sri(body)}}), flush=True)
    return manifest


def build(work, catalog_path, output, root=Path(__file__).resolve().parents[1]):
    catalog = json.loads(catalog_path.read_bytes())
    sources = Sources(work, catalog["source"]["revision"])
    raw_metadata = (work / "metadata.json").read_bytes()
    if sri(raw_metadata) != catalog["source"]["metadata"]["sri"]:
        raise ValueError("preview public metadata pin mismatch")
    website = {row["family"]: row for row in json.loads(raw_metadata)["familyMetadataList"]}
    receipts = {row["family"]: row for row in json.loads((work / "receipts.json").read_bytes())["families"]}
    owned = {row["id"] for row in catalog.get("owner", [])}
    family_metadata = {family["id"]: OWNER_META if family["id"] in owned else metadata_for(family, website, receipts, sources) for family in catalog["families"]}
    paths = language_paths(family_metadata, sources)
    def read_language(path):
        data, pin = sources.read(path)
        return language_record(data.decode("utf-8"), pin)
    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
        records = {row["id"]: row for row in pool.map(read_language, paths)}
    write(work / "preview-language-index.json", serialized(records))
    source = replay_source(sources.revision, sri(raw_metadata))
    rows, shards, unavailable = [], [], []
    for i, family in enumerate(catalog["families"], start=1):
        row, custody = build_family(family, family_metadata[family["id"]], records, sources,
                                    (catalog_path.parent, root) if family["id"] in owned else None)
        rows.append(row)
        write(work / "preview-receipts" / (family["id"] + ".json"), serialized({"source": source, **custody}))
        if row.get("unavailable"):
            unavailable.append({"id": row["id"], "name": family["name"], **row["unavailable"]})
        if i % 100 == 0 or i == len(catalog["families"]):
            first_position = i - len(rows) + 1
            data = serialized({"schema": 1, "first": first_position, "last": i, "families": rows})
            name = "previews-%04d.json" % (len(shards) + 1)
            write(output / name, data)
            shards.append(shard_entry(name, data, first_position, i, len(rows)))
            rows = []
            print(json.dumps({"previewFamilies": i, "unavailable": len(unavailable)}), flush=True)
    manifest = {"schema": 1, "source": source, "families": len(catalog["families"]), "shards": shards}
    data = serialized(manifest)
    write(output / "manifest.json", data)
    write(output / "budget.json", serialized(measure(output)))
    print(json.dumps({"manifest": {"url": "previews/manifest.json", "bytes": len(data), "sri": sri(data)}, "unavailable": unavailable}), flush=True)
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path)
    parser.add_argument("--published", type=Path, help="a published previews directory the owner families join (no --work)")
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--root", type=Path, default=Path(__file__).resolve().parents[1], help="the repository holding the owner fonts (repo/)")
    args = parser.parse_args()
    if (args.work is None) == (args.published is None):
        parser.error("give --work (a full build) or --published (the owner families join a published set)")
    if args.published:
        append_owner(args.published, args.catalog, args.out, args.root)
    else:
        build(args.work, args.catalog, args.out, args.root)


if __name__ == "__main__":
    main()
