# Font catalog and installation

The catalog and installer load on demand. They do not enter the editor's startup bundle or change the selected font. The browsing sheet and publication are the lead's.

## Catalog source

The build uses credential-free Google Fonts public metadata at `https://fonts.google.com/metadata/fonts`, ordered by its popularity value and then exact family name. Each family must match one exact `METADATA.pb` name in a pinned `google/fonts` Git tree. All root TTF/OTF faces in that family directory are converted to complete WOFF2 files. No menu fonts, CSS subsets, or `text=` samples become catalog assets.

The build-time producer and assembler are `tools/font-catalog-source.py` and `tools/font-catalog.mjs`. The producer captures provenance and checks complete cmap and glyph preservation. The assembler rechecks source Git blobs, complete family membership, full font and license bytes, output SHA-384 pins, and actual admission through the existing Draw font parser. Network, hash or encoding failures stop the build. They never silently change the ranked selection.

Each family carries its name, category, actual face variants, variable axes, declared language subsets, source popularity, complete file pins, and exact OFL 1.0/1.1, Apache 2.0 or Ubuntu 1.0 license. The public ID is `gf-` plus the first 24 hexadecimal SHA-256 digits of the exact family name. Source/cache directory names do not determine identity. `popularity` is the selected ordinal. `sourceRank` is Google's possibly tied value. `sourcePosition` is the ordinal in the complete sorted metadata. Explicit exclusions fill the gaps, so an eligible top-N set is never presented as an unqualified raw top-N list. Empty `subsets` means the upstream metadata did not declare language coverage. It never implies an inferred language.

Catalog asset URLs are relative `families/<id>/<content-addressed-name>` paths by default. The caller supplies the catalog's exact pinned URL as `baseUrl`. Publication may instead set an approved absolute HTTPS asset base. The generator does not upload anything.

`--additions` appends the eight complete families in `FONT_CATALOG_ADDITIONS` after the ranked slice. The generator and admission share that one fixed list, including each exact name, ID, source rank and position, the source revision and the public metadata hash. Missing, guessed, reordered or overlapping additions refuse. Ranked families and exclusions still cover source positions without gaps. Additions do not fill or relabel those gaps. The final collection has 1,000 ranked families and eight additions.

## Reproduce the measured collection

The private return at `handover/returns/astra/astra-font-catalog-20261024/catalog/` contains the exact public metadata capture, its receipt, the admitted 1,000-family catalog and measured budget. `ENCODER.md` in that return gives the native encoder build recipe. `HOSTING.md` gives the bounded publication layout. Python fontTools 4.61.1 / Brotli 1.2.1 inspect the output. The measured native Google WOFF2 encoder uses Brotli 1.1.0. The encoder's adjacent `.json` receipt must identify its actual binary, source commit and Brotli version.

From the repository root, with Node 22.23.4 and the encoder prepared:

```sh
python3 -m venv /tmp/rapier-font-catalog-python
/tmp/rapier-font-catalog-python/bin/pip install fonttools==4.61.1 Brotli==1.2.1 uharfbuzz==0.57.0
mkdir -p /tmp/rapier-font-source
cp handover/returns/astra/astra-font-catalog-20261024/catalog/source-metadata.json /tmp/rapier-font-source/metadata.json
cp handover/returns/astra/astra-font-catalog-20261024/catalog/metadata-receipt.json /tmp/rapier-font-source/metadata-receipt.json
node repo/tools/font-catalog.mjs \
  --work /tmp/rapier-font-source --out /tmp/rapier-font-catalog \
  --revision e7db6ca603fd4862010383ff17ffd6cc4ffac1c0 \
  --encoder /absolute/path/to/woff2_compress \
  --python /tmp/rapier-font-catalog-python/bin/python --additions
node repo/tools/font-catalog.mjs --measure /tmp/rapier-font-catalog/catalog.json
node --test repo/tools/font-catalog.test.mjs
```

The source work directory resumes only verified bytes. Use a fresh output directory for a release inventory. Without a saved metadata capture, the producer captures the current public response. The additions require their exact original capture and refuse any other response. Rebuilding records the actual current converter identity and generation time, so the final catalog hash is newly computed even when the selected assets have the same pins. Measurement retains the 100/300/1,000 ranked slices and adds `total` for the complete collection. Preview budgets include the full collection too.

The measured eligible sets contain 305 / 839 / 2,290 WOFF2 files and 63,948,756 / 206,976,500 / 453,154,324 font bytes for 100 / 300 / 1,000 families. Exact family license copies add 449,669 / 1,367,422 / 4,592,819 bytes. Seven explicit source/license/intake exclusions precede the 1,000th eligible family. None changes font permission flags or the intake's existing size bounds.

