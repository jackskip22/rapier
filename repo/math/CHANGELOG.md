# Changelog

## 3.1.1 (2026-12-14)

**Full Changelog**: https://github.com/jackskip22/rapier-math/compare/v3.1.0...v3.1.1

- The sources and the bundle carry only their license text. Nothing else changes.

## 3.1.0 (2026-11-29)

**Full Changelog**: https://github.com/jackskip22/rapier-math/compare/v3.0.0...v3.1.0

- `npx rapier-math add` sets it up in HTML, npm, React, Vue, Svelte, Astro, Next or an agent's project. `remove` takes it out.
- `skills/rapier-math/SKILL.md` tells agents how to use it.

## 3.0.0 (2026-10-31)

- Breaking: types: `renderWithMathML` and `renderAccessible` take no `preview` or `caret`.
- Types: `markdown-it` takes extra `env` fields; `rehype` works without a `VFile`.
- Types: the classic `RapierMath` global is a `var`.
- `node src/tools/build-math.mjs --package .` refreshes source receipts and checksums.

## 2.7.0 (2026-10-20)

- `\verb` and `\verb*` set verbatim text.
- `\mathchoice` picks its branch by display or script style, in SVG and MathML.
- Prescripts render as `mmultiscripts` in MathML.
- Monospace punctuation, visible space and the sharp s use Latin Modern Mono outlines.

## 2.6.1 (2026-10-18)

- Use the font's ellipses and correct extensible arrow sizes.
- Match amscd row spacing and under-accent attachment points.
- Correct chemistry labels, state spacing and superscripts.
- Keep chemistry arrows at least 2 em wide in MathML.
- Include the Latin Modern Mono sharp s outline for monospace text.
- Preserve exact math fence source in shared Markdown rules.
