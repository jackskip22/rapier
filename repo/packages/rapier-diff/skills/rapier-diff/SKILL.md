---
name: rapier-diff
description: Compare prose, Markdown and code, merge three-way edits and restore individual changes with npx rapier-diff add. Exact UTF-16 ranges, moved blocks, renamed bindings and HTML review output. Node 22+.
---

# Document and Code Diff

The npm package and command are `rapier-diff`. Compare strings of prose, Markdown or code into exact UTF-16 edit ranges and human-readable concerns, restore individual changes without losing later edits, and run three-way merges with no runtime dependencies.

| Entry | Use |
| --- | --- |
| `rapier-diff` | `diff(before, after, options)` (`{edits, changes, fallback?}`) and `merge(base, mine, theirs, options)` (`{text, conflicts}`). |
| `rapier-diff/restore` | `restore(before, after, result, ids)` and `restoreEdits(before, after, result, ids)` to revert selected `change.id` concerns while keeping the rest. |
| `rapier-diff/html` | `toHTML(before, after, result)` (`<del>`/`<ins>` with `data-change`), `toReview(before, after, result, {render})` and `reviewCSS`. |
| `rapier-diff/review` | `review(before, after, result)` (`{items}`), `blocks(text)` and `marked(text, block, marks)` for folded block-by-block Markdown review. |
| `rapier-diff/summary` | `summary(before, after, result, {chars})` returning compact `{changes, omitted}` rows within a character budget. |
| `rapier-diff/patch` | `toPatch(before, after, {beforeName, afterName, context})` unified diff text. |
| `rapier-diff/lines` | `diffLines(before, after)` and `diffWords(before, after)` lightweight `{value, added?, removed?}` parts (~2 KB gzip). |
| `rapier-diff/markdown` | `markdown(markdownItInstance, {code})` structural reader for sections, lists, tasks, tables, cells and links. |
| `rapier-diff/js` | `js(acornModule)` structural reader for JavaScript declarations, scopes, imports and renames. |
| `rapier-diff/merge` | `merge(base, mine, theirs, options)` standalone entry. |

```js
import {diff, merge} from 'rapier-diff';
import {toHTML} from 'rapier-diff/html';
import {restore} from 'rapier-diff/restore';

const result = diff(before, after, {as: 'auto'});
const html = toHTML(before, after, result);
const revertedFirst = result.changes.length ? restore(before, after, result, [result.changes[0].id]) : after;
const merged = merge(base, mine, theirs); // {text, conflicts: [{at: [start, end], theirs}]}
```

`edits` are ordered, disjoint half-open UTF-16 ranges (`before.slice(...edit.before)` and `after.slice(...edit.after)`). Unchanged gaps plus either side's `edits` reconstruct `before` and `after` exactly, CRLF and surrogate pairs included. `changes` group `edits` into concerns with `id`, `kind` (`'insert'`, `'delete'`, `'replace'`, `'move'`, `'rename'` or `'format'`), `unit` and `edits` indices.

## Mistakes

| Wrong | Right |
| --- | --- |
| Treating `edit.before` as UTF-8 bytes or line numbers | Slice JavaScript strings directly: `before.slice(edit.before[0], edit.before[1])` |
| Calling `restore(before, editedAfter, result, ids)` | Pass the exact `before` and `after` strings that produced `result` |
| Building `<del>`/`<ins>` HTML from unescaped slices | Call `toHTML(before, after, result)` which escapes HTML entities and sets `data-change` |
| Expecting `merge` to throw on conflicts | Check `merged.conflicts` (`[{at, theirs}]`), where `merged.text` holds `mine` at `at` |
| Passing `MarkdownIt` constructor to `markdown()` | Pass a configured instance: `markdown(new MarkdownIt({html: false}))` |

## CLI

```sh
npx rapier-diff add
npx rapier-diff add --json
npx rapier-diff remove --json
```

`npx rapier-diff add` inspects the current folder (or `--path <dir>`), detects `next`, `astro`, `svelte`, `vue`, `react`, `npm` or plain `html` (or accepts an explicit target name or `agents`), installs `rapier-diff` (or copies its pure-ESM modules into `./rapier-diff/` for plain HTML), writes a ready-to-use `<DiffView>` component or `compareText` helper, and copies this skill to `.agents/skills/rapier-diff/SKILL.md`. `npx rapier-diff remove` removes unmodified generated files and preserves files you edited. With `--json`, `add` and `remove` emit one JSON record to stdout.

## Refusals and Fallbacks

Exceeding `limit` (`1e7` default) marks the unrefined span `coarse: true` on its `Edit` while keeping reconstruction exact. If a `structure` reader throws or returns invalid spans, `diff` completes a plain comparison and reports `result.fallback.structure` (`'threw'`, `'invalid'` or `'limit'`). Invalid `from` edit history reports `result.fallback.from = 'invalid'`. `restore` throws a `TypeError` if `result` does not match `before` and `after`. CLI setup errors carry `DIFF_OPTIONS`, `DIFF_SETUP` or `DIFF_INSTALL` with `error.hint`.
