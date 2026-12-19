#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Source/glyph custody checks against the actual pinned catalog cache; no pixel assertions."""
import argparse
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import urllib.parse

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--work", type=Path, required=True)
parser.add_argument("--catalog", type=Path, required=True)
args = parser.parse_args()
sys.path.insert(0, str(Path(__file__).parent))
spec = importlib.util.spec_from_file_location("font_previews", Path(__file__).with_name("font-catalog-previews.py"))
preview = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preview)


class PreviewCustody(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = json.loads(args.catalog.read_bytes())
        cls.families = {row["name"]: row for row in cls.catalog["families"]}
        cls.sources = preview.Sources(args.work, cls.catalog["source"]["revision"])
        cls.records = json.loads((args.work / "preview-language-index.json").read_bytes())
        cls.receipts = {row["family"]: row for row in json.loads((args.work / "receipts.json").read_bytes())["families"]}
        cls.website = {row["family"]: row for row in json.loads((args.work / "metadata.json").read_bytes())["familyMetadataList"]}

    def face(self, name):
        family = self.families[name]
        file, _ = preview.selected_face(family)
        prefix = "https://raw.githubusercontent.com/google/fonts/" + self.sources.revision + "/"
        data, pin = self.sources.read(urllib.parse.unquote(file["sourceUrl"][len(prefix):]))
        face = preview.Face(data)
        self.addCleanup(face.close)
        self.assertEqual(pin["sri"], preview.sri(data))
        return face, data

    def meta(self, name):
        return preview.metadata_for(self.families[name], self.website, self.receipts, self.sources)

    def test_exact_textproto_strings_comments_and_declared_language_priority(self):
        self.assertEqual(preview.fields('languages: "ar_Arab"  # Arabic\nlanguages: "ur_Arab" # Urdu\n', "languages"), ["ar_Arab", "ur_Arab"])
        self.assertEqual(preview.quoted(r'"\342\200\231\u0041\x42\'"'), "’AB'")
        metadata = self.meta("Noto Nastaliq Urdu")
        self.assertEqual(metadata["languages"], ["ur_Arab"])
        self.assertEqual(next(preview.candidates(metadata, self.records, "Arab"))["id"], "ur_Arab")
        self.assertIn("ar_Arab", self.meta("Noto Sans Arabic")["languages"])

    def test_real_arabic_shaping_preserves_selected_source_glyphs_and_advance(self):
        self.assertEqual(preview.hb.__version__, "0.57.0")
        self.assertEqual(preview.hb.version_string(), "15.0.0")
        self.assertEqual(preview.fontTools.__version__, "4.61.1")
        face, data = self.face("Noto Sans Arabic")
        text = "العربية"
        row, audit = face.shape(text, "autonym", "ar_Arab")
        independent = preview.hb.Font(preview.hb.Face(data))
        independent.scale = (face.upem, face.upem)
        independent.set_variations(face.location)
        buffer = preview.hb.Buffer()
        buffer.add_str(text)
        buffer.language = "ar-Arab"
        buffer.guess_segment_properties()
        preview.hb.shape(independent, buffer)
        self.assertEqual([item["gid"] for item in audit], [info.codepoint for info in buffer.glyph_infos])
        self.assertTrue(all(item["gid"] for item in audit))
        nominal = [face.order.index(face.cmap[ord(c)]) for c in reversed(text)]
        self.assertNotEqual([item["gid"] for item in audit], nominal, "Arabic contextual shaping must not reduce to individual cmap glyphs")
        self.assertEqual(row["w"], preview.number(sum(p.x_advance for p in buffer.glyph_positions) / face.upem))
        self.assertEqual((row["script"], row["direction"], row["language"]), ("Arab", "rtl", "ar-arab"))
        self.assertTrue(row["d"])

    def test_unhinted_outline_bounds_come_from_the_exact_selected_glyph(self):
        face, _ = self.face("Lato")
        row, audit = face.shape("A", "source-characters")
        pen = preview.BoundsPen(face.glyphs)
        face.glyphs[face.cmap[ord("A")]].draw(pen)
        x0, y0, x1, y1 = pen.bounds
        self.assertEqual(row["bounds"], [preview.number(x0 / face.upem), preview.number(-y1 / face.upem), preview.number(x1 / face.upem), preview.number(-y0 / face.upem)])
        self.assertEqual(audit[0]["gid"], face.order.index(face.cmap[ord("A")]))
        self.assertEqual(row["language"], "und")
        variable, _ = self.face("Roboto")
        expected = {axis.axisTag: max(axis.minValue, min(400, axis.maxValue)) if axis.axisTag == "wght" else axis.defaultValue for axis in variable.font["fvar"].axes}
        self.assertEqual(variable.location, expected)
        self.assertEqual(list(variable.hb_font.get_var_coords_design()), list(expected.values()))

    def test_upright_face_and_actual_weight_range_replace_thin_italic_defaults(self):
        for name in ("Montserrat", "Rubik"):
            family = self.families[name]
            file, italic = preview.selected_face(family)
            self.assertFalse(italic)
            self.assertTrue(all("italic" not in variant for variant in file["variants"]))
            face, _ = self.face(name)
            preview.verify_source_axes(family, face)
            self.assertEqual(face.location["wght"], 400)
            for axis in face.font["fvar"].axes:
                if axis.axisTag != "wght":
                    self.assertEqual(face.location[axis.axisTag], axis.defaultValue)
            changed = {**family, "axes": [{**axis, "start": axis["start"] + 1} if axis["tag"] == "wght" else axis for axis in family["axes"]]}
            with self.assertRaisesRegex(ValueError, "selected source axis exceeds"):
                preview.verify_source_axes(changed, face)
            self.assertEqual(face.source_axes, [{"tag": axis.axisTag, "min": axis.minValue, "default": axis.defaultValue, "max": axis.maxValue} for axis in face.font["fvar"].axes])
        file, italic = preview.selected_face(self.families["Sunflower"])
        self.assertFalse(italic)
        self.assertEqual(file["variants"], ["500"])
        modeled = {"files": [{"variants": ["100italic"]}, {"variants": ["300italic"]}, {"variants": ["500italic"]}]}
        file, italic = preview.selected_face(modeled)
        self.assertTrue(italic)
        self.assertEqual(file["variants"], ["500italic"])
        mixed = self.families["Wix Madefor Text"]
        face, _ = self.face("Wix Madefor Text")
        self.assertTrue(any(axis["tag"] == "wght" for axis in mixed["axes"]))
        self.assertNotIn("fvar", face.font)
        self.assertEqual(face.source_axes, [])
        self.assertEqual(face.location, {})
        preview.verify_source_axes(mixed, face)

    def test_full_language_tag_and_newer_scripts_are_understood_by_the_pinned_shaper(self):
        face, _ = self.face("Noto Sans TC")
        self.assertEqual(face.shape("中文", "autonym", "zh_Hant")[0]["language"], "zh-hant")
        for name, cp, tag in [("Kedebideri", 0x16EA0, "Berf"), ("Kanchenjunga", 0x16D40, "Krai"), ("Noto Sans Sunuwar", 0x11BC0, "Sunu")]:
            face, _ = self.face(name)
            row, audit = face.shape(chr(cp), "source-characters")
            self.assertEqual(row["script"], tag)
            self.assertTrue(row["d"])
            self.assertNotEqual(audit[0]["gid"], 0)

    def test_missing_name_uses_the_exact_lao_sample_and_never_another_font(self):
        face, _ = self.face("Phetsarath")
        with self.assertRaises(preview.Unavailable) as failure:
            face.shape("Phetsarath", "name")
        self.assertEqual(failure.exception.details["reason"], "missing-cmap")
        row, _ = preview.sample(face, self.meta("Phetsarath"), self.records)
        self.assertEqual(row["text"], "ພາສາລາວ")
        self.assertEqual(row["sampleSource"]["language"], "lo_Laoo")
        self.assertEqual(row["sampleSource"]["field"], "autonym")
        self.assertTrue(all(ord(c) in face.cmap for c in row["text"]))

    def test_intentional_spaces_survive_but_visible_color_only_glyphs_are_refused(self):
        face, _ = self.face("Cairo Play")
        row, audit = face.shape("Cairo Play", "name")
        self.assertTrue(row["d"])
        self.assertTrue(any(face.order[item["gid"]] == "space" for item in audit))
        emoji, _ = self.face("Noto Color Emoji")
        with self.assertRaises(preview.Unavailable) as failure:
            emoji.shape("012", "source-characters")
        self.assertEqual(failure.exception.details["reason"], "color-glyph-paint-required")
        self.assertIn("COLR", failure.exception.details["tables"])

    def test_source_blob_corruption_is_rejected_before_shaping(self):
        _, data = self.face("Lato")
        original = next(row for row in self.sources.tree.values() if row["path"].endswith("/Lato-Regular.ttf"))
        with tempfile.TemporaryDirectory(prefix="preview-source-pin-") as name:
            work = Path(name)
            (work / "sources").mkdir()
            (work / "tree.json").write_text(json.dumps({"sha": self.sources.revision, "truncated": False, "tree": [original]}))
            (work / "sources" / original["sha"]).write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
            with self.assertRaisesRegex(ValueError, "Git blob mismatch"):
                preview.Sources(work, self.sources.revision).read(original["path"])

    def test_owner_families_preview_from_their_pinned_repository_source(self):
        owned = [row["id"] for row in self.catalog.get("owner", [])]
        if not owned:
            self.skipTest("this catalog has no owner families (tools/font-catalog.mjs --owner)")
        root = Path(__file__).resolve().parents[1]
        for family in (row for row in self.catalog["families"] if row["id"] in owned):
            row, custody = preview.build_family(family, preview.OWNER_META, {}, None, (args.catalog.parent, root))
            self.assertIn(row["preview"]["kind"] if row["preview"] else None, ("name", "source-characters", None))
            self.assertEqual(row["sourceFont"]["url"], preview.selected_face(family)[0]["sourceUrl"])
            self.assertEqual({axis["tag"] for axis in row["sourceAxes"]}, {axis["tag"] for axis in family["axes"]})
            provenance = json.loads((args.catalog.parent / "families" / family["id"] / "provenance.json").read_bytes())
            with tempfile.TemporaryDirectory(prefix="owner-source-pin-") as name:
                changed = Path(name) / provenance["source"]["path"]
                changed.parent.mkdir(parents=True)
                data = (root / provenance["source"]["path"]).read_bytes()
                changed.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
                with self.assertRaisesRegex(ValueError, "differs from its pin"):
                    preview.build_family(family, preview.OWNER_META, {}, None, (args.catalog.parent, Path(name)))


if __name__ == "__main__":
    unittest.main(argv=[sys.argv[0]], verbosity=2)
