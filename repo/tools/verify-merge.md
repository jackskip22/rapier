# Verify a merge

Use the pinned Node version, check out the requested head and provision the checks' dependencies.
During development, choose the rows that protect the changed source, Undo, saved work, authority or package boundary.
Run a complete qualification once on the combined release candidate.

## Focused owner checks

The existing row runner is enough when no build is needed:

```sh
node tools/witness-node.mjs --exact source-facts-exact undo-record-admission --jobs 2 --receipt /tmp/owner-checks.json
```

To bind the result to a clean commit and build only the affected profiles:

```sh
node tools/verify-merge.mjs <base> <head> --rows source-facts-exact,undo-record-admission --profiles none
node tools/verify-merge.mjs <base> <head> --rows runtime-pack-roundtrip --profiles reader,full
```

`--profiles none` explicitly requests no build. Use it only for source-only rows or after the required artifact has
already been built from these inputs. The receipt records that no profile build ran; it does not assert artifact currency.
Choose the actual owner rows by inspecting the changed behavior. Neither command infers coverage from file names.

## Final combined Node qualification

```sh
node tools/verify-merge.mjs <base> <head> --full --jobs 2 --receipt /tmp/final-node.json
```

This builds reader, document and full once, keeping full last, then runs every retained Node row. The builder alone
checks exact build reuse and its ordinary gates. Release package proofs and required browser continuations remain
separate; a Node skip is never a browser pass.

## Options and receipts

- `--rows name[,name]` names exact retained rows. Unknown names fail before any build.
- `--profiles reader,full` selects build profiles; `none` explicitly selects no build.
- `--full` runs all profiles and rows. It cannot be combined with a narrower row or profile selection.
- `--jobs N` selects concurrency; the default is 2. No repeated sample runs calibrate this command.
- `--receipt file` selects the receipt path. The default is `dist/verify-merge/receipts/<head>.json`.
- `--directory path` selects the log and default receipt directory.

Choose either an explicit focused scope or `--full`. Omitting scope refuses before doing work.
Receipts record attempted outcomes, unselected rows, build actions, source stability, failures and browser continuations.
Focused receipts never claim complete Node coverage. No previous pass is inherited, and no dependency graph is built.
Uncommitted authored source or a source change during execution makes verification of the named commit fail.
The shared native/browser lock remains required; a busy lock is incomplete verification, never a pass.

The default is release packing. `RAPIER_PACK=fast` is available for development, but package rows that require release
bytes will refuse it. This command does not publish, deploy or run workflows.
