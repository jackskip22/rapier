import assert from 'node:assert/strict';
import test from 'node:test';
import {
	aliasesOf,
	cardPropertiesOf,
	parseFrontMatter,
	propertiesOf,
	serializeFrontMatter,
	setCardProperties,
	setProperty,
	setTags,
	stripFrontMatter,
	tagsOf,
} from './frontmatter.mjs';
import {frontmatterCorpus} from '../tools/witnesses/_frontmatter-corpus.mjs';

test('parseFrontMatter memoizes by exact text and distinguishes newline and BOM variants', () => {
	const lf = '---\ntitle: Harbor Observatory\ntags:\n  - harbor\n  - lantern\n---\n\nBody text.\n';
	const lfCopy = (' ' + lf).slice(1);
	const crlf = lf.replace(/\n/g, '\r\n');
	const bom = '\uFEFF' + lf;
	const plain = '# Plain Note\n\nNo front matter here.\n';
	const plainCopy = (' ' + plain).slice(1);

	const first = parseFrontMatter(lf);
	const second = parseFrontMatter(lfCopy);
	assert.equal(second, first);

	const firstPlain = parseFrontMatter(plain);
	const secondPlain = parseFrontMatter(plainCopy);
	assert.equal(secondPlain, firstPlain);

	const crlfParsed = parseFrontMatter(crlf);
	const bomParsed = parseFrontMatter(bom);
	assert.notEqual(crlfParsed, first);
	assert.equal(crlfParsed.eol, '\r\n');
	assert.notEqual(bomParsed, first);
	assert.equal(bomParsed.bom, '\uFEFF');

	assert.throws(() => parseFrontMatter(null), TypeError);
	assert.throws(() => parseFrontMatter(42), TypeError);
});

test('two callers editing or mutating front matter results cannot see each other changes', () => {
	const src = '---\ntitle: Watchtower\ntags:\n  - north\n  - beacon\naliases: [Tower]\npin: true\ncolor: teal\n---\n\nObservation log.\n';
	const callerA = parseFrontMatter(src);
	const callerB = parseFrontMatter(src);

	assert.ok(Object.isFrozen(callerA));
	assert.ok(Object.isFrozen(callerA.fields));
	for (const field of callerA.fields) {
		assert.ok(Object.isFrozen(field));
		if (Array.isArray(field.value)) assert.ok(Object.isFrozen(field.value));
	}

	assert.throws(() => { callerA.body = 'tampered'; }, TypeError);
	assert.throws(() => { callerA.present = false; }, TypeError);
	assert.throws(() => { callerA.fields.push({key: 'injected', value: 1, raw: 'injected: 1\n'}); }, TypeError);
	assert.throws(() => { callerA.fields[0].value = 'tampered'; }, TypeError);
	assert.throws(() => { callerA.fields[1].value.push('injected'); }, TypeError);

	assert.equal(Reflect.set(callerA, 'body', 'tampered'), false);
	assert.equal(Reflect.set(callerA.fields[0], 'value', 'tampered'), false);
	assert.equal(Reflect.set(callerA.fields[1].value, 0, 'tampered'), false);

	assert.equal(callerB.body, '\nObservation log.\n');
	assert.equal(callerB.fields[0].value, 'Watchtower');
	assert.deepEqual(callerB.fields[1].value, ['north', 'beacon']);

	const outA = serializeFrontMatter(callerA, {title: 'North Watch', tags: ['alpha'], extra: 'a'});
	const outB = serializeFrontMatter(callerB, {title: 'South Watch', tags: ['beta', 'gamma'], pin: undefined});
	assert.notEqual(outA, outB);
	assert.equal(parseFrontMatter(outA).fields.find(f => f.key === 'title').value, 'North Watch');
	assert.deepEqual(tagsOf(outA), ['alpha']);
	assert.equal(parseFrontMatter(outB).fields.find(f => f.key === 'title').value, 'South Watch');
	assert.deepEqual(tagsOf(outB), ['beta', 'gamma']);
	assert.equal(propertiesOf(outB).has('pin'), false);

	assert.equal(parseFrontMatter(src).fields[0].value, 'Watchtower');
	assert.deepEqual(tagsOf(src), ['north', 'beacon']);

	const tagsA = tagsOf(src);
	tagsA.push('mutated');
	assert.deepEqual(tagsOf(src), ['north', 'beacon']);

	const aliasesA = aliasesOf(src);
	aliasesA[0] = 'Mutated';
	assert.deepEqual(aliasesOf(src), ['Tower']);

	const propsA = propertiesOf(src);
	propsA.set('title', 'Mutated');
	assert.equal(propertiesOf(src).get('title'), 'Watchtower');

	const cardA = cardPropertiesOf(src);
	cardA.color = 'pink';
	assert.equal(cardPropertiesOf(src).color, 'teal');

	const propEditA = setProperty(src, 'title', 'First Caller');
	const propEditB = setTags(src, ['harbor']);
	const propEditC = setCardProperties(src, {color: 'blue', pin: false});
	assert.equal(propertiesOf(propEditA).get('title'), 'First Caller');
	assert.deepEqual(tagsOf(propEditB), ['harbor']);
	assert.equal(cardPropertiesOf(propEditC).color, 'blue');
	assert.equal(cardPropertiesOf(src).color, 'teal');
	assert.equal(stripFrontMatter(src), '\nObservation log.\n');
});

test('parseFrontMatter cache is bounded so memory stays flat and preserves corpus results', () => {
	const corpus = frontmatterCorpus();
	const snapshots = corpus.map(item => {
		const p = parseFrontMatter(item.text);
		return {
			present: p.present,
			eol: p.eol,
			bom: p.bom,
			block: p.block,
			body: p.body,
			fields: p.fields.map(f => ({key: f.key, value: Array.isArray(f.value) ? [...f.value] : f.value, raw: f.raw})),
		};
	});

	const seed = '---\ntitle: Seed Entry\ntags: [one, two]\n---\n\nSeed body.\n';
	const seedRef = new WeakRef(parseFrontMatter(seed));

	for (let i = 0; i < 4000; i++) {
		const note = '---\ntitle: Note ' + i + '\ntags:\n  - tag-' + (i % 31) + '\n---\n\n' + 'Paragraph words '.repeat(40) + i + '\n';
		const a = parseFrontMatter(note);
		const b = parseFrontMatter(note);
		assert.equal(a, b);
	}

	const afterEviction = parseFrontMatter((' ' + seed).slice(1));
	const oldSeed = seedRef.deref();
	if (oldSeed) assert.notEqual(afterEviction, oldSeed);
	assert.equal(afterEviction.fields[0].value, 'Seed Entry');
	assert.equal(serializeFrontMatter(afterEviction, {title: 'Updated Seed'}).includes('title: Updated Seed'), true);

	const huge = '---\ntitle: Oversize\n---\n\n' + 'x'.repeat(100000);
	const hugeA = parseFrontMatter(huge);
	const hugeB = parseFrontMatter((' ' + huge).slice(1));
	assert.notEqual(hugeA, hugeB);
	assert.deepEqual(hugeA, hugeB);

	corpus.forEach((item, idx) => {
		const again = parseFrontMatter((' ' + item.text).slice(1));
		assert.deepEqual({
			present: again.present,
			eol: again.eol,
			bom: again.bom,
			block: again.block,
			body: again.body,
			fields: again.fields.map(f => ({key: f.key, value: Array.isArray(f.value) ? [...f.value] : f.value, raw: f.raw})),
		}, snapshots[idx]);
	});
});
