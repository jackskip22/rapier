# Benchmark

Run this benchmark against your own workload before choosing a diff. These results describe Rapier Diff 2.1.1,
jsdiff 9.0.0 and diff-match-patch 1.0.5. The script calls their public APIs.

## Run it

Use Node 22.23.3 and curl. Install measurement dependencies outside the package, then run from this directory:

```sh
bench_deps=$(mktemp -d)
npm install --prefix "$bench_deps" --no-save diff@9.0.0 diff-match-patch@1.0.5 esbuild@0.25.10 terser@5.51.2
RAPIER_BENCH_DEPS="$bench_deps/node_modules" node bench/run.mjs > benchmark.json
RAPIER_BENCH_DEPS="$bench_deps/node_modules" node bench/size.mjs --check
```

`bench/corpus.json` pins 31 public revision pairs by URL, SHA-256 and byte length. Fifteen are prose revisions from
MDN, the TypeScript website, Node.js, the Rust book and Vue. Sixteen are code revisions from Go, TypeScript, OpenJDK,
CPython, Rust and Linux, including ArrayList and Fraction refactors. The script downloads missing snapshots with
curl and verifies every cached snapshot. No downloaded source is included here.

`RAPIER_BENCH_CACHE` selects the cache (default: the system temporary directory's `rapier-diff-bench`).
`RAPIER_BENCH_TRIALS` changes the five measured trials. `RAPIER_BENCH_WARMUPS` changes the five warmups. `RAPIER_BENCH_BASELINE` can point to an older unpacked package
for a comparison using the same input and method.

The large cases repeat pinned Node.js documentation to exactly 1,048,576 UTF-8 bytes with 50 scattered word edits,
and pinned Linux source to 20,000 lines with 80 scattered word edits. A separate 20,000-line repeated-source case
replaces every seventh identifier, beginning at line 1. These are derived stress cases, not historical revisions.

## Method

One engine runs at a time, with five warmups and five measured calls per pair. Time is the median for each pair.
Corpus rows sum those medians. Loading modules, downloading, generating input and checking output are outside timing.
Worker startup is outside timing. Each case has an external 120-second deadline including its warmup and trials.

Rapier uses its default search limit and explicit prose/code modes, without a parser. `rapier/lines` uses `diffWords`
for revisions and the 1 MiB case, and `diffLines` for 20,000-line cases. jsdiff uses `diffWordsWithSpace` or `diffLines`
with a 10-second limit. DMP uses `diff_main` with no internal timeout, then `diff_cleanupSemantic`.

Every output must have ordered, disjoint edits and exactly equal gaps and suffixes. These checks reconstruct both
sources. “Edits” counts adjacent replacement regions, not restoration concerns or minimality. “Marked” counts the
UTF-16 units removed plus inserted. “Word splits” counts boundaries inside letter, mark, digit or underscore runs.
Fewer word splits generally make prose and identifiers easier to read. Fewer marked units or edits alone do not
prove readability. Whole words, moved sections and paired formatting need human review too.

## Measured result

Node v22.23.3. Intel(R) Xeon(R) Processor @ 2.10GHz. Times are milliseconds. All outputs passed exact reconstruction.

| Input | Engine | Time (ms) | Edits | Marked UTF-16 | Word splits |
| --- | --- | ---: | ---: | ---: | ---: |
| Code revisions (16) | rapier | 18.47 | 91 | 3,666 | 0 |
| Code revisions (16) | rapier/lines | 13.73 | 88 | 3,152 | 0 |
| Code revisions (16) | jsdiff | 116.27 | 137 | 3,070 | 0 |
| Code revisions (16) | diff-match-patch | 15.55 | 79 | 3,200 | 20 |
| Prose revisions (15) | rapier | 14.32 | 108 | 2,093 | 0 |
| Prose revisions (15) | rapier/lines | 12.73 | 102 | 1,825 | 0 |
| Prose revisions (15) | jsdiff | 127.19 | 109 | 1,813 | 0 |
| Prose revisions (15) | diff-match-patch | 8.74 | 98 | 1,461 | 54 |
| 1 MiB prose, 50 scattered edits | rapier | 38.98 | 50 | 1,154 | 0 |
| 1 MiB prose, 50 scattered edits | rapier/lines | 30.10 | 50 | 1,100 | 0 |
| 1 MiB prose, 50 scattered edits | jsdiff | 137.63 | 50 | 1,100 | 0 |
| 1 MiB prose, 50 scattered edits | diff-match-patch | 25.09 | 55 | 400 | 72 |
| 20,000 code lines, 80 scattered edits | rapier | 20.03 | 80 | 2,402 | 0 |
| 20,000 code lines, 80 scattered edits | rapier/lines | 12.33 | 80 | 7,544 | 0 |
| 20,000 code lines, 80 scattered edits | jsdiff | 9.88 | 80 | 7,544 | 0 |
| 20,000 code lines, 80 scattered edits | diff-match-patch | 14.29 | 84 | 640 | 120 |
| 20,000 repetitive lines, every seventh edited | rapier | 80.30 | 2,858 | 100,030 | 0 |
| 20,000 repetitive lines, every seventh edited | rapier/lines | 17.85 | 2,858 | 202,918 | 0 |
| 20,000 repetitive lines, every seventh edited | jsdiff | 1762.97 | 2,858 | 202,918 | 0 |
| 20,000 repetitive lines, every seventh edited | diff-match-patch | 450.59 | 2,858 | 202,802 | 8 |

Rapier preserved whole words on every case. It refined both scattered-edit files within its default limit and was
much faster than jsdiff on the repetitive case. `rapier/lines` was faster than jsdiff's word API on both revision
corpora and the 1 MiB file. Jsdiff's line API was slightly faster on the 20,000-line code case. DMP was faster than
`diff` on the revision corpora and scattered-edit files, with boundaries inside words. Timing varies by runtime and
machine.

For size, `bench/size.mjs` bundles `index`, `lines`, `merge` and `diff` alone with esbuild 0.25.10 (ES2022, ESM, tree shaking and minification),
then applies gzip level 9. It also measures each source module with Terser 5.51.2 (two compression passes, module
mode, ECMA 2022, mangling, no comments). `--write` updates the README's tables. `--check` verifies them. Module gzip
sizes are independent measurements and must not be added to predict a bundled import. The merge entry includes
its diff dependencies.

`bench/tiers.mjs` uses the same dependencies and cache. It cuts the pinned revisions into comparisons of about 1 KB,
100 KB and 1 MiB, times all four engines on each, applies every Rapier result back with `restore`, `restoreEdits`
and jsdiff's `applyPatch` on `toPatch`, and merges two-branch splits of the real changes against diff-match-patch's
`patch_apply` and jsdiff's `applyPatch`. `--write` fills the README's speed table.

```sh
RAPIER_BENCH_DEPS="$bench_deps/node_modules" node bench/tiers.mjs --write > tiers.json
```
