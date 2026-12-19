import assert from 'node:assert/strict';
import {readdirSync, readFileSync, statSync} from 'node:fs';
import {join} from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {frontMatterEnd, linkMask, scanLinks} from './links.mjs';

const FIXTURES_ROOT = fileURLToPath(new URL('../tools/witnesses/fixtures', import.meta.url));

function collectMarkdownFixtures(dir, out = []) {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		let st;
		try { st = statSync(full); } catch { continue; }
		if (st.isDirectory()) collectMarkdownFixtures(full, out);
		else if (/\.(?:md|enex|html|txt)$/i.test(entry)) {
			const bytes = readFileSync(full);
			const text = new TextDecoder('utf-8', {fatal: false, ignoreBOM: false}).decode(bytes);
			out.push({path: full, text});
		}
	}
	return out;
}

function fullWalkReferenceScan(text, helpers) {
	const s = String(text ?? ''), mask = helpers.linkMask(s), tags = helpers.getTags(), defs = helpers.collectDefs(s, mask), out = [], media = [];
	const usedDef = new Set(), definitionEnds = new Map(defs.ranges.map(row => [row.start, row.end]));
	let i = 0;
	if (s[0] === '\uFEFF') i = 1;
	while (i < s.length) {
		if (tags.has(i)) { const tag = tags.get(i), link = helpers.htmlLink(s, tag, media); if (link) out.push(link); i = tag.end; continue; }
		if (mask[i]) { i++; continue; }
		if (definitionEnds.has(i)) { i = definitionEnds.get(i); continue; }
		if (s[i] === '\\') { i += 2; continue; }
		if (s[i] === '<') {
			const a = helpers.parseAutolink(s, i, mask);
			if (a) { out.push(a); i = a.end; continue; }
		}
		if (s[i] === '!' && s[i + 1] === '[' && s[i + 2] === '[') {
			const w = helpers.parseWiki(s, i, mask);
			if (w) { out.push(w); i = w.end; continue; }
		}
		if (s[i] === '[' && s[i + 1] === '[') {
			const w = helpers.parseWiki(s, i, mask);
			if (w) { out.push(w); i = w.end; continue; }
		}
		if (s[i] === '[') {
			const link = helpers.parseMarkdownLink(s, i, mask, defs);
			if (link) {
				out.push(link); if (link.referenceKey) usedDef.add(link.referenceKey);
				if (!link.image) for (let j = link.altStart; j < link.altEnd; j++) {
					const tag = tags.get(j);
					if (tag && tag.end <= link.altEnd) { const child = helpers.htmlLink(s, tag, media); if (child) out.push(child); j = tag.end - 1; continue; }
					if (mask[j] || s[j] !== '!' || s[j + 1] !== '[' || helpers.escaped(s, j)) continue;
					const child = s[j + 2] === '[' ? helpers.parseWiki(s, j, mask) : helpers.parseMarkdownLink(s, j + 1, mask, defs);
					if (child?.image && child.end <= link.altEnd) { out.push(child); if (child.referenceKey) usedDef.add(child.referenceKey); j = child.end - 1; }
				}
				i = link.end; continue;
			}
		}
		i++;
	}
	for (const [key, def] of defs) {
		if (usedDef.has(key)) continue;
		out.push(helpers.linkObj(def.start, def.end, 'reference', def.label, def.dest, def.destStart, def.destEnd, def.anchor, '', {unresolvedDecode: def.unresolvedDecode}));
	}
	out.sort((a, b) => a.start - b.start || a.end - b.end);
	return out;
}

