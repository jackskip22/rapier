#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {descriptorOf, frameCsp} from './host.js';

export async function serve(appPath, port = 8730) {
	const app = await readFile(appPath);
	const descriptor = descriptorOf(app.toString('utf8'));
	const here = file => readFile(fileURLToPath(new URL(file, import.meta.url)));
	const appUrl = 'http://127.0.0.1:' + (port + 1) + '/';
	const ours = (request, response, host) => request.headers.host === host || void response.writeHead(403).end();
	const dashboard = createServer(async (request, response) => {
		if (!ours(request, response, 'localhost:' + port)) return;
		const path = new URL(request.url, 'http://localhost').pathname;
		const [body, type] = path === '/' ? [await here('dashboard.html'), 'text/html'] : path === '/host.js' ? [await here('host.js'), 'text/javascript']
			: path === '/app.json' ? [JSON.stringify({url: appUrl, descriptor}), 'application/json'] : [];
		if (!body) { response.writeHead(404).end(); return; }
		response.writeHead(200, {'content-type': type + '; charset=utf-8', 'cache-control': 'no-store'});
		response.end(body);
	});
	const instance = createServer((request, response) => {
		if (!ours(request, response, '127.0.0.1:' + (port + 1))) return;
		if (new URL(request.url, 'http://127.0.0.1').pathname !== '/') { response.writeHead(404).end(); return; }
		response.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
			'content-security-policy': frameCsp(descriptor)});
		response.end(app);
	});
	await Promise.all([new Promise(done => dashboard.listen(port, 'localhost', done)), new Promise(done => instance.listen(port + 1, '127.0.0.1', done))]);
	return {descriptor, dashboard: 'http://localhost:' + port + '/', appUrl,
		close: () => Promise.all([dashboard, instance].map(server => new Promise(done => { server.closeAllConnections(); server.close(done); })))};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	const [appPath, port] = process.argv.slice(2);
	if (!appPath) { console.error('usage: node serve.mjs <app.html> [port]'); process.exit(2); }
	const running = await serve(appPath, Number(port) || 8730);
	console.log(running.descriptor.name + ' ' + running.descriptor.version + ': ' + running.dashboard);
}
