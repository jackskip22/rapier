---
name: rapier-math
description: Typeset TeX math to self-contained SVG or MathML synchronously and offline with npx rapier-math add. Embedded Latin Modern outlines, Markdown and rehype adapters, streaming reuse and responsive browser fitting. Node 22+.
---

# TeX Math

The npm package and command are `rapier-math`. Render TeX formulas synchronously to SVG with embedded Latin Modern outlines or to Presentation MathML with no runtime dependencies, DOM requirement or remote font requests.

| Entry | Use |
| --- | --- |
| `rapier-math` | `render(tex, options)` (`{svg, width, height, depth, lines, fitted, errors}`), `renderToString(tex, options)`, `parse(tex)`, `fit(container)`, `observe(container)`. |
| `rapier-math/mathml` | `toMathML(tex, options)` (`{mathml, status, errors, source, metrics}`) and `parse(tex)` with zero font decoding. |
| `rapier-math/combined` | `renderWithMathML(tex, options)` returning both SVG and MathML from one parse. |
| `rapier-math/accessible` | `renderAccessible(tex, options)` (`{html, presentation, errors, semantics}`) paired with `rapier-math/accessible.css`. |
| `rapier-math/markdown-it` | `md.use(rapierMath, options)` for `\(...\)`, `\[...\]` and `$$...$$` (`{singleDollar: true}` opts in `$...$`). |
| `rapier-math/rehype` | `rehypeRapierMath(options)` placed after `rehype-sanitize` in a `remark-math` + `remark-rehype` pipeline. |
| `rapier-math/stream` | `createMarkdownStream(renderMarkdown, options)` and `createMathSession(limits)` for streamed model output. |
| `rapier-math/delimiters` | `createMathMatcher(source, options)` returning exact UTF-16 formula spans in raw text. |
| `rapier-math/classic` | `dist/rapier-math.js` (`globalThis.RapierMath`), one self-contained browser script with font outlines included. |

```js
import {render, observe} from 'rapier-math';

const source = String.raw`\frac{-b\pm\sqrt{b^2-4ac}}{2a}`;
const result = render(source, {displayMode: true});
if (result.errors.length) element.textContent = source;
else {
  element.innerHTML = result.svg;
  const stop = observe(element); // call stop() before replacing or unmounting
}
```

Keep the original TeX string for editing and copying. Omit `screen` during SSR and initial client hydration so server and client SVG match, then call `observe(container)` after mount to fit wide formulas to narrow columns and snap rules to device pixels. For `markdown-it`, initialize `new MarkdownIt({html: false}).use(rapierMath)`. For `stream`, pass `(text, session) => md.render(text, {rapierMathSession: session})` to `createMarkdownStream`, replace the whole preview whenever `stream.write(chunk)` returns a snapshot, call `stream.finish()` at EOF, and call `stream.abort()` in `finally`.

## Mistakes

| Wrong | Right |
| --- | --- |
| `render('$$x^2$$')` | `render('x^2', {displayMode: true})` (formula APIs take raw TeX without Markdown delimiters) |
| `"\\frac{1}{2}"` unescaped twice | `String.raw`\frac{1}{2}`` in JavaScript source literals |
| Inserting `result.svg` without checking `result.errors` | Check `result.errors.length === 0` first and write `source` to `textContent` on error |
| Passing `screen` during SSR | Omit `screen` on server and initial client render, then run `observe(container)` after hydration |
| Copying `dist/index.mjs` alone into a static site | Copy `dist/rapier-math.js` (`globalThis.RapierMath`) for one file, or bundle/serve `dist/` and `src/` together |
| Running `rapier-math/rehype` before `rehype-sanitize` | Run `rehype-sanitize` (allowing `language-math`, `math-inline`, `math-display` on `code`) before `rapier-math/rehype` |
| Appending `stream.write(chunk)` snapshots | Replace the entire preview with `snapshot.html` and finish with `stream.finish()` |

## CLI

```sh
npx rapier-math add
npx rapier-math add --json
npx rapier-math remove --json
```

`npx rapier-math add` inspects the current folder (or `--path <dir>`), detects `next`, `astro`, `svelte`, `vue`, `react`, `npm` or plain `html` (or accepts an explicit target name or `agents`), installs `rapier-math` (or copies `dist/rapier-math.js` for plain HTML), writes a ready-to-use `<Equation>` component or `typeset` helper, and copies this skill to `.agents/skills/rapier-math/SKILL.md`. `npx rapier-math remove` removes unmodified generated files and preserves files you edited. With `--json`, `add` and `remove` emit one JSON record to stdout.

## Refusals

Check `result.errors` on `render` (`{code, message, offset, command?, suggestion?, sourceOmitted?}`). Codes include `invalid-tex`, `unsupported-command` (check `suggestion`, such as `\frac` for `\farc`), `unsupported-package`, `invalid-source-character`, `invalid-screen`, `unsafe-url` and `resource-limit`. On `toMathML` and `renderAccessible`, check `semantics.status` (`'complete'`, `'presentation-fallback'` or `'refused'`). CLI setup errors carry `MATH_OPTIONS`, `MATH_SETUP` or `MATH_INSTALL` with `error.hint`.
