((slot, colors, korean, parts) => {
	const send = globalThis.__rapierLinux;
	delete globalThis.__rapierLinux;
	if (location.origin !== 'https://rapier.local' || location.pathname !== '/rapier.html' || window.top !== window || typeof send !== 'function') return;
	if (korean && Intl.DateTimeFormat().resolvedOptions().timeZone === 'Asia/Seoul') fetch('/korean.js').then(answer => answer.text())
		.then(text => document.documentElement.append(Object.assign(document.createElement('script'), {textContent: text})));
	const define = (name, value) => Object.defineProperty(window, name, {value, configurable: false});
	const post = (channel, payload) => send(JSON.stringify({channel, payload}));
	const ask = (operation, args = {}) => post('host', JSON.stringify({id: operation, operation, arguments: args}));

	let unkept = false, mayClose = false, kept = false, pressed = false;
	const channel = name => ({onmessage: null, postMessage(value) {
		let text = String(value ?? '');
		if (name === 'host') try {
			const said = JSON.parse(text), {operation, arguments: args} = said;
			if ((operation === 'document.dirty' && args?.dirty === false) || (operation === 'window.checkpointCompleted' && args?.kept === true)) unkept = false;
			if (operation === 'window.checkpointCompleted') { kept = args?.kept === true; pressed = false; }
			if (operation === 'document.dirty' && args?.dirty === true && kept && pressed) { args.written = true; text = JSON.stringify(said); }
		} catch {}
		post(name, text);
	}});
	const host = channel('host'), intake = channel('intake');
	define('__RAPIER_NATIVE_PLATFORM_ID', 'linux');
	define('__RAPIER_NATIVE_WINDOW', slot);
	define('__RAPIER_CARRIED_PARTS', parts);
	define('RapierHost', host);
	define('RapierIntake', intake);

	for (const name of ['input', 'keydown', 'paste', 'cut', 'drop']) addEventListener(name, event => {
		unkept = true;
		if (!kept || (name === 'keydown' && (event.ctrlKey || event.metaKey || event.altKey || String(event.key || '').length !== 1))) return;
		kept = false;
		ask('document.dirty', {dirty: true, written: true});
	}, true);
	addEventListener('click', () => { pressed = true; }, true);
	addEventListener('beforeunload', event => {
		if (mayClose || !unkept) return;
		ask('window.closing');
		event.preventDefault();
	});

	addEventListener('keydown', event => {
		if (event.defaultPrevented) return;
		const key = String(event.key).toLowerCase(), control = event.ctrlKey || event.metaKey;
		if (key === 'q' && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey) {
			event.preventDefault();
			ask('app.quit');
		} else if (key === 'f12' || (control && !event.altKey && (event.shiftKey ? ['i', 'j', 'c', 't', 'delete'] : ['u', 'j', 'p']).includes(key))) event.preventDefault();
	});

	let folder = '', shown = '', real = '', added = '';
	const label = () => {
		let title = document.title;
		if (added && title.endsWith(added)) title = title.slice(0, -added.length);
		added = folder && title.startsWith('Rapier — ') ? ' (' + folder + ')' : '';
		if (real && shown && title.startsWith('Rapier — ' + shown)) title = 'Rapier — ' + real + title.slice(('Rapier — ' + shown).length);
		if (document.title !== title + added) document.title = title + added;
	};
	let page = null;
	new MutationObserver(() => {
		const element = document.querySelector('head > title');
		if (element && page === null) {
			page = element.textContent;
			element.after(Object.assign(document.createElement('meta'), {name: 'google', content: 'notranslate'}));
			document.title = 'Rapier';
		}
		label();
	}).observe(document, {childList: true, subtree: true, characterData: true});
	addEventListener('DOMContentLoaded', () => {
		if (document.title === page) document.title = 'Rapier';
		let last = null;
		const view = () => {
			const open = ['notes-open', 'notes-mode', 'draw-open'].some(name => document.body.classList.contains('rapier-' + name)) ||
				/\brapier-(notes|draw|jxl|diff|math|signature)-start\b/.test(document.documentElement.className) ||
				!!document.querySelector('body > :is(.rapier-jxl-view, .rapier-diff-view, .rapier-signature-view)');
			if (open !== last) ask('window.view', {open: last = open});
		};
		const looks = new MutationObserver(view);
		looks.observe(document.body, {attributes: true, attributeFilter: ['class'], childList: true});
		looks.observe(document.documentElement, {attributes: true, attributeFilter: ['class']});
		view();
	}, {once: true});

	const channels = hex => [1, 3, 5].map(at => parseInt(hex.slice(at, at + 2), 16));
	const mix = (a, b, share) => '#' + channels(a).map((value, i) => Math.round(value * share + channels(b)[i] * (1 - share)).toString(16).padStart(2, '0')).join('');
	const luminance = hex => channels(hex).map(value => (value /= 255) <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4)
		.reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
	const contrast = (a, b) => (Math.max(luminance(a), luminance(b)) + .05) / (Math.min(luminance(a), luminance(b)) + .05);
	const readable = (ink, base, paper, share) => {
		while (share < 1 && contrast(mix(ink, base, share), paper) < 4.5) share = Math.min(1, share + .05);
		return mix(ink, base, share);
	};
	const css = ({mode, paper, ink, bright, accent, selection, font}) => {
		const rules = [], light = mode === 'light', scope = light ? 'body.light' : 'body:not(.light)';
		if (mode) {
			const step = (day, night) => mix(ink, paper, light ? day : night), text = (day, night) => readable(ink, paper, paper, light ? day : night);
			const cards = `--color-surface-2:${paper};--color-surface:${step(0, .03)};--color-text:${bright || ink}`;
			rules.push(`${scope}{--color-bg:${paper};--color-surface:${step(.03, .05)};--color-surface-2:${step(.055, .07)};--color-surface-hover:${step(.1, .1)};--color-border:${step(.14, .11)};--color-border-focus:${step(.23, .165)};--color-inset:${step(.05, .11)};--color-line:${ink};--color-scrim:color-mix(in srgb,${step(.03, .05)} ${light ? 60 : 80}%,transparent);--color-text:${ink};--color-icon:${ink};--color-text-secondary:${text(.73, .63)};--color-text-muted:${text(.62, .53)};--color-text-subtle:${text(.61, .52)};--format-toolbar-bg:rgba(${channels(paper)},${light ? .65 : .75});--color-pop-affirm:${ink};--color-pop-affirm-ink:${paper}}`,
				light ? `html.rapier-boot-light{background:${paper}}html.rapier-boot-light body{background:var(--color-bg);color:var(--color-text)}` : `html:not(.rapier-boot-light){background:${paper}}`,
				`${scope} .rapier-notes-surface{--notes-page:${step(.14, .1)};${cards}}${scope} .rapier-notes-lift{${cards}}`);
			if (light) rules.push(`body.light .md-render{--md-heading-color:${bright || ink};--md-heading-muted-color:${bright || ink}}`);
			if (accent) {
				const text = readable(light ? '#000000' : '#ffffff', accent, paper, light ? .5 : .2);
				rules.push(`:root[style*="--color-accent: #12A594;" i] ${scope}{--color-accent:${accent};--color-accent-foreground:${luminance(accent) > .179 ? '#000000' : '#ffffff'};--color-accent-text:${text};--color-focus:${light ? text : accent}}`);
			}
			if (selection) rules.push(`${scope} :not(.rapier-draw-label-input)::selection,${scope} .source-mode--code .source-textarea:not(.rapier-check-emphasis)::selection{background:${selection}}`);
		}
		if (font) rules.push(`#editor-blocks .md-render{--md-font-mono:var(--rapier-doc-mono-face,'${font}','Gothic Web Mono',monospace)}#source-mode{--font-mono:'${font}','Gothic Web Mono',monospace}`);
		return rules.join('\n');
	};
	const sheet = new CSSStyleSheet();
	document.adoptedStyleSheets.push(sheet);
	sheet.replaceSync(css(colors));

	define('__rapierLinuxHost', {
		deliver: (name, data) => (name === 'host' ? host : intake).onmessage?.({data}),
		theme: colors => sheet.replaceSync(css(colors)),
		label: (...names) => { [folder, shown, real] = names; label(); },
		allowClose: () => { mayClose = true; },
	});
})