With the eight additions, the measured collection contains 1,008 families and 2,301 complete WOFF2 files: 456,173,440 font bytes and 4,628,019 bytes of family license copies. The original 1,000 family records and asset pins are unchanged. The additions contribute 11 files and 3,019,116 font bytes.

For the approved same-repository hosting layout, the return's `plan-release-groups.py` stages whole families into bounded revision trees. After the lead publishes those trees, `bind-release-groups.mjs` takes an explicit map of real group commits and rewrites only download URLs. The final bound catalog receives a new pin after exact URL, byte and CORS readback. Neither helper publishes.

## Generate and consume previews

Preview generation is an explicit second step. It uses the existing catalog and verified source cache, does not reconvert font binaries, and does not change the family installer contract. Prepare fontTools 4.61.1 and uharfbuzz 0.57.0 with its HarfBuzz 15.0.0, then run:

```sh
node repo/tools/font-catalog.mjs --previews \
  --work /tmp/rapier-font-source --out /tmp/rapier-font-catalog \
  --python /tmp/rapier-font-catalog-python/bin/python
node repo/tools/font-catalog.mjs --measure /tmp/rapier-font-catalog/catalog.json \
  --python /tmp/rapier-font-catalog-python/bin/python
node repo/tools/font-catalog-previews.test.mjs
/tmp/rapier-font-catalog-python/bin/python repo/tools/font-catalog-previews.test.py \
  --work /tmp/rapier-font-source --catalog /tmp/rapier-font-catalog/catalog.json
```

The exact dependency recipe, source selection rules, full schema, measured budgets and exception evidence are in [`PREVIEWS.md`](../../handover/returns/astra/astra-font-catalog-20261024/PREVIEWS.md). The command writes `previews/manifest.json` and shards of at most 100 families, verifies all pins and admission, then attaches `catalog.previews` last. Replacement is atomic per file, not across the whole tree: interruption during in-place replay can leave old catalog pins refusing partial new data. Publish only a completed fresh staging tree. `--measure` validates the local preview set and measures its actual raw and gzip bytes. Its Python helper uses the standard library alone. Preview generation itself requires the pinned shaping dependencies.

The catalog pins the preview manifest by byte length and SHA-384. The manifest pins the shards. Resolve the manifest URL relative to the pinned catalog URL, and each shard URL relative to the manifest URL. The existing verified-data loader must check bytes and SRI **before** JSON parsing and `admitFontPreviewManifest` / `admitFontPreviewShard`. Those pure admission functions enforce shape and source identity. They do not perform downloads or hash verification. The preview module adds no startup dependency.

Consumers must update `previews.mjs` together with the corrected preview data. The exported admission API is unchanged, but each row now requires `sourceAxes` and can carry `italicFallback:true` only when the family has no upright face. Selection prefers an upright regular face, then the upright variant whose weight is nearest 400, with ties going to the heavier weight. Only an italic-only family uses an italic source. `fileSri` identifies the installable WOFF2. `sourceFont.sri` identifies the complete raw TTF/OTF used for shaping and contours.

`sourceAxes` records the selected source's actual fvar `{tag,min,default,max}` values, or `[]` for a static face. Both HarfBuzz and FontTools use `wght=400` clamped to that source's range. Every other coordinate remains at its actual source default. Admission requires exactly those location keys and values and bounds source ranges within the catalog's family union. A static Regular file can share a family with variable files, so family-level axes alone never determine the selected face's coordinates. Paths are unhinted, have no fill/color attributes, and use em coordinates with baseline `y=0` and positive y downward. `w` is positive advance. `ascent` and `descent` are font metrics. Actual `[xMin,yMin,xMax,yMax]` ink bounds are separate and can exceed advance or font metrics because of overhangs and accents.

The current set contains 1,006 family-name paths, Phetsarath's exact pinned Lao autonym as its primary specimen, and one explicit unavailable preview for Noto Color Emoji because its visible glyphs require color-paint interpretation. There are 290 additional main-script samples and no unavailable secondary samples. All eight additions have name outlines. The original ten shards are byte-identical. Missing names retain `nameUnavailable`. Native specimens retain their exact text and pinned language source, or an explicitly labeled source-character list. No fallback font or inferred language claim is used.

The eleven shards total 13,353,757 raw bytes and 4,274,451 gzip bytes. Including the 2,923-byte manifest, 100 / 300 / 1,000 / 1,008 families require 266,800 / 893,754 / 4,243,161 / 4,275,785 gzip bytes with the recorded Python 3.12.14 / zlib 1.3.2 compressor. These are local estimates. Another compressor can change transfer size without changing pinned JSON geometry. Precision remains four decimal em places, so the approximate 3 KB per-family target is exceeded by the full collection.

## Curation

