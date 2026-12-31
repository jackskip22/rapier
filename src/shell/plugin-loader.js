// SPDX-License-Identifier: AGPL-3.0-only
(function () {
	'use strict';
	var _portableReaders = Object.create(null), _portableFetchers = Object.create(null);
	function _policy() { return window.RapierPlatform?.environment.native === true ? 'this app’s policy' : 'this browser policy'; }

	function _host() {
		var r = window.RapierPlatform && window.RapierPlatform.resources;
		return r && typeof r.ensure === 'function' ? r : null;
	}
	function _hostReader() {
		var r = window.RapierPlatform && window.RapierPlatform.resources;
		return r && typeof r.status === 'function' && typeof r.read === 'function' ? r : null;
	}
	function _onHostChange(key, fn) {
		if (typeof window.addEventListener !== 'function') return;
		window.addEventListener('rapier:platform-resources', function (event) {
			var detail = (event && event.detail) || {};
			if (Array.isArray(detail.plugins) && detail.plugins.indexOf(String(key).split('-')[0]) < 0) return;
			fn(detail);
		});
	}

	function _friendly(m, err, host) {
		var s = String(err && err.message || err || 'unknown error'), d = m.dash;
		if (/^(?:Google Play(?: |'s )|Rapier plug-ins )/.test(s)) return s;
		if (/^The plug-in directory /.test(s)) return s;
		if (host) {
			if (/SHA-384 mismatch|unexpected size/.test(s)) return 'this app’s ' + m.noun + ' plug-in failed verification' + d + 'refusing to run it';
			if (/secure hash API unavailable/.test(s)) return 'this device cannot securely verify the plug-in';
			if (m.missing && s === m.missing) return 'this app’s ' + m.noun + ' plug-in could not run' + d + 'tap retry';
			return 'this app could not read its ' + m.noun + ' plug-in' + d + 'tap retry';
		}
		if (/AbortError|aborted|timeout/i.test(s))
			return 'connection timed out' + d + 'check your internet and tap retry';
		if (/Failed to fetch|NetworkError|ERR_INTERNET|Unable to resolve|UnknownHost|networkerror|Load failed/i.test(s))
			return navigator.onLine === false ? 'no internet' + d + 'connect to a network and tap retry' : 'the download did not finish' + d + 'tap retry';
		if (/HTTP 4\d\d/.test(s)) return 'the download request was rejected' + d + 'tap retry';
		if (/HTTP 5\d\d/.test(s)) return 'rapier.website is temporarily unavailable' + d + 'tap retry';
		if (/SHA-384 mismatch|unexpected size/.test(s)) return 'downloaded file failed verification' + d + 'refusing to install';
		if (/secure hash API unavailable/.test(s)) return (window.RapierPlatform?.environment.native === true ? 'this device' : 'this browser') + ' cannot securely verify the plug-in';
		if (/QuotaExceeded|quota/i.test(s)) return 'this device has no room to keep the ' + m.noun + d + 'free some space and tap retry';
		if (m.missing && s === m.missing) return 'the saved plug-in could not run' + d + 'removed; tap retry';
		return m.noun + ' plug-in could not be installed' + d + 'tap retry';
	}

	var _manifestCheck = null, _manifestCheckedAt = 0;
	function _rapierVersion() {
		var el = typeof document !== 'undefined' && typeof document.querySelector === 'function' && document.querySelector('meta[name="rapier-version"]');
		return (el && el.content) || '';
	}
	function _rapierNewer(needed, current) {
		if (!needed || !current) return false;
		var a = String(needed).split('-')[0].split('.').map(Number), b = String(current).split('-')[0].split('.').map(Number);
		for (var i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
		return false;
	}
	function _pluginManifestName(m) {
		if (m.plugin) return m.plugin;
		if (m.key === 'mermaid' || m.key === 'mermaid-zenuml') return 'diagrams';
		if (m.key === 'fontSubset') return 'font-subset';
		if (m.key === 'pdfjs') return 'pdf';
		return String(m.key || '').split('-')[0];
	}
	function _updateRapierError(needed) {
		var err = new Error('This plugin needs a newer version of Rapier.');
		err.code = 'rapier_update_required';
		if (needed) err.rapier = needed;
		return err;
	}
	function _openRapierUpdateTarget() {
		var env = window.RapierPlatform && window.RapierPlatform.environment && window.RapierPlatform.environment.id;
		if (env === 'windows') {
			var storeUrl = 'https://apps.microsoft.com/detail/9NMW4RS5L2PL';
			if (window.RapierPlatform.host && typeof window.RapierPlatform.host.externalOpen === 'function')
				return window.RapierPlatform.host.externalOpen(storeUrl);
			if (typeof window.open === 'function') window.open(storeUrl, '_blank', 'noopener,noreferrer');
			return;
		}
		if (env === 'android') {
			var playUrl = 'https://play.google.com/store/apps/details?id=app.rapier';
			if (window.RapierPlatform.host && typeof window.RapierPlatform.host.externalOpen === 'function')
				return window.RapierPlatform.host.externalOpen(playUrl);
			if (typeof window.open === 'function') window.open(playUrl, '_blank', 'noopener,noreferrer');
			return;
		}
		if (typeof location !== 'undefined' && location.origin === 'https://rapier.website' && typeof navigator !== 'undefined' && navigator.serviceWorker && typeof navigator.serviceWorker.getRegistration === 'function') {
			Promise.resolve(typeof globalThis.RapierCheckpoint === 'function' ? globalThis.RapierCheckpoint(0) : null).catch(function () {}).then(function () {
				return navigator.serviceWorker.getRegistration().then(function (reg) { return reg && reg.update && reg.update(); });
			}).catch(function () {}).then(function () {
				if (typeof location.reload === 'function') location.reload();
			});
			return;
		}
		var webUrl = 'https://rapier.website';
		if (window.RapierPlatform && window.RapierPlatform.host && typeof window.RapierPlatform.host.externalOpen === 'function')
			return window.RapierPlatform.host.externalOpen(webUrl);
		if (typeof window.open === 'function') window.open(webUrl, '_blank', 'noopener,noreferrer');
	}
	function _showRapierUpdatePopup() {
		if (typeof document === 'undefined' || typeof document.createElement !== 'function' || !document.body) return;
		var existing = typeof document.getElementById === 'function' && document.getElementById('rapier-update-overlay');
		if (existing) {
			if (existing.open) return;
			existing.remove();
		}
		if (typeof document.querySelectorAll === 'function') {
			var openOverlays = document.querySelectorAll('dialog[id$="-plugin-overlay"], .settings-overlay[id$="-plugin-overlay"]');
			for (var i = 0; i < openOverlays.length; i++) {
				var el = openOverlays[i];
				if (el && el.open) {
					if (typeof window.closeDialog === 'function') window.closeDialog(el);
					else el.close();
				}
			}
		}
		var overlay = document.createElement('dialog');
		overlay.id = 'rapier-update-overlay';
		overlay.className = 'settings-overlay restore-modal-overlay';
		overlay.setAttribute('aria-labelledby', 'rapier-update-title');
		var panel = document.createElement('div');
		panel.className = 'settings-panel rapier-pop';
		var body = document.createElement('div');
		body.className = 'settings-panel__body';
		var title = document.createElement('h3');
		title.id = 'rapier-update-title';
		title.className = 'rapier-pop__title';
		title.textContent = 'Update Rapier';
		var copy = document.createElement('p');
		copy.className = 'rapier-pop__copy';
		copy.textContent = 'This plugin needs a newer version of Rapier.';
		var actions = document.createElement('div');
		actions.className = 'rapier-pop__actions';
		var dismiss = document.createElement('button');
		dismiss.type = 'button';
		dismiss.id = 'rapier-update-dismiss';
		dismiss.className = 'settings-btn';
		dismiss.textContent = 'Not now';
		var updateBtn = document.createElement('button');
		updateBtn.type = 'button';
		updateBtn.id = 'rapier-update-now';
		updateBtn.className = 'settings-btn settings-btn--primary';
		updateBtn.textContent = 'Update Rapier';
		actions.appendChild(dismiss);
		actions.appendChild(updateBtn);
		body.appendChild(title);
		body.appendChild(copy);
		body.appendChild(actions);
		panel.appendChild(body);
		overlay.appendChild(panel);
		document.body.appendChild(overlay);
		function close() {
			if (typeof window.closeDialog === 'function') window.closeDialog(overlay);
			else {
				overlay.close();
				overlay.remove();
			}
		}
		dismiss.addEventListener('click', close);
		updateBtn.addEventListener('click', function () { close(); _openRapierUpdateTarget(); });
		overlay.addEventListener('click', function (ev) { if (ev.target === overlay) close(); });
		if (typeof window.openDialog === 'function') window.openDialog(overlay, {onClose: function () { overlay.remove(); }});
		else overlay.showModal();
	}
	function _fetchCurrentManifest(manifestUrl) {
		var now = Date.now();
		if (_manifestCheck && now - _manifestCheckedAt < 5000) return _manifestCheck;
		_manifestCheckedAt = now;
		_manifestCheck = RapierBundleIO.fetchBytes(manifestUrl, 15000, {cache: 'no-store'}).then(function (bytes) {
			var parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
			return parsed && Array.isArray(parsed.plugins) ? parsed : null;
		}).catch(function () { return null; });
		return _manifestCheck;
	}
	function _checkPluginRapier(m, data) {
		var current = _rapierVersion();
		if (m.rapier && _rapierNewer(m.rapier, current)) return Promise.reject(_updateRapierError(m.rapier));
		if (data || !current) return Promise.resolve();
		var hosted = true;
		try { hosted = !!RapierBundleIO.pluginUrl('rapier-plugins.json'); } catch (_) {}
		var firstUrl = m.files && m.files[0] && m.files[0].url;
		if (hosted || !firstUrl || firstUrl.indexOf('https://rapier.website/plugins/') !== 0) return Promise.resolve();
		return _fetchCurrentManifest('https://rapier.website/plugins/rapier-plugins.json').then(function (manifest) {
			if (!manifest) return;
			var name = _pluginManifestName(m);
			var entry = manifest.plugins.find(function (p) { return p && p.name === name; });
			if (!entry) return;
			var needed = entry.rapier || manifest.release;
			if (Array.isArray(entry.files)) {
				var ok = m.files.every(function (file) {
					return entry.files.some(function (f) {
						return m.admit ? (f.file === file.flat && f.bytes === file.bytes) : (f.sri === file.sri && f.bytes === file.bytes);
					});
				});
				if (!ok) throw _updateRapierError(needed || 'newer');
			} else if (_rapierNewer(needed, current)) throw _updateRapierError(needed);
		});
	}

	function _runScript(bytes, name) {
		var script = document.createElement('script');
		if (globalThis.RAPIER_APPS_HOST === true) {
			script.textContent = new TextDecoder('utf-8', {fatal: true}).decode(bytes) + '\n//# sourceURL=' + name;
			try { document.head.appendChild(script); } finally { script.remove(); }
			return Promise.resolve();
		}
		return new Promise(function (resolve, reject) {
			var url = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript;charset=utf-8'}));
			script.async = false; script.src = url;
			script.onload = function () { URL.revokeObjectURL(url); resolve(); };
			script.onerror = function () { URL.revokeObjectURL(url); reject(new Error((window.RapierPlatform?.environment.native === true ? 'this app' : 'this browser') + ' blocked the verified ' + name)); };
			document.head.appendChild(script);
		});
	}

	var MATH_VERSION = '3.1.1';
	var MATH_FILE = 'rapier-math-3.1.1-784121601c058687.js';
	_rapierVerifiedFiles({
		key: 'math', noun: 'math', dash: ' — ',
		version: MATH_VERSION,
		files: [{name: MATH_FILE, file: MATH_FILE, version: MATH_VERSION,
			bytes: 722622,
			sri: 'fOZFS2mrkbXkDoFGRNq5McaAqQmHqlpWjmpct5elvxfLhZR5Q0GmstcnRkyCN6Ev',
			url: 'https://rapier.website/plugins/math/rapier-math-3.1.1-784121601c058687.js'}],
		missing: 'Rapier math loaded but its SVG renderer is missing — cache purged',
		usable: function () { return !!(window.RapierMath && window.RapierMath.version === MATH_VERSION &&
			typeof window.RapierMath.renderToString === 'function' && typeof window.RapierMath.renderWithMathML === 'function'); },
		render: function (src, opts, ready) {
			if (!ready) throw new Error('math plug-in is unavailable');
			return window.RapierMath.renderToString(src, opts);
		},
		renderWithMathML: function (src, opts, ready) {
			if (!ready) throw new Error('Rapier math is not ready');
			return window.RapierMath.renderWithMathML(src, opts);
		},
	});

	var MERMAID_RESOURCES = /* RAPIER_MERMAID_RESOURCES */ null;
	var MERMAID_FONT_FAMILY = 'Rapier Sans, system-ui, sans-serif';
	var MERMAID_FONT_SIZE = 14;
	var MAX_SOURCE_LENGTH = 32768;
	var MAX_NODE_COUNT = 240;
	var MAX_EDGE_COUNT = 480;
	var _renderSeq = 0;

	function _stripDiagramNoise(src) {
		return String(src || '')
			.replace(/%%[^\n]*/g, '')
			.replace(/"[^"\n]*"/g, '""')
			.replace(/\[[^\]\n]*\]/g, '[]')
			.replace(/\([^)\n]*\)/g, '()')
			.replace(/\{[^}\n]*\}/g, '{}')
			.replace(/\|[^|\n]*\|/g, '||');
	}

	var KEYWORD = /^(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram|journey|gantt|pie|gitGraph|mindmap|timeline|quadrantChart|requirementDiagram|C4Context|subgraph|end|direction|classDef|class|click|style|linkStyle|accTitle|accDescr|title|section|%%)\b/i;

	function _countNodesAndEdges(src) {
		var body = _stripDiagramNoise(src);
		var lines = body.split('\n');
		var nodes = Object.create(null);
		var edges = 0;
		var i, j, k, p, line, statement, parts, side, sides, named, id;
		for (i = 0; i < lines.length; i++) {
			line = lines[i].replace(/^\s+|\s+$/g, '');
			if (!line) continue;
			var statements = line.split(';');
			for (j = 0; j < statements.length; j++) {
				statement = statements[j].replace(/^\s+|\s+$/g, '');
				if (!statement || KEYWORD.test(statement)) continue;
				parts = statement.split(/-->|-\.->|==>|---|~~~|->>|-->>|<-->|--x|--o/);
				sides = [];
				for (p = 0; p < parts.length; p++) {
					side = parts[p].split('&'); named = 0;
					for (k = 0; k < side.length; k++) {
						id = side[k].replace(/^\s+|\s+$/g, '').split(/\s+/)[0] || '';
						id = id.replace(/[^A-Za-z0-9_:-]/g, '');
						if (id) { nodes[id] = true; named++; }
					}
					sides.push(named || 1);
				}
				for (p = 1; p < sides.length; p++) edges += sides[p - 1] * sides[p];
			}
		}
		return { nodes: Object.keys(nodes).length, edges: edges };
	}

	function _boundHit(src) {
		src = String(src == null ? '' : src);
		if (src.length > MAX_SOURCE_LENGTH) return 'source length';
		var counts = _countNodesAndEdges(src);
		if (counts.nodes > MAX_NODE_COUNT) return 'node count';
		if (counts.edges > MAX_EDGE_COUNT) return 'edge count';
		return null;
	}

	function _diagramResourceText(src) {
		var text = String(src == null ? '' : src), previous;
		var decoder = document.createElement('textarea');
		do {
			previous = text;
			decoder.innerHTML = text;
			text = decoder.value.replace(/\/\*[\s\S]*?\*\//g, '')
				.replace(/\\(?:u([\da-fA-F]{4})|U([\da-fA-F]{8})|x([\da-fA-F]{2}))/g, function (_, short, long, byte) {
					var code = parseInt(short || long || byte, 16);
					return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
				})
				.replace(/\\(?:([\da-f]{1,6})(?:\r\n|[ \t\n\r\f])?|([^\n\r\f]))/gi, function (_, hex, char) {
					var code = hex ? parseInt(hex, 16) : 0;
					return hex ? code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd' : char;
				});
		} while (text !== previous);
		return text;
	}

	function _diagramResourceHit(src) {
		var source = String(src == null ? '' : src), text = _diagramResourceText(source);
		if (/(?:^|[^\w-])(?:url|src|image|(?:-webkit-)?image-set)\s*\(|@import\b/i.test(text)) {
			return 'Diagram CSS cannot load resources';
		}
		var metadata = source.match(/@\{(?:[^"}]|"(?:[^"\\]|\\.)*")*\}/g) || [];
		if (metadata.some(function (body) { return /\bimg\b/i.test(_diagramResourceText(body)); })) {
			return 'Diagram image resources are unavailable';
		}
		return null;
	}


	var _mermaidRealm = null, _mermaidStarting = null, _mermaidGeneration = 0, _mermaidRendering = 0;
	var _zenumlStarting = null, _mermaidFontFaces = [], _mermaidScriptCancels = new Set(), _mermaidRemote = null, _mermaidFontStyle = null;
	function _disposeMermaid() {
		_mermaidGeneration++;
		if (_mermaidRemote) _mermaidRemote.close();
		_mermaidRemote = null;
		if (_mermaidFontStyle) _mermaidFontStyle.remove();
		_mermaidFontStyle = null;
		_mermaidScriptCancels.forEach(function (cancel) { cancel(); });
		if (_mermaidRealm) _mermaidRealm.remove();
		_mermaidRealm = null; _mermaidStarting = null; _zenumlStarting = null;
		_mermaidFontFaces.forEach(function (face) { document.fonts.delete(face); });
		_mermaidFontFaces = [];
	}
	function _executeDiagramBundle(owner, bytes, name) {
		var runtime = owner.defaultView, script = owner.createElement('script'), thrown = null;
		function caught(event) { thrown = event.error || new Error(event.message); event.preventDefault(); }
		runtime.addEventListener('error', caught);
		if (globalThis.RAPIER_APPS_HOST === true) {
			try {
				script.textContent = new TextDecoder('utf-8', {fatal: true}).decode(bytes) + '\n//# sourceURL=' + name;
				owner.head.appendChild(script);
				if (thrown) throw thrown;
				return Promise.resolve();
			} catch (error) { return Promise.reject(error); }
			finally { runtime.removeEventListener('error', caught); script.remove(); }
		}
		return new Promise(function (resolve, reject) {
			var url = null, finished = false;
			function cancel() { finish(new Error('The diagram renderer was released')); }
			function finish(error) {
				if (finished) return;
				finished = true; _mermaidScriptCancels.delete(cancel);
				runtime.removeEventListener('error', caught); script.onload = null; script.onerror = null; script.remove();
				if (url) URL.revokeObjectURL(url);
				if (error) reject(error); else resolve();
			}
			_mermaidScriptCancels.add(cancel);
			try {
				url = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript;charset=utf-8'}));
				script.src = url; script.async = false;
				script.onload = function () { finish(thrown); };
				script.onerror = function () { finish(new Error('The verified diagram bundle was blocked by ' + _policy())); };
				owner.head.appendChild(script);
			} catch (error) { finish(error); }
		});
	}
	function _zenumlPaint(hex, alpha, context) {
		if (!context || context.family !== 'zenuml' || context.inline) return null;
		var token = {'#ffffff': '--md-color-bg', '#666666': '--md-mermaid-border',
			'#222222': '--md-color-text', '#000000': '--md-color-text', '#333333': '--md-color-text',
			'#dedede': '--md-mermaid-tint-1', '#e5e7eb': '--md-mermaid-grid',
			'#6b7280': '--md-mermaid-muted', '#aaaa33': '--md-mermaid-series-6', '#fff5ad': '--md-mermaid-tint-6'}[String(hex).toLowerCase()];
		if (!token) return null;
		var value = 'var(' + token + ')';
		return alpha === 1 ? value : 'color-mix(in srgb, ' + value + ' ' + (alpha * 100) + '%, transparent)';
	}

	function _peleSvg(runtime, source, options, math) {
		const model = runtime.pele.parse(source, options);
		if (model.type === 'pie') {
			const literal = text => text?.replace(/</g, '&lt;').replace(/>/g, '&gt;');
			model.sections = new Map([...model.sections].map(([label, value]) => [literal(label), value]));
		}
		const answers = math ? new Map(math) : null;
		const resolve = (tex, size) => {
			const svg = answers?.get(tex);
			if (typeof svg !== 'string') return null;
			const box = (/viewBox="([^"]+)"/.exec(svg)?.[1] || '').split(/\s+/).map(Number), scale = Number(/font-size:([\d.]+)em/.exec(svg)?.[1] || 1);
			if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0 || !(scale > 0)) return null;
			return {svg, width: box[2] / 1000 * scale * size, height: box[3] / 1000 * scale * size};
		};
		const svg = runtime.pele.render(model, answers ? {...options, math: resolve} : options).svg;
		const animated = model.type === 'flowchart' ? (model.edges || []).filter(edge => edge.animation && edge.id).map(edge => [edge.id, edge.animation]) : [];
		return {svg: ['sequence', 'class', 'state'].includes(model.type) ? runtime.pele.annotateMermaidSVG(svg, source, runtime, model) : svg, animated};
	}

	function _diagramNeedsMath(source) {
		const text = String(source ?? '').replace(/^\uFEFF/, '').trimStart()
			.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '')
			.replace(/^\s*%%[^\n]*(?:\n|$)/gm, '').trimStart();
		return /\$\$[\s\S]+?\$\$/.test(text);
	}

	function _diagramMath(source) {
		const provider = _rapierProviders.math;
		if (!_diagramNeedsMath(source) || provider?.status !== 'ready') return null;
		const answers = new Map();
		for (const match of source.matchAll(/\$\$([\s\S]+?)\$\$/g)) if (!answers.has(match[1])) {
			let svg; try { svg = provider.renderToString(match[1], {displayMode: true}); } catch (_) {}
			answers.set(match[1], svg);
		}
		return [...answers];
	}

	function _diagramFrameMain(render) {
		async function execute(bytes) {
			const script = document.createElement('script');
			const url = URL.createObjectURL(new Blob([bytes], {type: 'text/javascript;charset=utf-8'}));
			try {
				await new Promise((resolve, reject) => {
					script.onload = resolve; script.onerror = () => reject(new Error('The verified diagram bundle was blocked'));
					script.src = url; document.head.appendChild(script);
				});
			} finally { script.remove(); URL.revokeObjectURL(url); }
		}
		addEventListener('message', function connect(event) {
			if (event.source !== parent || event.data !== 'rapier-diagram-connect' || !event.ports[0]) return;
			removeEventListener('message', connect);
			const port = event.ports[0];
			port.onmessage = async ({data}) => {
				try {
					let value;
					if (data.type === 'init') {
						await execute(data.bytes);
						if (typeof globalThis.pele?.render !== 'function' || typeof globalThis.pele?.annotateMermaidSVG !== 'function') throw new Error('The verified diagram renderer is incomplete');
						await Promise.all(data.fonts.map(async font => {
							const face = new FontFace(font.family, font.bytes, {weight: String(font.weight)});
							await face.load(); document.fonts.add(face);
						}));
					} else if (data.type === 'zenuml') {
						await execute(data.bytes);
						if (typeof globalThis.RapierZenUML?.render !== 'function') throw new Error('The verified diagram renderer is incomplete');
						value = globalThis.RapierZenUML.fontCss || '';
					} else if (data.type === 'render') {
						value = data.zen ? await globalThis.RapierZenUML.render(data.source) : render(globalThis, data.source, data.options, data.math);
					} else throw new Error('Unknown diagram request');
					port.postMessage({id: data.id, value});
				} catch (error) { port.postMessage({id: data.id, error: String(error.message || error)}); }
			};
			port.start();
		});
	}

	function _prepareOpaqueMermaid(frame, files) {
		const channel = new MessageChannel(), pending = new Map();
		let sequence = 0, closed = false;
		const remote = {
			opaque: true, fontCss: '',
			call(type, payload) {
				if (closed) return Promise.reject(new Error('The diagram renderer was released'));
				return new Promise((resolve, reject) => {
					const id = ++sequence;
					const timer = setTimeout(() => { pending.delete(id); reject(new Error('The diagram renderer did not answer')); }, 30000);
					pending.set(id, {resolve, reject, timer}); channel.port1.postMessage({id, type, ...payload});
				});
			},
			close() {
				closed = true; channel.port1.close(); channel.port2.close();
				pending.forEach(row => { clearTimeout(row.timer); row.reject(new Error('The diagram renderer was released')); });
				pending.clear();
			}
		};
		_mermaidRemote = remote;
		channel.port1.onmessage = ({data}) => {
			const row = pending.get(data.id); if (!row) return;
			pending.delete(data.id); clearTimeout(row.timer);
			if (data.error) row.reject(new Error(data.error)); else row.resolve(data.value);
		};
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new Error('The diagram frame did not load')), 10000);
			frame.addEventListener('load', () => { clearTimeout(timer); resolve(); }, {once: true});
			frame.srcdoc = '<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; script-src &#39;unsafe-inline&#39; &#39;wasm-unsafe-eval&#39; blob:; style-src &#39;unsafe-inline&#39;; font-src data:; base-uri &#39;none&#39;; form-action &#39;none&#39;"><script>(' + _diagramFrameMain.toString() + ')(' + _peleSvg.toString() + ');<\/script>';
		}).then(async () => {
			if (closed) throw new Error('The diagram renderer was released');
			frame.contentWindow.postMessage('rapier-diagram-connect', '*', [channel.port2]);
			const fonts = (globalThis.RapierDocxFonts?.DOCX_FONTS || []).map(font => ({family: font.family, weight: font.weight, bytes: font.read()}));
			await remote.call('init', {bytes: files.core, fonts}); return remote;
		});
	}

	function zenumlSource(source) {
		let text = String(source ?? '').replace(/^\uFEFF/, '').trimStart();
		text = text.replace(/^---[ \t]*\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '');
		text = text.replace(/^(?:\s|%%\{[\s\S]*?\}%%|%%[^\n]*(?:\n|$))*/, '');
		return /^zenuml\b/.test(text) ? text : null;
	}

	function _prepareMermaid(files) {
		if (_mermaidStarting) return _mermaidStarting;
		if (!globalThis.RapierDiagramTheme && typeof RapierParts !== 'undefined' && RapierParts.has('diagramtheme')) RapierParts.warm('diagramtheme');
		var generation = _mermaidGeneration;
		_mermaidStarting = Promise.resolve().then(function () {
			var frame = document.createElement('iframe');
			frame.setAttribute('aria-hidden', 'true'); frame.inert = true; frame.tabIndex = -1;
			frame.setAttribute('sandbox', 'allow-scripts');
			frame.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;opacity:0;visibility:hidden;pointer-events:none;border:0;contain:layout style paint';
			var loaded = new Promise(function (done) { frame.addEventListener('load', done, {once: true}); setTimeout(done, 1000); });
			document.body.appendChild(frame); _mermaidRealm = frame;
			return loaded;
		}).then(function () {
			if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
			var frame = _mermaidRealm, owner = frame.contentDocument, runtime = frame.contentWindow;
			if (!owner) return _prepareOpaqueMermaid(frame, files);
			var policy = owner.createElement('meta'); policy.httpEquiv = 'Content-Security-Policy';
			policy.content = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; font-src data:; base-uri 'none'; form-action 'none'";
			owner.head.appendChild(policy);
			return _executeDiagramBundle(owner, files.core, 'pele-1.9.0-native-2.js').then(function () {
				if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
				if (typeof runtime.pele?.render !== 'function' || typeof runtime.pele?.annotateMermaidSVG !== 'function') throw new Error('The verified diagram renderer is incomplete');
				return runtime;
			});
		}).catch(function (error) { if (generation === _mermaidGeneration) _disposeMermaid(); throw error; });
		return _mermaidStarting;
	}

	function _prepareZenUML(runtime) {
		if (_zenumlStarting) return _zenumlStarting;
		var generation = _mermaidGeneration, provider = _rapierProviders['mermaid-zenuml'];
		_zenumlStarting = Promise.resolve().then(async function () {
			if (provider.status !== 'ready') {
				const end = typeof _rapierPluginProgress === 'function' ? _rapierPluginProgress('mermaid-zenuml', 'diagram') : function () {};
				try { await provider.install(); } finally { end(); }
			}
			var files = await provider.bytes();
			if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
			if (runtime.opaque === true) {
				runtime.fontCss = await runtime.call('zenuml', {bytes: files.zenuml});
				_mermaidFontStyle = document.createElement('style'); _mermaidFontStyle.textContent = runtime.fontCss;
				document.head.appendChild(_mermaidFontStyle);
				return {render: source => runtime.call('render', {source, zen: true})};
			}
			await _executeDiagramBundle(runtime.document, files.zenuml, 'rapier-zenuml-svg-4.5.0-3.js');
			if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
			if (typeof runtime.RapierZenUML?.render !== 'function') throw new Error('The verified diagram renderer is incomplete');
			return runtime.RapierZenUML;
		}).catch(function (error) { if (generation === _mermaidGeneration) _zenumlStarting = null; throw error; });
		return _zenumlStarting;
	}

	if (MERMAID_RESOURCES) {
		const core = MERMAID_RESOURCES.files.find(file => file.name === 'core');
		const zenuml = MERMAID_RESOURCES.files.find(file => file.name === 'zenuml');
		_rapierVerifiedFiles({key: 'mermaid-zenuml', noun: 'diagram', dash: ' -- ', version: zenuml.version,
			files: [zenuml]});
		_rapierVerifiedFiles({
			key: 'mermaid', noun: 'diagram', dash: ' -- ',
			requiresMath: _diagramNeedsMath,
			version: core.version, files: [{...core, id: 'rapier-mermaid-core'}],
			prepare: _prepareMermaid, discard: _disposeMermaid,
			release: function () { if (_mermaidRendering || !_mermaidRealm) return false; _disposeMermaid(); return true; },
			presentationPaint: _zenumlPaint,
			exportFontCss: function () { return _mermaidRemote ? _mermaidRemote.fontCss || '' : _mermaidRealm?.contentWindow.RapierZenUML?.fontCss || ''; },
			render: function (src, opts, ready) {
				var hit = _boundHit(src); if (hit) return Promise.reject(new Error(hit));
				var resourceHit = _diagramResourceHit(src); if (resourceHit) return Promise.reject(new Error(resourceHit));
				if (!ready || !_mermaidStarting) return Promise.reject(new Error('diagram plug-in is unavailable'));
				var id = 'rapier-anchor-diagram-' + (++_renderSeq), generation = _mermaidGeneration;
				_mermaidRendering++;
				return _mermaidStarting.then(async function (runtime) {
					await document.fonts.load(MERMAID_FONT_SIZE + 'px ' + MERMAID_FONT_FAMILY);
					await document.fonts.ready;
					if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
					if (runtime.opaque !== true) document.fonts.forEach(function (face) { if (face.status === 'loaded' && !runtime.document.fonts.has(face)) runtime.document.fonts.add(face); });
					var source = String(src == null ? '' : src), zen = zenumlSource(source), out;
					if (zen !== null) {
						out = await (await _prepareZenUML(runtime)).render(zen);
						if (runtime.opaque !== true) runtime.document.fonts.forEach(function (face) {
							if (face.status === 'loaded' && !document.fonts.has(face)) { document.fonts.add(face); _mermaidFontFaces.push(face); }
						});
					} else {
						const options = {idPrefix: id, fontFamily: MERMAID_FONT_FAMILY, fontSize: MERMAID_FONT_SIZE,
							padding: 16, limit: MAX_SOURCE_LENGTH, maxEdges: MAX_EDGE_COUNT, images: false};
						const drawn = runtime.opaque === true ? await runtime.call('render', {source, options, math: _diagramMath(source)}) : _peleSvg(runtime, source, options, _diagramMath(source));
						if (!globalThis.RapierDiagramTheme) await RapierParts.need('diagramtheme');
						out = {svg: RapierDiagramTheme.presentPele(drawn.svg, runtime.opaque === true ? window : runtime, new Map(drawn.animated), id)};
					}
					if (generation !== _mermaidGeneration) throw new Error('The diagram renderer was released');
					return out.svg;
				}).finally(function () { _mermaidRendering--; });
			},
		});
	}

	function _rapierVerifiedFiles(m, data = false) {
		if (!data) {
			/* RAPIER_BUILTIN_FILES_REUSE */
		}
		if (!data && !Object.hasOwn(_rapierProviders, m.key)) throw new Error('This page has no place for the plug-in ' + m.key);
		var KEY = m.storeKey || m.version;
		var total = m.files.reduce(function (sum, file) { return sum + file.bytes; }, 0);
		var Cache = m.store || RapierBundleIO.store(m.key);
		var formatErr = function (err, host) { return m.rawError ? String(err && err.message || err || 'unknown error') : _friendly(m, err, host); };
		var prepare = m.prepare || m.usable && function (files) {
			var name = m.files[0].name;
			return Promise.resolve(m.usable() || _runScript(files[name], name)).then(function () { if (!m.usable()) throw new Error(m.missing); });
		};
		var pending = null, checking = null, removing = null, released = false, reviving = null;
		var isPersistent = false, transientFiles = null;
		if (m.release) window.addEventListener('rapier:memory-trimmed', function () {
			if (Plugin.status === 'ready' && !pending && !checking && !reviving && m.release()) released = true;
		});
		function render(src, opts) {
			var ready = Plugin.status === 'ready';
			if (released && ready) {
				released = false;
				reviving = bytes().then(prepare).catch(function (err) { released = true; throw err; });
				reviving.then(function () { reviving = null; }, function () { reviving = null; });
			}
			return (reviving || Promise.resolve()).then(function () { return m.render(src, opts, ready); });
		}
		function id(file) { return file.id || 'rapier-' + m.key + (m.files.length > 1 ? '-' + file.name : ''); }
		var viaHost = null;
		function keeper() {
			var host = m.hostStatusId ? _hostReader() : _host();
			if (!host) return Promise.resolve(null);
			return Promise.resolve().then(function () { return host.status(m.hostStatusId || id(m.files[0])); }).then(function (s) {
				if (s && s.status === 'unavailable') return null;
				if (!s || !/^(?:absent|downloading|installing|ready|error|unknown)$/.test(s.status))
					throw new Error('The app could not check its plug-in');
				if (m.hostStatusId && typeof host.ensure !== 'function' && s.status !== 'ready') return null;
				return host;
			}).then(function (h) { viaHost = h; return h; });
		}
		var Plugin = Object.seal({
			status: 'checking',
			version: m.version,
			error: null,
			progress: 0,
			downloadBytes: total,
			files: m.files,
			get persistent() { return isPersistent; },
			get bundled() { return !!viaHost; },
			get deletable() { return !viaHost || typeof viaHost.remove === 'function'; },
			get installed() { return this.status === 'ready'; },
			install:   function (opts) { return install(opts); },
			request: function () {
				if (typeof RapierBundledPlugins === 'undefined' || !RapierBundledPlugins.has(id(m.files[0])) || Plugin.status === 'error') return false;
				if (Plugin.status !== 'ready') install(false).catch(function () {});
				return true;
			},
			reinstall: function (opts) { return install(typeof opts === 'object' && opts ? Object.assign({}, opts, {force: true}) : true); },
			check:     check,
			bytes:     bytes,
			forget:    forget,
			isNeeded: function () { return Plugin.status !== 'ready'; },
			requiresMath: m.requiresMath,
			renderToString: !m.render ? undefined : m.release ? render : function (src, opts) { return m.render(src, opts, Plugin.status === 'ready'); },
			renderWithMathML: m.renderWithMathML ? function (src, opts) { return m.renderWithMathML(src, opts, Plugin.status === 'ready'); } : undefined,
			presentationPaint: m.presentationPaint,
			exportFontCss: m.exportFontCss,
		});
		if (!data) _rapierProviders[m.key] = Plugin;
		if (!data) _portableFetchers[m.key] = function () {
			return Promise.all(m.files.map(function (file) {
				var urls = fileUrls(file);
				function attempt(index) {
					return RapierBundleIO.fetchBytes(urls[index], m.fileTimeoutMs || m.timeoutMs || 180000, {length: file.bytes, cache: 'no-store'}).then(function (value) { return verified(file, value); })
						.catch(function (error) { if (index + 1 < urls.length) return attempt(index + 1); throw error; });
				}
				return attempt(0).then(function (value) { return {id: id(file), name: file.name, version: m.version, bytes: file.bytes, sri: file.sri, value: value}; });
			}));
		};
		if (!data) _portableReaders[m.key] = function () {
			return bytes().then(function (values) {
				return m.files.map(function (file) {
					return {id: id(file), name: file.name, version: m.version, bytes: file.bytes, sri: file.sri, value: values[file.name]};
				});
			});
		};
		function set(s, err) {
			Plugin.status = s; Plugin.error = err || null;
			const detail = {status: s, installed: s === 'ready', error: Plugin.error, progress: Plugin.progress};
			try { if (data) m.onStatus?.(detail); else window.dispatchEvent(new CustomEvent('rapier:' + m.key + 'plugin', {detail})); } catch (_) {}
		}
		function complete(record) {
			if (!record || record.version !== m.version || !record.files) return false;
			return m.admit ? true : m.files.every(function (file) {
				return !!RapierBundleIO.bytes(record.files[file.name]);
			});
		}
		function fileUrls(file) {
			var localUrl = file.file && RapierBundleIO.sameOriginUrl(file.file);
			if (localUrl && (location.origin === 'https://rapier.website' || location.origin === 'https://rapier.local')) localUrl = null;
			var hosted = data && !m.further ? null : RapierBundleIO.pluginUrl(file.flat || String(file.file || '').split('/').pop());
			if (hosted) return [hosted];
			var own = file.url && file.url.replace(/^https:\/\/cdn\.jsdelivr\.net\/gh\/jackskip22\/rapier-plugins@([0-9a-f]{40})\//, 'https://rapier.website/plugins/fonts/$1/');
			var urls = own === file.url ? [file.url] : [own, file.url];
			return localUrl ? [localUrl].concat(urls) : urls;
		}
		function verified(file, value) {
			if (m.admit) {
				var b = RapierBundleIO.bytes(value);
				if (!b || b.byteLength !== file.bytes) return Promise.reject(new Error(m.noun + ' resource ' + file.name + ' has an unexpected size.'));
				return Promise.resolve(b);
			}
			return RapierBundleIO.verifySha384(value, file.sri, { byteLength: file.bytes, sizeMessage: 'unexpected size of ' + file.name, source: file.name });
		}
		function prepared() {
			set('installing');
			return bytes().then(function (files) { return prepare && prepare(files); }).then(function () { set('ready'); return Plugin; });
		}
		function check() {
			if (pending || removing) return (removing || pending).then(function () { return Plugin.status; }, function () { return Plugin.status; });
			if (transientFiles) { set('ready'); return Promise.resolve(Plugin.status); }
			if (checking) return checking;
			checking = keeper().then(function (host) {
				if (host) {
					var ids = m.hostStatusId ? [m.hostStatusId] : m.files.map(id);
					return Promise.all(ids.map(function (rid) { return Promise.resolve(host.status(rid)); }))
						.then(function (states) {
							const uncertain = states.find(function (s) { return !s || !/^(?:ready|absent|downloading|installing)$/.test(s.status); });
							if (states.some(function (s) { return !s; }) || uncertain)
								throw new Error(uncertain?.error || 'The app could not check its plug-in');
							if (states.some(function (s) { return s.status === 'downloading' || s.status === 'installing'; })) return 'downloading';
							var ok = states.every(function (s) { return s.status === 'ready'; });
							if (ok) isPersistent = true;
							return ok;
						});
				}
				return Cache.get(KEY).then(function (record) {
					if (complete(record)) { isPersistent = true; return true; }
					return false;
				}, function () { return false; });
			}).then(function (available) {
				if (available === 'downloading') { set('downloading'); return; }
				if (available) return prepared();
				isPersistent = false;
				if (m.discard) m.discard();
				set('absent');
			}).then(function () { return Plugin.status; }, function (err) {
				isPersistent = false;
				if (Plugin.status !== 'absent') set('error', formatErr(err, viaHost));
				return Plugin.status;
			});
			checking.then(function () { checking = null; });
			return checking;
		}
		function hostInstall(host) {
			Plugin.progress = 0; set('downloading');
			return m.files.reduce(function (chain, file) {
				return chain.then(function () { return typeof host.ensure === 'function' ? host.ensure(id(file)) : host.read(id(file)); })
					.then(function (value) { return RapierBundleIO.resourceBytes(value, file.name); })
					.then(function (value) { return verified(file, value); });
			}, Promise.resolve()).then(prepared);
		}
		function install(opts) {
			var options = typeof opts === 'object' && opts ? opts : {force: !!opts};
			var force = !!options.force, signal = options.signal || null, onProgress = options.onProgress || null;
			if (removing) return removing.then(function () { return install(options); });
			if (pending) return pending;
			if (signal && signal.aborted) return Promise.reject(new DOMException(m.noun + ' download canceled.', 'AbortError'));
			var via = null;
			pending = (checking || Promise.resolve()).then(function () {
				if (signal && signal.aborted) throw new DOMException(m.noun + ' download canceled.', 'AbortError');
				if (force && m.discard) m.discard();
				return keeper();
			}).then(function (host) { via = host; return host ? hostInstall(host) : fetchInstall(force, signal, onProgress); }).catch(function (err) {
				if (err && err.code === 'plugin_not_carried') { set('absent'); throw err; }
				if (err && err.code === 'rapier_update_required') { Plugin.progress = 0; set('absent'); _showRapierUpdatePopup(); throw err; }
				try { console.error('[rapier] ' + m.noun + ' plug-in install failed:', err); } catch (_) {}
				set('error', formatErr(err, via));
				throw err;
			});
			pending.then(function () { pending = null; }, function () { pending = null; });
			return pending;
		}
		function fetchInstall(force, signal, onProgress) {
			if (typeof RapierParts !== 'undefined' && RapierParts.sealed()) return Promise.reject(Object.assign(new Error('not in this file'), {code: 'plugin_not_carried'}));
			var held = Object.create(null), got = Object.create(null), next = 0, failure = null, span = total;
			var laneCount = m.lanes || 3, perFileTimeout = m.fileTimeoutMs || m.timeoutMs || 180000;
			var controller = new AbortController();
			var onAbort = function () { controller.abort(); };
			if (signal) {
				signal.addEventListener('abort', onAbort, {once: true});
				if (signal.aborted) controller.abort();
			}
			function tick(file, n, completed) {
				got[file.name] = n;
				var sum = 0; for (var name in got) sum += got[name];
				if (completed && typeof onProgress === 'function') onProgress(sum / span);
				var percent = Math.floor(sum / span * 100);
				if (percent !== Plugin.progress) { Plugin.progress = percent; set('downloading'); }
			}
			function lane() {
				if (next >= m.files.length || failure || controller.signal.aborted) return Promise.resolve();
				var file = m.files[next++];
				var urls;
				try { urls = fileUrls(file); } catch (error) { failure = failure || error; controller.abort(); return Promise.resolve(); }
				function attempt(index, tries) {
					return RapierBundleIO.fetchBytes(urls[index], perFileTimeout, { length: file.bytes, cache: 'no-store', signal: controller.signal, onBytes: !m.usable && !onProgress && function (n) { tick(file, n, false); } })
						.then(function (value) { return verified(file, value); }).catch(function (error) {
							if (!controller.signal.aborted && tries < 2 && /Failed to fetch|NetworkError|networkerror|Load failed|HTTP 5\d\d|HTTP 429/i.test(String(error && error.message || error)))
								return new Promise(function (resolve) { setTimeout(resolve, 1500 * (tries + 1)); }).then(function () { return attempt(index, tries + 1); });
							if (!controller.signal.aborted && index + 1 < urls.length) return attempt(index + 1, 0);
							throw error;
						});
				}
				return attempt(0, 0)
					.then(function (value) { held[file.name] = value; if (!m.usable) tick(file, file.bytes, true); }, function (err) { failure = failure || err; controller.abort(); })
					.then(lane);
			}
			return (force ? Promise.resolve(null) : transientFiles ? Promise.resolve({version: m.version, files: transientFiles}) : Cache.get(KEY).catch(function () { return null; })).then(function (record) {
				return complete(record) ? prepared().then(null, function () { return fetchInstall(true, signal, onProgress); }) : download();
			}).finally(function () {
				if (signal) signal.removeEventListener('abort', onAbort);
			});
			function download() {
				var runners = [_checkPluginRapier(m, data).then(function () {
					return m.admit ? null : Cache.remove(KEY).catch(function () {});
				}, function (error) { controller.abort(); throw error; })];
				Plugin.progress = 0; set('downloading');
				for (var i = 0; i < laneCount; i++) runners.push(lane());
				return Promise.all(runners).then(function () {
					if (failure) throw failure;
					if (signal && signal.aborted) throw new DOMException(m.noun + ' download canceled.', 'AbortError');
					return m.admit ? m.admit(held) : null;
				}).then(function () {
					set('installing');
					var record = { version: m.version, savedAt: Date.now(), files: {} };
					m.files.forEach(function (file) { record.files[file.name] = held[file.name]; });
					return Promise.resolve(Cache.put(KEY, record)).then(function (ok) {
						isPersistent = ok !== false; transientFiles = isPersistent ? null : held;
					}, function (err) {
						if (!m.admit) throw err;
						isPersistent = false; transientFiles = held;
					}).then(function () {
						if (!isPersistent || typeof Cache.keys !== 'function') return null;
						return Cache.keys().then(function (keys) { return Promise.all(keys.filter(function (key) { return key !== KEY; }).map(function (key) { return Cache.remove(key); })); });
					});
				}).then(prepared);
			}
		}
		function bytes() {
			if (transientFiles) return Promise.resolve(transientFiles);
			return keeper().then(function (host) { return host ? hostBytes(host) : heldBytes(); });
		}
		function hostBytes(host) {
			var out = {};
			return m.files.reduce(function (chain, file) {
				return chain.then(function () { return host.read(id(file)); }).then(function (value) {
					if (!value) throw new Error('The ' + m.noun + ' is not installed');
					return RapierBundleIO.resourceBytes(value, file.name);
				}).then(function (value) { return m.admit ? RapierBundleIO.bytes(value) : verified(file, value); }).then(function (value) { out[file.name] = value; });
			}, Promise.resolve()).then(function () {
				return m.admit ? Promise.resolve(m.admit(out)).then(function () { isPersistent = true; return out; }) : (isPersistent = true, out);
			}).then(null, function (err) {
				isPersistent = false;
				Plugin.progress = 0; set('error', formatErr(m.admit ? err : err, host)); throw err;
			});
		}
		function heldBytes() {
			return Cache.get(KEY).then(function (record) {
				if (!complete(record)) throw new Error('The ' + m.noun + ' is not installed');
				var out = {};
				return m.files.reduce(function (chain, file) {
					return chain.then(function () { return m.admit ? RapierBundleIO.bytes(record.files[file.name]) : verified(file, record.files[file.name]); })
						.then(function (value) { out[file.name] = value; });
				}, Promise.resolve()).then(function () {
					return m.admit ? Promise.resolve(m.admit(out)).then(function () { isPersistent = true; return out; }) : (isPersistent = true, out);
				}).then(null, function (err) {
					isPersistent = false;
					if (m.admit) { Plugin.progress = 0; set('absent', formatErr(err)); throw err; }
					return Cache.remove(KEY).catch(function () {}).then(function () { Plugin.progress = 0; set('absent', formatErr(err)); throw err; });
				});
			});
		}
		function forgetAll() {
			if (typeof Cache.keys !== 'function') return Cache.remove(KEY);
			return Cache.keys().then(function (keys) { return Promise.all(keys.concat(keys.indexOf(KEY) < 0 ? [KEY] : []).map(function (key) { return Cache.remove(key); })); });
		}
		function forget() {
			if (removing) return removing;
			removing = (pending || checking || Promise.resolve()).catch(function () {}).then(keeper).then(function (host) {
				if (host && typeof host.remove !== 'function') return false;
				var wasPersistent = isPersistent;
				return (host ? host.remove(m.hostStatusId || id(m.files[0])) : forgetAll()).catch(function (err) {
					if (wasPersistent) throw err;
				}).then(function () {
					if (m.discard) m.discard();
					isPersistent = false; transientFiles = null; Plugin.progress = 0; set('absent'); return true;
				});
			});
			removing.then(function () { removing = null; }, function () { removing = null; });
			return removing;
		}
		if (!data) _onHostChange(m.key, function (detail) {
			if (!_host()) return;
			if (detail.status === 'downloading') {
				if (Plugin.status === 'ready' || Plugin.status === 'installing') return;
				Plugin.progress = Math.max(0, Math.min(100, Math.floor(Number(detail.progress) || 0))); set('downloading');
			} else if (pending || removing) return;
			else if (detail.status === 'error') { if (Plugin.status === 'downloading') { Plugin.progress = 0; set('error', detail.error || formatErr(detail.error, true)); } }
			else { Plugin.progress = 0; check(); }
		});
		if (!data && m.autoCheck !== false) check();
		return Plugin;
	}
	function data(m) {
		let held = null;
		const memory = {get: async () => held, put: async (key, value) => { held = value; }, remove: async () => { held = null; }};
		const {key, noun, dash, version, files, timeoutMs, onStatus, store} = m;
		return _rapierVerifiedFiles({key, noun, dash, version, files, timeoutMs, onStatus, store: store || memory, further: !!store}, true);
	}
	async function portable(requiredKeys, {fetch = []} = {}) {
		var required = new Set(requiredKeys || []), fetching = new Set(fetch), groups = new Map();
		for (const entry of globalThis.RapierDrawLetters?.LETTER_SETS || []) {
			if (_portableReaders['letters-' + entry.id] || !Object.hasOwn(_rapierProviders, 'letters-' + entry.id)) continue;
			_rapierVerifiedFiles({key: 'letters-' + entry.id, noun: entry.name + ' letter set', dash: ' — ',
				version: entry.id + ' ' + entry.sha384,
				files: [{name: entry.id, bytes: entry.bytes, sri: entry.sha384}]});
		}
		const keys = new Set([...Object.keys(_portableReaders).filter(key => /^(?:math|mermaid(?:-zenuml)?|letters-[a-z0-9-]+)$/.test(key)), ...required]);
		for (const key of [...keys].sort()) {
			let files;
			try { files = await _portableReaders[key]?.(); }
			catch (error) { if (!fetching.has(key) && required.has(key)) throw unavailable(key, error); }
			if (!files?.length && fetching.has(key)) try { files = await _portableFetchers[key]?.(); } catch (error) { if (required.has(key)) throw unavailable(key, error); }
			if (!files?.length) { if (required.has(key)) throw unavailable(key); continue; }
			const id = key.startsWith('letters-') ? 'letters' : key;
			if (!groups.has(id)) groups.set(id, {id, kind: id === 'math' ? 'script' : 'files', files: []});
			groups.get(id).files.push(...files);
		}
		return [...groups.values()];
		function unavailable(key, cause) {
			return Object.assign(new Error('Offline editor not written; install the ' + key + ' plug-in before exporting this document.', {cause}),
				{code: 'offline_plugin_unavailable', plugin: key});
		}
	}
	window.RapierPluginLoader = Object.freeze({files: m => _rapierVerifiedFiles(m), data, portable, zenumlSource});
})();
