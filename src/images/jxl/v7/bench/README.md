# Benchmarks behind the README

Each measured line in the README has its script here. Install the tools a script names beside `jpegxl`, and set
`JXL_DJXL` and `JXL_SSIMULACRA2` to libjxl's `djxl` and `ssimulacra2` (libjxl 0.13.0) for the look.

## Module sizes

Each size covers one file, compressed with Brotli quality 11 in text mode. The inventory lists the default import, any separate host-specific files and the CLI entry. The precompiled entries use the separate WebAssembly files listed in the table. [Module files and sizes](module-files.tsv)

## Still photos at a matched look

From the source or public repository, run this with Node 22.3+, Python 3, Pillow, the four Kodak PNGs and the libjxl 0.13.0 tools. It rebuilds all 404 measurements, the table below and its comparison.

```sh
python3 bench/cjxl-kodak.py node_modules/jpegxl pictures/kodak --tools /path/to/libjxl/tools
```

For another package on the same four inputs, add `--reference bench/cjxl-kodak.tsv` to reuse the 400 cjxl measurements. The four package files are always encoded, decoded and scored again.

Four Kodak photos, each 768 × 512 pixels, encoded at effort 7 and quality 90 with three helpers. Each cjxl 0.13.0 column estimates the smallest file that matches the same photo on that column's metric. All sizes are bytes.

| Kodak photo | `jpegxl` | cjxl at the same SSIMULACRA 2 | cjxl at the same Butteraugli 3-norm | cjxl at the same ColorVideoVDP |
| --- | ---: | ---: | ---: | ---: |
| 03 | 42,519 | 48,645 | 43,245 | 50,005 |
| 05 | 102,983 | 113,111 | 102,283 | 106,641 |
| 13 | 140,360 | 147,973 | 136,233 | 144,627 |
| 23 | 41,368 | 45,550 | 41,583 | 44,259 |
| Total | 327,230 | 355,279 | 323,344 | 345,532 |

On four Kodak photos at effort 7 and quality 90, total file size was 7.9% smaller than cjxl 0.13.0 at the same SSIMULACRA 2 score, 1.2% larger at the same Butteraugli 3-norm and 5.3% smaller at the same ColorVideoVDP score.

Both encoders received the same 8-bit RGB pixels. For each photo, cjxl ran at efforts 1–10 and ten distances from 0.2 to 3.0. Each file was decoded with djxl 0.13.0 to 8-bit RGB. ColorVideoVDP 0.5.7 used the `standard_4k` display. Within each cjxl effort, interpolate log file size between the two readings that bracket the score, then take the smallest estimate across efforts. [Sizes and scores for all 404 files](cjxl-kodak.tsv)

## Astro

```sh
node bench/astro.mjs node_modules pictures/ out/astro
node bench/jpeg-exact.mjs node_modules pictures/
```

`astro.mjs` builds one page of every picture at 600 and 1200 px, with Astro's default WebP and with `format="jxl"`,
then compares each pair. Photos are the files that are not exact. Pictures: Kodak's 24 and 76 openly licensed
photographs, charts and screenshots, 200 files. Astro 7, sharp 0.35.

| Measured | Result |
| --- | --- |
| Photos, 150 files | 23.8% smaller than WebP on average. Look 75.3 against WebP's 74.4, lower on 64 of 150. |
| JPEGs, exact | 17.9% smaller. Every file restores exactly. |

## Vite

```sh
node bench/vite.mjs node_modules pictures/
node bench/jpeg-exact.mjs node_modules jpegs/
```

Each PNG at the plug-in's default, quality 90, against sharp's WebP and AVIF at the smallest quality with the same
SSIMULACRA 2. Pictures: Kodak 23 and 11 phone photographs at 2,560 px.

| Measured | Result |
| --- | --- |
| Photos | 39.2% smaller than WebP, 11.4% smaller than AVIF, at the same look. |
| Camera JPEGs, exact | 17.3% smaller. Every file restores exactly. |

## Cloudflare Workers

```sh
node bench/jpeg-exact.mjs node_modules phone-jpegs/
```

What `npx jpegxl public/ --out public/` writes for each JPEG, at effort 3. Phone photographs of 12 to 46.5 MP.

| Measured | Result |
| --- | --- |
| Phone JPEGs, exact | 17.9% smaller (median). Every file restores exactly. |

## Lossless server photos (effort 10)

```sh
node bench/server-exact.mjs photos/ --cli node_modules/jpegxl/dist/cli.mjs --jobs 4 --cjxl /path/to/cjxl
```

This compares lossless files with cjxl at effort 11. Add `--cjxl-effort 10` to compare effort 10. The command prints bytes and times per file and in total. Use `--json` for JSON lines.

The table uses the four original Kodak PNGs. Each native input ran with four threads. The package wrote identical files with one and four jobs. Every result decoded to the same RGBA8 pixels as the source with djxl 0.13.0.

| Kodak photo | `jpegxl` effort 10, bytes | cjxl effort 10, bytes | cjxl effort 11, bytes |
| --- | ---: | ---: | ---: |
| 01 | 445,008 | 452,566 | 451,081 |
| 03 | 311,611 | 327,155 | 317,633 |
| 08 | 486,524 | 497,646 | 492,724 |
| 23 | 363,187 | 369,856 | 366,088 |
| Total | 1,606,330 | 1,647,223 | 1,627,526 |

For single-file timing, each encoder ran one fresh process per photo on the same four cores. The package used `--effort 10 --exact --jobs 4`. cjxl used `--num_threads=4 -d 0` and effort 10 or 11. Each setting ran once in its own block. Elapsed times cover process launch through exit, with decoding checked afterward.

| Kodak photo | `jpegxl` effort 10, s | cjxl effort 10, s | cjxl effort 11, s |
| --- | ---: | ---: | ---: |
| 01 | 32.28 | 13.98 | 493.52 |
| 03 | 29.22 | 13.64 | 369.34 |
| 08 | 36.26 | 18.74 | 458.91 |
| 23 | 26.41 | 19.86 | 442.87 |
| Total | 124.17 | 66.22 | 1,764.64 |