`curation.json` is the editorial layer from dot's curation (24 October): 129 families in six groups, each with one line,
search tags and a suggested pairing, keyed by the catalog's family id and checked against its exact name. It never
changes ranks, files, subsets or licenses. Nine families whose coverage labels differ between the provider's two sources
stay uncurated until that is settled. Zilla Slab stays excluded (embedding flags). Eight more families join only through
the generator's own admission. Join it after generation, before the catalog is pinned:

```sh
node repo/tools/font-catalog.mjs --curation repo/fonts/curation.json --out /tmp/rapier-font-catalog
node repo/tools/font-catalog.mjs --measure /tmp/rapier-font-catalog/catalog.json \
  --python /tmp/rapier-font-catalog-python/bin/python
```

The sheet's search reads a curated family's line and tags as well as its name.

## Install a family

The browsing plug-in supplies these existing owners:

```js
const library = createFontLibrary({
  families: catalog.families,
  baseUrl: pinnedCatalogUrl,
  loader: RapierPluginLoader,
  fonts: _rapierDocumentFonts,
  progress: _rapierProgressOpen,
  outcome: result => { /* Pass installed/error to the existing notice owner. */ },
});
await library.install(familyId);
```

`install` returns the installed faces, licenses, and whether they were reused. Calls for the same family share one pending operation. Different families enter the intake one at a time to bound decoded-font memory. `installed(id)` and `licenses(id)` read the shared personal collection without network requests. A saved document's embedded faces alone do not count as an installed family.

The existing loader verifies every font and license before font intake begins. The intake preserves full license text and source pins with each face. Draw metadata and font subsets keep the license. A subset drops the full-file source claim. A failed or partial intake returns an error. The temporary download set adds no permanent binary cache.

The host owns the Fonts plug-in's catalog pin and loading, Settings row, browsing sheet, and outcome notice. Data downloads follow catalog URLs separately from an embed host's executable plug-in directory. The page's existing network policy still applies. Private or storage-disabled views retain the personal collection only for their existing session lifetime.

## Qualification and boundaries

The focused real-source browser proof covers static regular/bold/italic faces, variable Roboto, Arabic, Devanagari and Japanese. It checks refusal before intake on a bad SHA-384, exact font/license custody, source unchanged on Add, editor and Draw font loading, Draw serialization and subset metadata, and native IndexedDB reload. An exact manual re-upload keeps the previously installed license and origin. Offline reuse makes zero font/license requests and zero intake calls. A built-loader collision case keeps data requests separate from executable providers. Replay instructions and pinned inputs are in `tools/fixtures/font-library/README.md`. The return report records results and exact source receipts.

This proof supplies the unrelated UI seams and font network responses. It does not establish a complete application, CDN or device journey. Draw currently registers custom faces without weight, width or italic descriptors. Its advance calculation does not perform script shaping. Successful loads do not prove arbitrary-axis selection or correct wrapped Draw text. Ordinary Markdown font-resource transport does not yet carry the external license object. The personal collection and Draw recipes do.

## The owner's own fonts

`FONT_CATALOG_OWNER` in `catalog.mjs` pins each family the owner adds (today Geist Serif, from `additions/`). They join a
published catalog without touching its Google families or its ten full preview shards:

```sh
mkdir -p /tmp/published/previews /tmp/stage   # the published catalog.json and its previews/ (manifest and every shard)
cp /tmp/published/catalog.json /tmp/stage/catalog.json
node repo/tools/font-catalog.mjs --owner --out /tmp/stage --encoder /path/to/woff2_compress
node repo/tools/font-catalog.mjs --previews --published /tmp/published --out /tmp/stage --python /path/to/python
```

`--owner` needs the catalog's WOFF2 converter. The recipe's build differs by compiler, so a rebuilt binary is admitted only
when its receipt (`woff2_compress.json`) carries `reproduces: {source, sha384}`, a source face whose WOFF2 the catalog
already pins, and re-encoding it gives exactly those bytes (Lato Regular from google/fonts `e7db6ca603` reproduces
`sha384-f4jo...`). The owner family's `provenance.json` names the encoder actually used. `--previews --published` keeps every
published shard byte for byte, appends the owner rows to the last shard and writes a new manifest. It refuses when this
machine's HarfBuzz or fontTools would not replay the published `source`. Publish the stage's `catalog.json`, `previews/`
(all shards: the manifest names them relative to itself) and `families/<owner id>/` in one commit, then pin it.

## The app's pin

`catalog-pin.json` holds the published, bound catalog's jsDelivr URL (the metadata commit), byte count and SHA-384. The build writes it into the fonts part (`editor/font-library.js`) and refuses a URL that is not `cdn.jsdelivr.net/gh/jackskip22/rapier-plugins@<40-hex commit>/catalog.json`. After the bound catalog is republished, replace the file with the new pin.
