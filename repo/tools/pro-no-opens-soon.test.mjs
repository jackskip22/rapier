import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, readdirSync} from 'node:fs';
import {handleProPage} from '../pro-server.js';

test('no served /pro page says opens soon, whether a product has a Payment Link or not', async () => {
	for (const env of [{}, {PRO_PAYMENT_LINKS: JSON.stringify({})}]) {
		const response = await handleProPage(new Request('https://rapier.website/pro'), env);
		assert.equal(response.status, 200);
		const text = await response.text();
		assert.equal(/opens soon|opening soon|coming soon/i.test(text), false, 'a served page says it');
		assert.equal(text.includes('class="buy"'), false, 'and with no link there is no buy button');
	}
});

test('no server source the site is built from carries the words', () => {
	const files = ['pro-server.js', 'door-worker.js'];
	for (const file of files) assert.equal(/opens soon/i.test(readFileSync(new URL('../' + file, import.meta.url), 'utf8')), false, file);
});