async function buildReferenceScanner() {
	const linksSrc = readFileSync(new URL('./links.mjs', import.meta.url), 'utf8');
	const patched = linksSrc + '\nexport const __refHelpers = {linkMask, getTags: () => maskedHtml, collectDefs, htmlLink, parseAutolink, parseWiki, parseMarkdownLink, escaped, linkObj};\n';
	const encoded = 'data:text/javascript;base64,' + Buffer.from(
		patched.replace(/from '\.\/frontmatter\.mjs'/g, "from '" + new URL('./frontmatter.mjs', import.meta.url).href + "'")
			.replace(/from '\.\/model\.mjs'/g, "from '" + new URL('./model.mjs', import.meta.url).href + "'")
			.replace(/from '\.\.\/spec\/md-assets\.mjs'/g, "from '" + new URL('../spec/md-assets.mjs', import.meta.url).href + "'")
			.replace(/from '\.\.\/editor\/source-facts\.mjs'/g, "from '" + new URL('../editor/source-facts.mjs', import.meta.url).href + "'")
	).toString('base64');
	const mod = await import(encoded);
	return text => fullWalkReferenceScan(text, mod.__refHelpers);
}

test('scanLinks returns early without allocating a linkMask when a note holds no link-starting characters', () => {
	const seed = '[seed](seed.md)';
	const seedMask = linkMask(seed);
	assert.ok(seedMask instanceof Uint8Array);

	const plainNotes = [
		'',
		'Plain single line note.',
		'# Harbor Watch\n\nSteady wind from the southwest at 14 knots.\n\n- First reading\n- Second reading\n\n#harbor #watch\n',
		'```js\nconst total = items.reduce((a, b) => a + b, 0);\n```\n\nParagraph with *emphasis*, **strong**, `inline()`, and !exclamation marks!\n',
		'---\ntitle: Front Matter Array\ntags: [harbor, lantern]\naliases: [Watchtower]\n---\n\nBody prose with zero link starters, exclamation! colons: hashes #tag and parentheses (notes).\n',
		'\uFEFF# BOM Heading\r\n\r\nParagraph lines\r\n'.repeat(200),
	];

	let uint8Allocations = 0;
	const OrigUint8Array = globalThis.Uint8Array;
	globalThis.Uint8Array = new Proxy(OrigUint8Array, {
		construct(target, args, newTarget) {
			uint8Allocations++;
			return Reflect.construct(target, args, newTarget);
		},
	});
	try {
		for (const note of plainNotes) {
			assert.deepEqual(scanLinks(note), []);
		}
		assert.equal(uint8Allocations, 0);
	} finally {
		globalThis.Uint8Array = OrigUint8Array;
	}
	assert.equal(frontMatterEnd(plainNotes[4]) > 0, true);
});

test('scanLinks produces identical results over every Notes fixture and link kind', async () => {
	const referenceScan = await buildReferenceScanner();
	const fixtures = collectMarkdownFixtures(FIXTURES_ROOT);
	assert.ok(fixtures.length >= 60, 'expected Notes fixtures, found ' + fixtures.length);

	for (const item of fixtures) {
		assert.deepEqual(scanLinks(item.text), referenceScan(item.text), item.path);
	}

	const synthetic = [
		'[Inline](target.md#head "Title")',
		'![Image](attachments/chart.png)',
		'[[Wiki Target|Shown#Section]]',
		'![[attachments/plate.jxl]]',
		'<https://rapier.website/notes>',
		'<a href="other.md#top">HTML anchor</a>',
		'<img src="attachments/photo.webp" alt="Photo">',
		'<audio src="audio/clip.ogg"></audio>',
		'<video src="attachments/demo.mp4"></video>',
		'<picture><source src="attachments/hero.jxl"><img src="attachments/hero.png"></picture>',
		'[Ref link][r1]\n\n[r1]: target.md#sec\n[unused]: orphan.md',
		'[![Nested](attachments/icon.png)](outer.md)',
		'\\[escaped](not-a-link.md) and `[[code]]` and <!-- <a href="comment.md">x</a> -->',
		'---\ntags: [a, b]\n---\n![[after-frontmatter.png]] and [def-ref]\n\n[def-ref]: dest.md',
		'\uFEFF[[bom-wiki]]',
	];

	for (const sample of synthetic) {
		assert.deepEqual(scanLinks(sample), referenceScan(sample), sample);
	}
});
