// SPDX-License-Identifier: AGPL-3.0-only
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {LAYOUT, partsCss} from './gallery-page.mjs';
import {pageLinks} from './seo-page.mjs';

const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export async function notFoundPage(root) {
	const [app, source] = await Promise.all(['editor/styles/rapier-app.css', 'editor/styles/rapier-source.css'].map(file => readFile(join(root, file), 'utf8')));
	const font = async (family, file) => '@font-face{font-family:\'' + family + '\';src:url(data:font/woff2;base64,' + (await readFile(join(root, 'shell/fonts', file))).toString('base64') + ') format(\'woff2\');font-weight:400 700;font-display:swap}';
	const css = await font('Geist', 'Geist.wght400-700.woff2') + '\n' + await font('Geist Mono', 'GeistMono.wght400-700.woff2') + '\n' +
		partsCss(app) + '\n' + partsCss(source) + '\n' + LAYOUT;
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Page not found | Rapier</title>
<meta name="description" content="This address is not a Rapier page.">
<meta name="robots" content="noindex">
<meta name="theme-color" content="#000000">
<link rel="icon" href="/icon-192.png">
<style>
${css}
</style>
</head>
<body>
<script>(() => { let theme = 'system'; try { theme = JSON.parse(localStorage.getItem('rapier:preference:theme')) || theme; } catch (_) {}
const light = theme === 'light' || theme !== 'dark' && matchMedia('(prefers-color-scheme: light)').matches;
document.body.classList.toggle('light', light); document.documentElement.style.colorScheme = light ? 'light' : 'dark';
document.querySelector('meta[name="theme-color"]').content = light ? '#ffffff' : '#000000'; })();</script>
<div class="gallery-page">
<header class="gallery-page__bar"><a class="gallery-page__home" href="/">rapier</a><a class="settings-action-btn gallery-page__open" href="/">Open Rapier</a></header>
<main>
<h1>Page not found</h1>
<p class="gallery-page__lead">There is no page at this address. Rapier is a free Markdown editor that works offline.</p>
</main>
<footer>
<nav class="gallery-page__links" aria-label="Rapier pages"><p>${pageLinks('/404', escape)}</p></nav>
</footer>
</div>
</body>
</html>
`;
}

export async function writeNotFoundPage(root, out) {
	const html = await notFoundPage(root);
	await mkdir(out, {recursive: true});
	await writeFile(join(out, '404.html'), html);
	return html;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
	const out = process.argv[2];
	if (!out) throw new Error('node tools/not-found-page.mjs <site-directory>');
	const html = await writeNotFoundPage(join(new URL('..', import.meta.url).pathname), out);
	console.log('404.html', Buffer.byteLength(html), 'bytes');
}
