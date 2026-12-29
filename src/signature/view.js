// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	const SVG_NS = 'http://www.w3.org/2000/svg';
	const PAD_W = 320, PAD_H = 150;
	const PDF_ZOOM_MIN = 1, PDF_ZOOM_MAX = 4;
	const PICK_ACCEPT = '.pdf,.docx,.dotx,.md,.markdown,.txt,.html,.htm,.xhtml,.textpack,.ora,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/markdown,text/plain,text/html';
	const QUEUE_STORAGE_KEY = 'rapier-signature-offline-queue-v1';
	const APPLE_AUTH_STORAGE_KEY = 'rapier:signature:icloud';
	const APPLE_SIGNIN_MARK_KEY = 'rapier:icloud-signature';
	const APPLE_SIGNIN_RETURN_KEY = 'rapier:icloud-signature:return';
	let ownAppleSession = null;
	let view = null;
	let optionsIsReopen = false;
	let plainRelay = null;
	const pendingQueue = new Map();
	const settledUploads = new Map();
	const uploadsInFlight = new Map();
	const UPLOAD_RETRY_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000];
	let uploadRetryTimer = 0;
	let uploadRetryCount = 0;
	const encoder = new TextEncoder();

	const make = (tag, cls, text) => {
		const node = document.createElement(tag);
		if (cls) node.className = cls;
		if (text !== undefined) node.textContent = text;
		return node;
	};
	const makeSvg = (tag, attrs = {}) => {
		const node = document.createElementNS(SVG_NS, tag);
		for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
		return node;
	};
	const makeCrossIcon = () => {
		const svg = makeSvg('svg', {viewBox: '0 0 16 16', 'aria-hidden': 'true'});
		svg.append(makeSvg('path', {d: 'M4 4L12 12M12 4L4 12', stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'square'}));
		return svg;
	};
	const makeMoveIcon = () => {
		const svg = makeSvg('svg', {viewBox: '0 0 16 16', 'aria-hidden': 'true'});
		svg.append(makeSvg('path', {d: 'M8 2V14M2 8H14M6 4L8 2L10 4M6 12L8 14L10 12M4 6L2 8L4 10M12 6L14 8L12 10', fill: 'none', stroke: 'currentColor', 'stroke-width': '1.5', 'stroke-linecap': 'square'}));
		return svg;
	};
	const APPLE_LOGO_PATH = 'M12.152 6.896c-.948 0-2.415-1.078-3.96-1.04-2.04.027-3.91 1.183-4.961 3.014-2.117 3.675-.546 9.103 1.519 12.09 1.013 1.454 2.208 3.09 3.792 3.039 1.52-.065 2.09-.987 3.935-.987 1.831 0 2.35.987 3.96.948 1.637-.026 2.676-1.48 3.676-2.948 1.156-1.688 1.636-3.325 1.662-3.415-.039-.013-3.182-1.221-3.22-4.857-.026-3.04 2.48-4.494 2.597-4.559-1.429-2.09-3.623-2.324-4.39-2.376-2-.156-3.675 1.09-4.61 1.09zM15.53 3.83c.843-1.012 1.4-2.427 1.245-3.83-1.207.052-2.662.805-3.532 1.818-.78.896-1.454 2.338-1.273 3.714 1.338.104 2.715-.688 3.559-1.701';
	const makeAppleButton = (action, label = 'SIGN IN WITH APPLE') => {
		const btn = make('button', 'settings-action-btn rapier-signature-choice rapier-signature-apple');
		btn.type = 'button';
		btn.dataset.action = action;
		const svg = makeSvg('svg', {class: 'rapier-apple__logo', viewBox: '0 0 24 24', 'aria-hidden': 'true'});
		svg.append(makeSvg('path', {d: APPLE_LOGO_PATH}));
		btn.append(svg, document.createTextNode(label));
		return btn;
	};
	const makeMicrosoftButton = (action, label = 'SIGN IN WITH MICROSOFT') => {
		const btn = make('button', 'settings-action-btn rapier-signature-choice rapier-signature-microsoft');
		btn.type = 'button';
		btn.dataset.action = action;
		const logo = makeSvg('svg', {class: 'rapier-microsoft__logo', viewBox: '0 0 24 24', 'aria-hidden': 'true'});
		for (const [x, y, fill] of [[2, 2, '#f25022'], [13, 2, '#7fba00'], [2, 13, '#00a4ef'], [13, 13, '#ffb900']]) logo.append(makeSvg('rect', {x, y, width: 9, height: 9, fill}));
		btn.append(logo, document.createTextNode(label));
		return btn;
	};
	const makeDropboxButton = (action, label = 'SIGN IN WITH DROPBOX') => {
		const btn = make('button', 'settings-action-btn rapier-signature-choice rapier-signature-dropbox rapier-dropbox');
		btn.type = 'button';
		btn.dataset.action = action;
		btn.append(label);
		const logo = document.querySelector('#notes-sync-dropbox-btn svg')?.cloneNode(true); if (logo) btn.prepend(logo);
		return btn;
	};
	const makeSoonButton = id => {
		const from = document.querySelector('#notes-sync-' + id + '-btn'), logo = id === 'cloudflare' ? null : from?.firstElementChild?.cloneNode(true);
		const btn = make('button', 'settings-action-btn rapier-signature-choice rapier-signature-faded rapier-' + id, {chatgpt: 'SIGN IN WITH CHATGPT', cloudflare: 'SIGN IN WITH CLOUDFLARE', dropbox: 'SIGN IN WITH DROPBOX', google: 'SIGN IN WITH GOOGLE'}[id]);
		btn.type = 'button';
		if (logo) btn.prepend(logo);
		btn.setAttribute('aria-disabled', 'true');
		btn.addEventListener('click', () => globalThis._rapierSaySignInSoon?.(id));
		return btn;
	};
	const todayIso = () => new Date().toISOString().slice(0, 10);
	const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
	const runtime = () => globalThis.RapierSignatureRuntime;
	const told = words => globalThis.RapierWords?.say(words) ?? words;
	const appleCloudKitFetch = () => (globalThis._rapierPlatform || globalThis.RapierPlatform)?.host?.icloudFetch || null;
	const LINK_ORIGIN = 'https://rapier.website';
	const linkReach = provider => appleCloudKitFetch() ? {doorOrigin: LINK_ORIGIN, ...(provider === 'icloud' ? {fetch: (url, init) => String(url).startsWith(LINK_ORIGIN + '/') ? fetch(url, init) : appleInTurn(url, init)} : {})} : {};
	let appleTurn = Promise.resolve();
	function appleInTurn(url, init) {
		const turn = appleTurn.then(async () => {
			const asked = new URL(url), target = asked.searchParams.has('ckWebAuthToken') ? await windowsAppleTarget()() : null;
			if (target) asked.searchParams.set('ckWebAuthToken', target.webAuthToken);
			const answer = await appleCloudKitFetch()(asked.href, init), next = answer.headers.get('x-apple-cloudkit-web-auth-token');
			if (target && next) target.rotateWebAuthToken(next.trim());
			return answer;
		});
		appleTurn = turn.catch(() => {});
		return turn;
	}
	const windowsAppleSignIn = () => (globalThis._rapierPlatform || globalThis.RapierPlatform)?.host?.icloudSignIn || null;
	const windowsAppleTarget = () => (globalThis._rapierPlatform || globalThis.RapierPlatform)?.host?.icloudTarget || null;
	const cloudflareSending = () => globalThis._rapierCloudflareOn?.() === true || globalThis._rapierSyncVerifying?.() === true || location.hash === '#sync-verify';
	const MICROSOFT_SENDING = true;
	const cloneStrokes = strokes => (strokes || []).map(s => s.map(p => p.slice()));
	const isBrowserOffline = () => globalThis.__rapierForceOffline === true;
	const isPageMode = m => m === 'pdf' || m === 'ora';
	const isDocMode = m => m === 'markdown' || m === 'document';
	const isStageMode = m => isPageMode(m) || isDocMode(m);

	function strokeBounds(strokes, margin = 3) {
		let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
		for (const stroke of strokes || []) {
			for (const pt of stroke) {
				if (pt[0] < minX) minX = pt[0];
				if (pt[1] < minY) minY = pt[1];
				if (pt[0] > maxX) maxX = pt[0];
				if (pt[1] > maxY) maxY = pt[1];
			}
		}
		if (!Number.isFinite(minX)) return null;
		return {
			minX: minX - margin,
			minY: minY - margin,
			width: Math.max(1, (maxX - minX) + margin * 2),
			height: Math.max(1, (maxY - minY) + margin * 2),
		};
	}

	function syncPdfBoxViewSize(box) {
		const rt = runtime();
		const baseH = rt?.DEFAULT_SIGNATURE_HEIGHT || 110;
		const ratio = Math.max(0.5, (box.wPt || 180) / Math.max(1, box.hPt || 46));
		box.viewH = baseH;
		box.viewW = clamp(Math.round(baseH * ratio), 80, 1200);
	}

	function fitStrokesToBox(padStrokes, box, mode) {
		const bounds = strokeBounds(padStrokes, 3);
		if (!bounds) return [];
		const pageLike = isPageMode(mode);
		if (pageLike) syncPdfBoxViewSize(box);
		const viewW = box.viewW || 320;
		const viewH = box.viewH || 110;
		const padX = pageLike ? Math.max(6, Math.round(viewW * 0.03)) : 16;
		const padTop = pageLike ? 6 : 8;
		const padBottom = pageLike ? 10 : 24;
		const destW = Math.max(24, viewW - padX * 2);
		const destH = Math.max(20, viewH - padTop - padBottom);
		const effW = Math.max(bounds.width, 64);
		const effH = Math.max(bounds.height, 33);
		const scale = Math.min(destW / effW, destH / effH);
		const alignX = pageLike ? 0.12 : 0.05;
		const alignY = pageLike ? 0.85 : 0.92;
		const offsetX = padX + Math.max(0, destW - bounds.width * scale) * alignX;
		const offsetY = padTop + Math.max(0, destH - bounds.height * scale) * alignY;
		return padStrokes.map(stroke => stroke.map(pt => {
			const row = [
				Math.round((offsetX + (pt[0] - bounds.minX) * scale) * 100) / 100,
				Math.round((offsetY + (pt[1] - bounds.minY) * scale) * 100) / 100,
			];
			if (pt.length > 2) row.push(pt[2]);
			if (pt.length > 3) row.push(pt[3]);
			return row;
		}));
	}

	function mapBoxStrokesToPad(strokes) {
		const bounds = strokeBounds(strokes, 3);
		if (!bounds) return [];
		const destW = PAD_W - 40;
		const destH = 96;
		const scale = Math.min(destW / Math.max(bounds.width, 56), destH / Math.max(bounds.height, 28));
		const offsetX = 20 + (destW - bounds.width * scale) * 0.5;
		const offsetY = 16 + (destH - bounds.height * scale) * 0.85;
		return strokes.map(stroke => stroke.map(pt => {
			const row = [
				Math.round((offsetX + (pt[0] - bounds.minX) * scale) * 100) / 100,
				Math.round((offsetY + (pt[1] - bounds.minY) * scale) * 100) / 100,
			];
			if (pt.length > 2) row.push(pt[2]);
			if (pt.length > 3) row.push(pt[3]);
			return row;
		}));
	}

	function formatSignedTimestamp(iso) {
		if (!iso) return '';
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return String(iso);
		return d.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
	}

	function currentSignaturePageUrl() {
		const u = new URL(location.href);
		if (u.hostname === 'rapier.local' || u.hostname === 'appassets.androidplatform.net' || (u.protocol !== 'https:' && u.protocol !== 'http:')) {
			return 'https://rapier.website/signature';
		}
		u.search = '';
		u.hash = '';
		if (!/^\/signature\/?$/.test(u.pathname) && !/\.html$/i.test(u.pathname)) {
			u.pathname = '/signature';
		}
		return u.href;
	}

	async function workerFetch(url, init = {}) {
		const target = new URL(String(url), location.origin);
		if (target.origin !== location.origin && location.protocol === 'https:') {
			if (!globalThis.RapierNotesSyncSession && typeof _rapierPartReady === 'function') {
				await _rapierPartReady('notes', 'Sync');
			}
			if (typeof globalThis.RapierNotesSyncSession?.createPlainRelay === 'function') {
				plainRelay ||= globalThis.RapierNotesSyncSession.createPlainRelay({
					document,
					window,
					origin: location.origin,
				});
				return plainRelay(target.href, init);
			}
		}
		return fetch(target.href, init);
	}

	async function triggerPdfDownload(outName, signedBytes, kind = '') {
		const mime = runtime()?.mimeForSignatureFormat?.(outName, kind) || 'application/pdf';
		const blob = new Blob([signedBytes], {type: mime});
		const exportFile = globalThis.RapierPlatform?.files?.exportArtifact;
		if (typeof exportFile === 'function') {
			const raw = await exportFile(blob, outName);
			if (raw === false || raw?.status === 'cancelled' || raw?.status === 'denied') return false;
			if (raw?.status === 'failed' || (raw && raw !== true && raw.confirmed !== true && raw.status !== 'dispatched')) {
				throw new Error(raw?.error || 'Could not save PDF.');
			}
			try {
				window.dispatchEvent(new CustomEvent('rapier:signature-pdf-saved', {detail: {name: outName, bytes: signedBytes}}));
			} catch (_) {}
			return true;
		}
		const url = URL.createObjectURL(blob);
		const a = make('a');
		a.href = url;
		a.download = outName;
		a.rel = 'noopener';
		document.body.append(a);
		a.click();
		a.remove();
		setTimeout(() => URL.revokeObjectURL(url), 15000);
		try {
			window.dispatchEvent(new CustomEvent('rapier:signature-pdf-saved', {detail: {name: outName, bytes: signedBytes}}));
		} catch (_) {}
		return true;
	}

	async function saveOrSharePdf(outName, signedBytes, kind = '') {
		const mime = runtime()?.mimeForSignatureFormat?.(outName, kind) || 'application/pdf';
		const blob = new Blob([signedBytes], {type: mime});
		const platform = globalThis._rapierPlatform || globalThis.RapierPlatform;
		let shared = false;
		if (platform?.host?.canShare && typeof platform.host.share === 'function') {
			try {
				shared = await platform.host.share(blob, outName, mime) === true;
			} catch (err) {
				if (err?.name === 'AbortError') shared = true;
			}
		} else if (platform?.environment?.allowsWebShareFallback === true &&
			navigator.share && navigator.canShare && typeof File !== 'undefined') {
			try {
				const file = new File([blob], outName, {type: mime});
				if (navigator.canShare({files: [file]}) && navigator.userActivation?.isActive !== false) {
					await navigator.share({files: [file], title: outName});
					shared = true;
				}
			} catch (err) {
				if (err?.name === 'AbortError') shared = true;
			}
		}
		if (!shared) {
			return await triggerPdfDownload(outName, signedBytes, kind);
		}
		try {
			window.dispatchEvent(new CustomEvent('rapier:signature-pdf-saved', {detail: {name: outName, bytes: signedBytes}}));
		} catch (_) {}
		return true;
	}

	async function copyText(text, btn) {
		const val = String(text || '');
		if (!val) return;
		let ok = false;
		try {
			if (navigator.clipboard?.writeText) {
				await navigator.clipboard.writeText(val);
				ok = true;
			}
		} catch (_) {}
		if (!ok) {
			const ta = make('textarea');
			ta.value = val;
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.append(ta);
			ta.select();
			try { document.execCommand('copy'); ok = true; } catch (_) {}
			ta.remove();
		}
		if (btn) {
			const prev = btn.textContent;
			btn.textContent = 'COPIED';
			setTimeout(() => { btn.textContent = prev; }, 1400);
		}
	}

	function readSavedQueue() {
		try {
			const items = JSON.parse(localStorage.getItem(QUEUE_STORAGE_KEY) || '[]');
			return Array.isArray(items) ? items.filter(item => item && typeof item.id === 'string' && typeof item.url === 'string' && typeof item.bodyB64 === 'string') : [];
		} catch (_) { return []; }
	}

	function loadSavedQueue() {
		for (const item of readSavedQueue()) pendingQueue.set(item.id, item);
	}

	function persistQueue(settledId = '') {
		try {
			const saved = new Map(readSavedQueue().map(item => [item.id, item]));
			for (const item of pendingQueue.values()) saved.set(item.id, item);
			saved.delete(settledId);
			if (!saved.size) localStorage.removeItem(QUEUE_STORAGE_KEY);
			else localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify([...saved.values()]));
		} catch (_) {}
	}

	async function putQueuedItem(item) {
		if (isBrowserOffline() || navigator.onLine === false) return 'offline';
		const rt = runtime();
		const body = rt.fromBase64Url(item.bodyB64);
		let res;
		try {
			res = await workerFetch(item.url, {
				method: 'PUT',
				headers: {'Content-Type': item.contentType},
				body: item.isText ? new TextDecoder().decode(body) : body,
			});
		} catch (_) {
			return navigator.onLine === false ? 'offline' : 'retry';
		}
		if (res.status === 200 || res.status === 201) return 'sent';
		const code = await res.json().then(data => String(data?.error || ''), () => '');
		if (res.status === 409 && (!code || code === 'already_signed')) return 'already';
		if (res.status === 429) return code === 'rate_limited' ? 'retry' : 'limit';
		if ((res.status === 404 || res.status === 410) && (code === 'expired' || code === 'not_found')) return 'expired';
		if ((res.status === 400 || res.status === 413) && code) return 'refused';
		return 'retry';
	}

	function sendQueuedItem(item) {
		const running = uploadsInFlight.get(item.id);
		if (running) return running;
		const sending = (async () => {
			const outcome = await putQueuedItem(item);
			if (outcome === 'sent' || outcome === 'already' || outcome === 'expired' || outcome === 'refused') {
				settledUploads.set(item.id, {item, outcome});
				pendingQueue.delete(item.id);
				persistQueue(item.id);
			}
			return outcome;
		})().finally(() => uploadsInFlight.delete(item.id));
		uploadsInFlight.set(item.id, sending);
		return sending;
	}

	function scheduleUploadRetry() {
		clearTimeout(uploadRetryTimer);
		uploadRetryTimer = 0;
		if (!pendingQueue.size) { uploadRetryCount = 0; return; }
		const wait = UPLOAD_RETRY_MS[Math.min(uploadRetryCount, UPLOAD_RETRY_MS.length - 1)];
		uploadRetryCount += 1;
		uploadRetryTimer = setTimeout(() => { void flushPendingQueue(); }, wait);
	}

	async function flushPendingQueue() {
		if (isBrowserOffline() || !pendingQueue.size) return false;
		let deliveredCurrent = false;
		for (const item of [...pendingQueue.values()]) {
			const outcome = await sendQueuedItem(item);
			if (view?.clientDoneId !== item.id || view.mode !== 'status' || view.flow !== 'client-done') continue;
			renderUploadOutcome(item, outcome);
			if (outcome === 'sent') deliveredCurrent = true;
		}
		scheduleUploadRetry();
		if (deliveredCurrent) {
			try {
				window.dispatchEvent(new CustomEvent('rapier:signature-offline-flushed', {detail: {id: view.clientDoneId}}));
			} catch (_) {}
		}
		return deliveredCurrent;
	}

	function renderUploadOutcome(item, outcome) {
		const self = ensureShell();
		const rt = runtime();
		const sent = outcome === 'sent';
		self.statusState.textContent = sent ? 'Signed' : outcome === 'already' ? 'Already signed' : outcome === 'expired' || outcome === 'refused' ? 'Not sent' : 'Not sent yet';
		self.statusTime.textContent = sent && item.signedAt ? formatSignedTimestamp(item.signedAt) : '';
		self.statusTime.dataset.signedAt = item.signedAt || '';
		self.statusTime.hidden = !sent || !item.signedAt;
		if (outcome === 'already') { self.lastSavedPdf = self.signedCopyLater = null; self.statusDownloadBtn.hidden = true; }
		setStatusNote(sent ? 'Your signature was sent. You can close this page.' : '');
		self.statusAlert.textContent = sent || outcome === 'already' ? '' : {
			offline: rt.SIGNATURE_OFFLINE_WORDS,
			limit: rt.SIGNATURE_DAILY_LIMIT_WORDS,
			expired: rt.SIGNATURE_EXPIRED_WORDS,
			refused: 'Could not send signature.',
		}[outcome] || rt.SIGNATURE_RETRY_WORDS;
		self.statusAlert.hidden = sent || outcome === 'already';
	}

	function showUploadOutcome(item, outcome) {
		const self = ensureShell();
		self.clientDoneId = item.id;
		showSurface('status', 'client-done');
		self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;
		self.statusDownloadBtn.hidden = !self.lastSavedPdf && !self.signedCopyLater;
		self.statusRefreshBtn.hidden = true;
		self.statusDeleteBtn.hidden = true;
		renderUploadOutcome(item, outcome);
	}

	const SIGNING_CHECK_NAMES = Object.freeze({android: 'Android', windows: 'Windows', ios: 'iPhone and iPad'});

	function buildLinksOutputBox() {
		const wrap = make('div', 'rapier-signature-links');
		wrap.hidden = true;

		const clientCard = make('div', 'rapier-signature-link-card');
		const clientTitle = make('div', 'rapier-signature-link-title', 'SEND THIS TO THE SIGNER');
		const clientUrl = make('div', 'rapier-signature-link-url');
		clientUrl.hidden = true;
		clientUrl.dataset.role = 'signing-link-url';
		const clientActions = make('div', 'rapier-signature-link-actions');
		const clientCopy = make('button', 'rapier-signature-primary', 'COPY SIGNING LINK');
		clientCopy.type = 'button';
		clientCopy.dataset.action = 'copy-signing-link';
		clientActions.append(clientCopy);
		const clientLock = make('p', 'rapier-signature-note', 'Anyone with this link can open the document until it expires.');
		clientLock.dataset.role = 'link-lock-note';
		clientCard.append(clientTitle, clientUrl, clientActions, clientLock);

		const statusCard = make('div', 'rapier-signature-link-card');
		const statusTitle = make('div', 'rapier-signature-link-title', 'KEEP THIS TO SEE WHEN IT IS SIGNED');
		const statusUrl = make('div', 'rapier-signature-link-url');
		statusUrl.hidden = true;
		statusUrl.dataset.role = 'status-link-url';
		const statusActions = make('div', 'rapier-signature-link-actions');
		const statusCopy = make('button', 'rapier-signature-nav-btn', 'COPY STATUS LINK');
		statusCopy.type = 'button';
		statusCopy.dataset.action = 'copy-status-link';
		const statusOpen = make('button', 'rapier-signature-nav-btn', 'OPEN STATUS');
		statusOpen.type = 'button';
		statusOpen.dataset.action = 'open-status-link';
		statusActions.append(statusCopy, statusOpen);
		const statusCheck = make('p', 'rapier-signature-note');
		statusCheck.dataset.role = 'signing-check-line';
		statusCheck.hidden = true;
		statusCard.append(statusTitle, statusUrl, statusActions, statusCheck);

		wrap.append(clientCard, statusCard);

		let currentClient = '', currentStatus = '';
		clientCopy.addEventListener('click', () => void copyText(currentClient, clientCopy));
		statusCopy.addEventListener('click', () => void copyText(currentStatus, statusCopy));
		statusOpen.addEventListener('click', () => {
			if (!currentStatus) return;
			try {
				const u = new URL(currentStatus);
				if (u.hash) {
					location.hash = u.hash;
					void openFromLocationHash();
				}
			} catch (_) {}
		});

		return {
			wrap,
			setLinks(clientLink, statusLink) {
				currentClient = clientLink;
				currentStatus = statusLink;
				clientUrl.textContent = clientLink;
				statusUrl.textContent = statusLink;
				wrap.hidden = !clientLink;
				const apps = (globalThis.RapierProducts?.SIGNING_CHECK_APPS || []).map(app => SIGNING_CHECK_NAMES[app]).filter(Boolean);
				statusCheck.hidden = !apps.length;
				statusCheck.textContent = apps.length ? 'Install Rapier for ' + apps.join(' or ') + ' and sign in the same way to be told when it is signed.' : '';
			},
			clear() {
				currentClient = '';
				currentStatus = '';
				clientUrl.textContent = '';
				statusUrl.textContent = '';
				wrap.hidden = true;
			},
			getLinks: () => ({clientLink: currentClient, statusLink: currentStatus}),
		};
	}

	function announce(msg) {
		if (typeof srAnnounce === 'function') srAnnounce(msg);
		else document.getElementById?.('sr-live')?.replaceChildren?.(document.createTextNode(msg));
	}

	async function writeOwnPage({markdown, filename, editor}) {
		if (typeof RapierParts !== 'undefined' && RapierParts.has('share') && !RapierParts.ready('share') && !await _rapierPartReady('share', 'Export')) throw new Error('The offline editor package is unavailable on this host.');
		const captured = {canonical: RapierTextCodec.normalizeDocument(markdown), metadata: {filename, docKind: 'markdown', codeLang: '', bom: false}, baseName: filename.replace(/\.[^.]*$/, '') || 'document', ledger: null, carried: 'none', comparisonBase: null};
		return (await (editor ? _rapierBuildEditablePage(captured) : _rapierRenderModule('render')._rapierBuildSharedPage(captured))).blob.text();
	}

	function buildShell() {
		const rt = runtime();
		rt.setPictureReader(pictureForPdf);
		rt.setPageWriter(writeOwnPage);
		const root = make('div', 'rapier-signature-view rapier-mode-scrim-host');
		root.hidden = true;
		root.dataset.mode = 'empty';
		root.setAttribute('role', 'dialog');
		root.setAttribute('aria-modal', 'true');
		root.setAttribute('aria-label', told('Signature'));

		const head = make('div', 'rapier-signature-head');
		const headInner = make('div', 'rapier-signature-head__inner');
		const showSigningInfo = () => {
			const body = document.createElement('div');
			for (const section of rt.SIGNATURE_LEGAL.sections) {
				const list = document.createElement('ul');
				list.append(...section.lines.map(text => { const item = document.createElement('li'); item.textContent = text; return item; }));
				body.append(make('h3', '', section.heading), list);
			}
			for (const text of rt.SIGNATURE_LEGAL.closing) body.append(make('p', '', text));
			const show = () => _rapierSheetsPart.showInfo('signing', body);
			if (typeof _rapierSheetsPart !== 'undefined' && _rapierSheetsPart) show();
			else void _rapierPartReady('sheets').then(ready => { if (ready) show(); });
		};
		const makeInfoBtn = () => {
			const btn = make('button', 'settings-info-btn rapier-signature-info');
			btn.type = 'button';
			btn.setAttribute('aria-label', 'about signing');
			btn.setAttribute('aria-haspopup', 'dialog');
			const icon = makeSvg('svg', {class: 'icon', viewBox: '0 0 24 24', 'aria-hidden': 'true'});
			icon.append(makeSvg('circle', {cx: '12', cy: '12', r: '10'}), makeSvg('line', {x1: '12', y1: '16', x2: '12', y2: '12'}), makeSvg('line', {x1: '12', y1: '8', x2: '12.01', y2: '8'}));
			btn.append(icon);
			btn.addEventListener('click', showSigningInfo);
			return btn;
		};
		const headAside = make('div', 'rapier-top-aside');
		const signedMarkBtn = make('button', 'rapier-signature-nav-btn rapier-signature-signed-mark', '');
		signedMarkBtn.type = 'button';
		signedMarkBtn.dataset.action = 'signature-signed-mark';
		signedMarkBtn.dataset.active = 'false';
		signedMarkBtn.hidden = true;
		headAside.append(signedMarkBtn, makeInfoBtn());
		let themeEl = null;
		const mainTheme = document.getElementById('switch-theme');
		if (mainTheme) {
			themeEl = mainTheme.cloneNode(true);
			themeEl.removeAttribute('id');
			themeEl.removeAttribute('style');
			themeEl.classList.add('rapier-signature-theme', 'rapier-top-theme');
			headAside.append(themeEl);
			if (typeof renderSwitch === 'function' && typeof RapierPreferences !== 'undefined') renderSwitch(themeEl, RapierPreferences.look('theme'));
		}
		headAside.hidden = false;
		headInner.append(headAside);
		head.append(headInner);

		const topBar = make('div', 'rapier-signature-topbar');
		topBar.hidden = true;
		const topLeft = make('div', 'rapier-signature-topbar-group');
		const topRight = make('div', 'rapier-signature-topbar-group');
		const backBtn = make('button', 'rapier-signature-nav-btn', 'BACK');
		backBtn.type = 'button';
		backBtn.dataset.action = 'signature-back';
		const addBoxBtn = make('button', 'rapier-signature-nav-btn', 'ADD SIGNATURE BOX');
		addBoxBtn.type = 'button';
		addBoxBtn.dataset.action = 'signature-add-box';
		const previewBtn = make('button', 'rapier-signature-nav-btn', 'PREVIEW');
		previewBtn.type = 'button';
		previewBtn.dataset.action = 'signature-preview';
		const typeToolBtn = make('button', 'rapier-signature-nav-btn', 'TYPE');
		typeToolBtn.type = 'button';
		typeToolBtn.dataset.action = 'sign-own-tool-text';
		typeToolBtn.hidden = true;
		const signToolBtn = make('button', 'rapier-signature-nav-btn', 'SIGN');
		signToolBtn.type = 'button';
		signToolBtn.dataset.action = 'sign-own-tool-sign';
		signToolBtn.hidden = true;
		topLeft.append(backBtn);
		topRight.append(addBoxBtn, previewBtn, typeToolBtn, signToolBtn);
		topBar.append(topLeft, topRight);

		const empty = make('div', 'rapier-signature-empty');
		const choices = make('div', 'rapier-signature-choices');
		const writeBtn = make('button', 'settings-action-btn rapier-signature-choice rapier-signature-choice--primary', 'WRITE OR PASTE A DOCUMENT');
		writeBtn.type = 'button';
		writeBtn.dataset.action = 'pathway-one';
		const pick = make('label', 'settings-action-btn rapier-signature-pick');
		pick.dataset.action = 'pathway-two';
		const pickLabel = make('span', '', 'CHOOSE A FILE');
		const input = make('input');
		input.type = 'file';
		input.accept = PICK_ACCEPT;
		pick.append(pickLabel, input);
		const signOwnPick = make('label', 'settings-action-btn rapier-signature-pick');
		signOwnPick.dataset.action = 'sign-own';
		const signOwnLabel = make('span', '', 'SIGN YOUR OWN DOCUMENT');
		const signOwnInput = make('input');
		signOwnInput.type = 'file';
		signOwnInput.accept = PICK_ACCEPT;
		signOwnPick.append(signOwnLabel, signOwnInput);
		signOwnLabel.textContent = 'SIGN A DOCUMENT';
		signOwnPick.className = 'settings-action-btn rapier-signature-choice rapier-signature-choice--primary rapier-signature-pick';
		const sendBtn = make('button', 'settings-action-btn rapier-signature-choice', 'SEND FOR SIGNING');
		sendBtn.type = 'button';
		sendBtn.dataset.action = 'send-for-signing';
		choices.append(make('div', 'rapier-signature-beta', 'BETA'), signOwnPick, sendBtn);
		if (globalThis._rapierSyncOffHere?.()) {
			globalThis._rapierSyncGrey(sendBtn);
			choices.append(make('p', 'settings-sync-beta', 'sending coming soon'));
		}
		pick.className = 'settings-action-btn rapier-signature-pick';
		writeBtn.className = 'settings-action-btn rapier-signature-choice rapier-signature-choice--primary';
		const sendPanel = make('div', 'rapier-signature-choices rapier-signature-send');
		sendPanel.hidden = true;
		const sendTitle = make('div', 'rapier-signature-send__title', 'Sign in to send a document for signing');
		const sendAppleBtn = makeAppleButton('send-apple-signin');
		const sendMicrosoftBtn = makeMicrosoftButton('send-microsoft-signin');
		if (!MICROSOFT_SENDING) { sendMicrosoftBtn.classList.add('rapier-signature-faded'); sendMicrosoftBtn.disabled = true; }
		const sendCloudflareBtn = cloudflareSending() ? make('button', 'settings-action-btn rapier-signature-choice rapier-cloudflare', 'SIGN IN WITH CLOUDFLARE') : makeSoonButton('cloudflare');
		sendCloudflareBtn.type = 'button';
		sendCloudflareBtn.dataset.action = 'send-cloudflare-signin';
		const soon = ['chatgpt', 'dropbox', 'google'].map(id => { const button = makeSoonButton(id); button.hidden = globalThis._rapierSignInRow?.(button) === false; return button; });
		const sendDropboxBtn = globalThis._rapierDropboxShown?.() ? makeDropboxButton('send-dropbox-signin') : soon[1];
		const sendAlert = make('p', 'rapier-signature-alert');
		sendAlert.hidden = true;
		sendPanel.append(sendTitle, sendAlert, sendCloudflareBtn, sendAppleBtn, soon[0], sendMicrosoftBtn, sendDropboxBtn, soon[2]);
		const sendSourcePanel = make('div', 'rapier-signature-choices rapier-signature-send rapier-signature-send-source');
		sendSourcePanel.hidden = true;
		sendSourcePanel.append(make('div', 'rapier-signature-send__title', 'What do you want signed'), writeBtn, pick);
		empty.append(choices, sendPanel, sendSourcePanel);

		const compose = make('div', 'rapier-signature-compose');
		compose.hidden = true;
		const composeInner = make('div', 'rapier-signature-compose-inner');
		const editor = make('textarea', 'rapier-signature-editor');
		editor.placeholder = 'Write or paste your document';
		editor.setAttribute('aria-label', 'Write or paste your document');
		editor.spellcheck = true;

		const p1Alert = make('p', 'rapier-signature-alert');
		p1Alert.hidden = true;
		composeInner.append(editor, p1Alert);
		compose.append(composeInner);

		const p2Dock = make('div', 'rapier-signature-p2-dock');
		p2Dock.hidden = true;
		const p2SignInBtn = make('button', 'settings-action-btn rapier-signature-choice rapier-cloudflare', 'SIGN IN WITH CLOUDFLARE');
		p2SignInBtn.type = 'button';
		p2SignInBtn.dataset.action = 'pathway-two-signin';
		const p2AppleSignInBtn = makeAppleButton('pathway-two-apple-signin');
		const p2AuthedWrap = make('div', 'rapier-signature-controls');
		p2AuthedWrap.hidden = true;
		const p2ApplePrivacy = make('p', 'rapier-signature-note', rt.SIGNATURE_APPLE_PRIVACY_WORDS);
		p2ApplePrivacy.hidden = true;
		const p2Alert = make('p', 'rapier-signature-alert');
		p2Alert.hidden = true;
		const p2MakeBtn = make('button', 'rapier-signature-primary', 'MAKE LINK');
		p2MakeBtn.type = 'button';
		p2MakeBtn.dataset.action = 'make-pathway-two-link';
		const p2Links = buildLinksOutputBox();
		const p2NameInput = make('input', 'rapier-signature-name');
		p2NameInput.type = 'text';
		p2NameInput.maxLength = 120;
		p2NameInput.placeholder = 'Signer\u2019s name, optional';
		p2NameInput.setAttribute('aria-label', 'Signer\u2019s name, optional');
		p2AuthedWrap.append(p2ApplePrivacy, p2NameInput, p2Alert, p2MakeBtn, p2Links.wrap);
		p2Dock.append(p2SignInBtn, p2AppleSignInBtn, p2AuthedWrap);

		const stage = make('div', 'rapier-signature-stage');
		stage.addEventListener('scroll', () => lookedAt(), {passive: true});
		stage.hidden = true;

		const statusWrap = make('div', 'rapier-signature-status');
		statusWrap.hidden = true;
		const statusCard = make('div', 'rapier-signature-status-card');
		const statusState = make('h2', 'rapier-signature-status-state', 'Waiting');
		const statusTime = make('p', 'rapier-signature-status-time');
		statusTime.hidden = true;
		const statusNote = make('p', 'rapier-signature-note rapier-signature-status-note');
		statusNote.hidden = true;
		const statusAlert = make('p', 'rapier-signature-alert');
		statusAlert.hidden = true;
		const statusDownloadBtn = make('button', 'rapier-signature-primary', 'DOWNLOAD');
		statusDownloadBtn.type = 'button';
		statusDownloadBtn.dataset.action = 'status-download';
		statusDownloadBtn.hidden = true;
		const statusSendBtn = make('button', 'rapier-signature-nav-btn', 'SEND FOR SIGNING');
		statusSendBtn.type = 'button';
		statusSendBtn.dataset.action = 'status-send';
		statusSendBtn.hidden = true;
		const statusAppleSignInBtn = makeAppleButton('status-apple-signin');
		statusAppleSignInBtn.hidden = true;
		const statusMicrosoftSignInBtn = makeMicrosoftButton('status-microsoft-signin');
		statusMicrosoftSignInBtn.hidden = true;
		const statusDropboxSignInBtn = makeDropboxButton('status-dropbox-signin');
		statusDropboxSignInBtn.hidden = true;
		const statusRefreshBtn = make('button', 'rapier-signature-nav-btn', 'REFRESH');
		statusRefreshBtn.type = 'button';
		statusRefreshBtn.dataset.action = 'status-refresh';
		statusRefreshBtn.hidden = true;
		const statusDeleteBtn = make('button', 'rapier-signature-danger', 'DELETE');
		statusDeleteBtn.type = 'button';
		statusDeleteBtn.dataset.action = 'status-delete';
		statusDeleteBtn.hidden = true;
		statusCard.append(statusState, statusTime, statusNote, statusAlert, statusAppleSignInBtn, statusMicrosoftSignInBtn, statusDropboxSignInBtn, statusDownloadBtn, statusSendBtn, statusRefreshBtn, statusDeleteBtn);
		statusWrap.append(statusCard);

		const doneWrap = make('div', 'rapier-signature-bar');
		doneWrap.hidden = true;
		const doneBtn = make('button', 'rapier-signature-bar-btn', 'NEXT');
		doneBtn.type = 'button';
		doneBtn.dataset.action = 'signature-done';
		const nextBtn = make('button', 'rapier-signature-bar-next', 'NEXT');
		nextBtn.type = 'button';
		nextBtn.dataset.action = 'signature-next';
		nextBtn.dataset.state = 'next';
		nextBtn.hidden = true;
		const nameInput = make('input', 'rapier-signature-name');
		nameInput.type = 'text';
		nameInput.maxLength = 120;
		nameInput.autocomplete = 'name';
		nameInput.placeholder = 'Your full name';
		nameInput.setAttribute('aria-label', 'Your full name');
		nameInput.hidden = true;
		nameInput.addEventListener('input', () => {
			nameInput.removeAttribute('aria-invalid');
			clearTimeout(state.lettersTimer);
			state.lettersTimer = setTimeout(checkLetters, 300);
		});
		nameInput.addEventListener('change', () => checkLetters());
		const lettersNote = make('p', 'rapier-signature-bar-note', 'Some letters can’t be shown in the PDF.');
		lettersNote.hidden = true;
		lettersNote.setAttribute('role', 'status');
		const picturesNote = make('p', 'rapier-signature-bar-note', 'Pictures that can’t load are shown by name.');
		picturesNote.hidden = true;
		picturesNote.setAttribute('role', 'status');
		const barInfoBtn = makeInfoBtn();
		barInfoBtn.hidden = true;
		const trackedNote = make('p', 'rapier-signature-bar-note', 'This paper has tracked changes.');
		trackedNote.hidden = true;
		trackedNote.setAttribute('role', 'status');
		const commentsNote = make('p', 'rapier-signature-bar-note', 'This paper has comments.');
		commentsNote.hidden = true;
		commentsNote.setAttribute('role', 'status');
		doneWrap.append(nameInput, lettersNote, picturesNote, trackedNote, commentsNote, barInfoBtn, doneBtn, nextBtn);

		const padWrap = make('div', 'rapier-signature-sheet-wrap');
		padWrap.hidden = true;
		const padSheet = make('div', 'rapier-signature-sheet');
		padSheet.setAttribute('role', 'dialog');
		padSheet.setAttribute('aria-modal', 'true');
		padSheet.setAttribute('aria-label', 'Signature pad');
		const padSvg = makeSvg('svg', {
			class: 'rapier-signature-sheet-pad',
			viewBox: `0 0 ${PAD_W} ${PAD_H}`,
			preserveAspectRatio: 'xMidYMid meet',
			tabindex: '0',
			role: 'application',
			'aria-label': 'Signature drawing area. Press Enter to place a signature stroke, or Space to toggle pen and Arrow keys to draw.',
		});
		const padActions = make('div', 'rapier-signature-sheet-actions');
		const padUndo = make('button', 'rapier-signature-sheet-btn', 'UNDO');
		const padClear = make('button', 'rapier-signature-sheet-btn', 'CLEAR');
		const padSign = make('button', 'rapier-signature-sheet-btn rapier-signature-sheet-sign', 'SIGN');
		for (const b of [padUndo, padClear, padSign]) b.type = 'button';
		padUndo.dataset.action = 'signature-undo';
		padClear.dataset.action = 'signature-clear';
		padSign.dataset.action = 'signature-place';
		padActions.append(padUndo, padClear, padSign);
		padSheet.append(padSvg, padActions);
		padWrap.append(padSheet);

		const announcer = make('p', 'sr-only');
		announcer.setAttribute('data-rapier-announcer', ''); announcer.setAttribute('role', 'status'); announcer.setAttribute('aria-live', 'polite'); announcer.setAttribute('aria-atomic', 'true');
		root.append(head, topBar, empty, compose, stage, statusWrap, doneWrap, padWrap, announcer);
		document.body.append(root);

		const state = {
			choices, sendPanel, sendAlert, sendSourcePanel, root, head, headInner, headAside, signedMarkBtn, cfWaiting: [], cfSyncing: null, modeMenu: null, themeEl, topBar, backBtn, addBoxBtn, previewBtn, typeToolBtn, signToolBtn,
			empty, writeBtn, pick, input, signOwnPick, signOwnInput,
			compose, editor, p1Alert,
			p2Dock, p2SignInBtn, p2AppleSignInBtn, p2AuthedWrap, p2ApplePrivacy, p2NameInput, p2Alert, p2MakeBtn, p2Links,
			p2Provider: null,
			p2PreferredProvider: null,
			p2Target: null,
			p2AppleTarget: null,
			stage,
			statusWrap, statusState, statusTime, statusNote, statusAlert, statusAppleSignInBtn, statusMicrosoftSignInBtn, statusDropboxSignInBtn, statusDownloadBtn, statusSendBtn, statusRefreshBtn, statusDeleteBtn,
			doneWrap, nextBtn, doneBtn, nameInput, lettersNote, picturesNote, trackedNote, commentsNote, barInfoBtn,
			padWrap, padSheet, padSvg, padUndo, padClear, padSign, pad: null,
			open: false,
			mode: 'empty',
			flow: 'none',
			signOwnTool: 'text',
			linkSession: null,
			clientDoneId: '',
			markdown: '',
			docKind: 'markdown',
			rawBytes: null,
			docName: 'document.md',
			boxes: [],
			textBoxes: [],
			activeId: '',
			activeTextId: '',
			pdfBytes: null,
			pdfName: '',
			pdfPages: [],
			pagesHost: null,
			docHost: null,
			tableRoom: new ResizeObserver(() => fitTables()),
			pdfZoom: 1,
			pdfBaseWidth: 0,
			pinchSwallowUntil: 0,
			placed: null,
			pdfSession: null,
			lastSavedPdf: null,
			signedCopyLater: null,
			inert: [],
			wasFocus: null,
		};

		sendBtn.addEventListener('click', () => void openSendFlow());
		if (cloudflareSending()) sendCloudflareBtn.addEventListener('click', () => void handleSendSignIn('cloudflare'));
		sendAppleBtn.addEventListener('click', () => void handleSendSignIn('icloud'));
		sendMicrosoftBtn.addEventListener('click', () => void handleSendSignIn('onedrive'));
		if (sendDropboxBtn !== soon[1]) sendDropboxBtn.addEventListener('click', () => void handleSendSignIn('dropbox'));
		writeBtn.addEventListener('click', () => openPathwayOneCompose());
		input.addEventListener('change', () => {
			const file = input.files && input.files[0];
			input.value = '';
			if (file) void openChosen(file, {pathwayTwo: true});
		});
		signOwnInput.addEventListener('change', () => {
			const file = signOwnInput.files && signOwnInput.files[0];
			signOwnInput.value = '';
			if (file) void openChosen(file, {flow: 'sign-own'});
		});
		backBtn.addEventListener('click', () => void handleTopBack());
		addBoxBtn.addEventListener('click', () => void handleTopAddBox());
		previewBtn.addEventListener('click', () => void togglePathwayOnePreview());
		typeToolBtn.addEventListener('click', () => setSignOwnTool('text'));
		signToolBtn.addEventListener('click', () => setSignOwnTool('sign'));
		p2SignInBtn.addEventListener('click', () => void handlePathwayTwoSignIn('cloudflare'));
		p2AppleSignInBtn.addEventListener('click', () => void handlePathwayTwoSignIn('icloud'));
		p2MakeBtn.addEventListener('click', () => void handleMakePathwayTwoLink());
		statusAppleSignInBtn.addEventListener('click', () => void handleStatusAppleSignIn());
		statusMicrosoftSignInBtn.addEventListener('click', () => void handleStatusSignIn('onedrive'));
		statusDropboxSignInBtn.addEventListener('click', () => void handleStatusSignIn('dropbox'));
		statusDownloadBtn.addEventListener('click', () => {
			sayFontTrouble(downloadSignedCopy());
		});
		statusSendBtn.addEventListener('click', () => void sendOn());
		statusRefreshBtn.addEventListener('click', () => void refreshStatusLink());
		statusDeleteBtn.addEventListener('click', () => void deleteStatusLink());
		signedMarkBtn.addEventListener('click', () => void openCloudflareSignedInbox());

		editor.addEventListener('input', () => {
			p1Alert.hidden = true;
		});

		root.addEventListener('dragover', event => {
			if (!event.dataTransfer?.types?.includes('Files')) return;
			event.preventDefault();
			root.setAttribute('data-over', '');
		});
		root.addEventListener('dragleave', event => {
			if (event.relatedTarget && root.contains(event.relatedTarget)) return;
			root.removeAttribute('data-over');
		});
		root.addEventListener('drop', event => {
			root.removeAttribute('data-over');
			const file = event.dataTransfer?.files?.[0];
			if (!file) return;
			event.preventDefault();
			event.stopPropagation();
			const onSignOwn = Boolean(event.target?.closest?.('[data-action="sign-own"]')) || state.flow === 'sign-own';
			if (onSignOwn) void openChosen(file, {flow: 'sign-own'});
			else void openChosen(file, {pathwayTwo: state.mode === 'empty' || state.flow === 'pathway2'});
		});
		nextBtn.addEventListener('click', () => {
			const next = state.boxes.find(b => !isBoxTaken(b));
			if (next) openPad(next, {scroll: true});
		});
		window.addEventListener('paste', event => {
			if (!state.open || state.pad) return;
			const target = event.target;
			if (target && (target.isContentEditable || target.closest?.('input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"]'))) return;
			const dt = event.clipboardData;
			if (!dt) return;
			const file = dt.files?.[0];
			if (file) {
				event.preventDefault();
				event.stopPropagation();
				void openChosen(file);
				return;
			}
			if (state.mode !== 'empty') return;
			const text = dt.getData?.('text/plain') || '';
			if (!text.trim()) return;
			event.preventDefault();
			event.stopPropagation();
			void openChosen(new File([text], 'document.md', {type: 'text/markdown'}));
		});
		doneBtn.addEventListener('click', () => {
			if (doneBtn.dataset.state === 'done') {
				if (!nameInput.hidden && !nameInput.value.trim() && (state.flow === 'client-link' || state.boxes.some(isBoxSigned))) { nameInput.setAttribute('aria-invalid', 'true'); nameInput.focus(); return; }
				finishFromButton();
				return;
			}
			const next = state.boxes.find(b => !isBoxTaken(b));
			if (next) openPad(next, {scroll: true}); else finishFromButton();
		});
		padWrap.addEventListener('pointerdown', event => { if (event.target === padWrap) closePad(); });
		padUndo.addEventListener('click', () => {
			if (!state.pad) return;
			if (state.pad.strokes.length) state.pad.strokes.pop();
			else if (state.pad.existingPaths.length) state.pad.existingPaths.pop();
			drawPad();
		});
		padClear.addEventListener('click', () => {
			if (!state.pad) return;
			state.pad.strokes.length = 0;
			state.pad.existingPaths.length = 0;
			drawPad();
		});
		padSign.addEventListener('click', () => placePad());
		wirePadDrawing(state);
		wirePdfZoom(state);
		window.addEventListener('keydown', event => {
			if (!state.open || !state.over || state.pad || touched() || event.key.length !== 1 && event.key !== 'Process' && event.key !== 'Dead' || event.key === ' ' && root.contains(event.target) ||
				event.ctrlKey || event.metaKey || event.altKey || document.activeElement?.matches?.('input, textarea, [contenteditable]')) return;
			closeView();
			if (event.key === ' ') { event.preventDefault(); event.stopImmediatePropagation(); document.execCommand('insertText', false, ' '); }
		}, {capture: true});
		root.addEventListener('keydown', event => {
			if (event.key === 'Tab' && state.pad) {
				const stops = [state.padSvg, state.padUndo, state.padClear, state.padSign].filter(el => el && !el.disabled);
				if (stops.length) {
					const idx = stops.indexOf(document.activeElement);
					if (event.shiftKey && idx <= 0) { event.preventDefault(); stops[stops.length - 1].focus({preventScroll: true}); }
					else if (!event.shiftKey && (idx === -1 || idx === stops.length - 1)) { event.preventDefault(); stops[0].focus({preventScroll: true}); }
				}
			} else if (event.key === 'Escape' && state.pad) {
				event.preventDefault();
				closePad();
			} else if (event.key === 'Escape' && state.activeTextId) {
				event.preventDefault();
				try { document.activeElement?.blur?.(); } catch (_) {}
				setActiveTextBox('');
			} else if (event.key === 'Escape' && state.mode === 'empty') {
				event.preventDefault();
				closeView();
			} else if ((event.key === 'Delete' || event.key === 'Backspace') && !state.pad && state.flow !== 'client-link' &&
				isStageMode(state.mode) && !document.activeElement?.matches?.('input, textarea')) {
				const focused = document.activeElement?.classList?.contains('rapier-signature-box') ? document.activeElement : null;
				const boxId = focused?.dataset.boxId || state.activeId;
				const target = boxId ? state.boxes.find(b => b.id === boxId) : null;
				if (target && (!isBoxTaken(target) || state.flow === 'sign-own') && (!focused || focused === target.el)) {
					event.preventDefault();
					deleteBox(target.id);
				}
			}
		});
		return state;
	}

	function stageZoomHost(state = view) {
		if (!state) return null;
		if (isPageMode(state.mode)) return state.pagesHost;
		if (isDocMode(state.mode)) return state.docHost;
		return null;
	}

	function applyStageZoomLayout(state, host, finalZoom) {
		const baseW = state.pdfBaseWidth || host.getBoundingClientRect().width || 390;
		if (isPageMode(state.mode)) {
			if (finalZoom === 1) {
				host.style.width = '';
				delete host.dataset.zoomed;
			} else {
				host.dataset.zoomed = 'true';
				host.style.width = Math.round(baseW * finalZoom) + 'px';
			}
		} else {
			if (finalZoom === 1) {
				host.style.width = '';
				host.style.zoom = '';
				delete host.dataset.zoomed;
			} else {
				host.dataset.zoomed = 'true';
				host.style.width = Math.round(baseW) + 'px';
				host.style.zoom = String(Math.round(finalZoom * 1000) / 1000);
			}
		}
	}

	function setPdfZoom(nextZoom, anchorX, anchorY) {
		const host = stageZoomHost(view);
		if (!view || !host) return 1;
		const stageRect = view.stage.getBoundingClientRect();
		const ax = Number.isFinite(anchorX) ? anchorX : stageRect.left + stageRect.width / 2;
		const ay = Number.isFinite(anchorY) ? anchorY : stageRect.top + stageRect.height / 2;
		const before = host.getBoundingClientRect();
		if ((view.pdfZoom || 1) === 1 && before.width > 0) view.pdfBaseWidth = before.width;
		const u = (ax - before.left) / Math.max(1, before.width);
		const v = (ay - before.top) / Math.max(1, before.height);
		let z = clamp(Number(nextZoom) || 1, PDF_ZOOM_MIN, PDF_ZOOM_MAX);
		if (z < 1.01) z = 1;
		view.pdfZoom = z;
		applyStageZoomLayout(view, host, z);
		const after = host.getBoundingClientRect();
		view.stage.scrollLeft += (after.left + u * after.width) - ax;
		view.stage.scrollTop += (after.top + v * after.height) - ay;
		return z;
	}

	function wirePdfZoom(state) {
		const pinch = {phase: 'idle', span0: 1, mid0: null, lastMid: null, startZoom: 1, targetZoom: 1, u: 0.5, v: 0.5};
		const measureTouches = touches => {
			const a = touches[0], b = touches[1];
			return {
				span: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) || 1,
				x: (a.clientX + b.clientX) / 2,
				y: (a.clientY + b.clientY) / 2,
			};
		};
		state.stage.addEventListener('touchstart', event => {
			const host = stageZoomHost(state);
			if (!host || state.pad) return;
			if (event.touches.length !== 2) {
				if (pinch.phase === 'armed') pinch.phase = 'idle';
				return;
			}
			const f = measureTouches(event.touches);
			pinch.phase = 'armed';
			pinch.span0 = f.span;
			pinch.mid0 = f;
			pinch.lastMid = f;
		}, {passive: true});

		state.stage.addEventListener('touchmove', event => {
			const host = stageZoomHost(state);
			if (!host || state.pad || event.touches.length < 2) return;
			const f = measureTouches(event.touches);
			if (pinch.phase === 'armed') {
				if (Math.abs(f.span - pinch.span0) <= Math.max(12, pinch.span0 * 0.04)) return;
				const rect0 = host.getBoundingClientRect();
				pinch.startZoom = state.pdfZoom || 1;
				if (pinch.startZoom === 1 && rect0.width > 0) state.pdfBaseWidth = rect0.width;
				pinch.u = (f.x - rect0.left) / Math.max(1, rect0.width);
				pinch.v = (f.y - rect0.top) / Math.max(1, rect0.height);
				pinch.span0 = f.span;
				pinch.mid0 = f;
				pinch.targetZoom = pinch.startZoom;
				pinch.phase = 'zooming';
				const cssScale = isDocMode(state.mode) ? pinch.startZoom : 1;
				host.style.transformOrigin = ((f.x - rect0.left) / cssScale) + 'px ' + ((f.y - rect0.top) / cssScale) + 'px';
				host.style.willChange = 'transform';
			}
			if (pinch.phase !== 'zooming') return;
			if (event.cancelable) event.preventDefault();
			const targetZoom = clamp(pinch.startZoom * (f.span / pinch.span0), PDF_ZOOM_MIN, PDF_ZOOM_MAX);
			const scale = targetZoom / pinch.startZoom;
			const cssScale = isDocMode(state.mode) ? pinch.startZoom : 1;
			const dx = (f.x - pinch.mid0.x) / cssScale;
			const dy = (f.y - pinch.mid0.y) / cssScale;
			pinch.targetZoom = targetZoom;
			pinch.lastMid = f;
			host.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
		}, {passive: false});

		const finishPinch = event => {
			if (event.touches && event.touches.length >= 2) return;
			const host = stageZoomHost(state);
			if (pinch.phase === 'zooming' && host) {
				if (event.cancelable) event.preventDefault();
				state.pinchSwallowUntil = performance.now() + 320;
				host.style.transform = '';
				host.style.transformOrigin = '';
				host.style.willChange = '';
				const finalZoom = pinch.targetZoom < 1.01 ? 1 : pinch.targetZoom;
				state.pdfZoom = finalZoom;
				applyStageZoomLayout(state, host, finalZoom);
				const after = host.getBoundingClientRect();
				state.stage.scrollLeft += (after.left + pinch.u * after.width) - pinch.lastMid.x;
				state.stage.scrollTop += (after.top + pinch.v * after.height) - pinch.lastMid.y;
			}
			pinch.phase = 'idle';
		};
		state.stage.addEventListener('touchend', finishPinch, {passive: false});
		state.stage.addEventListener('touchcancel', finishPinch, {passive: false});

		state.stage.addEventListener('wheel', event => {
			const host = stageZoomHost(state);
			if (!event.ctrlKey || !host || state.pad) return;
			event.preventDefault();
			const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
			const factor = Math.exp(-clamp(event.deltaY * unit, -30, 30) * 0.01);
			setPdfZoom((state.pdfZoom || 1) * factor, event.clientX, event.clientY);
		}, {passive: false});

		window.addEventListener('resize', () => {
			const host = stageZoomHost(state);
			if (!state.open || !host) return;
			if ((state.pdfZoom || 1) === 1) {
				const w = host.getBoundingClientRect().width;
				if (w > 0) state.pdfBaseWidth = w;
			}
		});
	}

	function ensureShell() {
		if (!view) view = buildShell();
		return view;
	}

	function setSignOwnTool(tool) {
		if (!view) return;
		const next = tool === 'sign' ? 'sign' : 'text';
		view.signOwnTool = next;
		view.typeToolBtn.dataset.active = next === 'text' ? 'true' : 'false';
		view.signToolBtn.dataset.active = next === 'sign' ? 'true' : 'false';
		view.root.dataset.tool = view.flow === 'sign-own' ? next : '';
	}

	function updateTopBar() {
		if (!view) return;
		const flow = view.flow;
		view.root.dataset.flow = flow;
		view.typeToolBtn.hidden = flow !== 'sign-own';
		view.signToolBtn.hidden = flow !== 'sign-own';
		if (flow === 'pathway1-compose') {
			view.topBar.hidden = false;
			view.backBtn.hidden = false;
			view.backBtn.textContent = 'BACK';
			view.addBoxBtn.hidden = false;
			view.previewBtn.hidden = false;
			view.previewBtn.textContent = 'CONTINUE';
			view.previewBtn.dataset.active = 'false';
		} else if (flow === 'pathway1-preview') {
			view.topBar.hidden = false;
			view.backBtn.hidden = true;
			view.addBoxBtn.hidden = false;
			view.previewBtn.hidden = false;
			view.previewBtn.textContent = 'EDIT';
			view.previewBtn.dataset.active = 'true';
		} else if (flow === 'pathway2') {
			view.topBar.hidden = false;
			view.backBtn.hidden = false;
			view.backBtn.textContent = 'BACK';
			view.addBoxBtn.hidden = false;
			view.previewBtn.hidden = true;
		} else if (flow === 'sign-own') {
			view.topBar.hidden = false;
			view.backBtn.hidden = false;
			view.backBtn.textContent = 'BACK';
			view.addBoxBtn.hidden = true;
			view.previewBtn.hidden = true;
			view.typeToolBtn.dataset.active = view.signOwnTool === 'text' ? 'true' : 'false';
			view.signToolBtn.dataset.active = view.signOwnTool === 'sign' ? 'true' : 'false';
		} else if (flow === 'cloudflare-inbox') {
			view.topBar.hidden = false;
			view.backBtn.hidden = false;
			view.backBtn.textContent = 'BACK';
			view.addBoxBtn.hidden = true;
			view.previewBtn.hidden = true;
		} else {
			view.topBar.hidden = true;
		}
		view.root.dataset.tool = flow === 'sign-own' ? view.signOwnTool : '';
		view.root.dataset.clientLink = flow === 'client-link' ? 'true' : 'false';
		view.head.hidden = flow === 'client-link' || flow === 'client-done';
		if (view.head.hidden) {
			view.modeMenu?.kebab.remove();
			view.modeMenu?.menu.remove();
		} else {
			if (!view.modeMenu && typeof _rapierCreateModeMenu === 'function') view.modeMenu = _rapierCreateModeMenu(view.root, 'sign');
			view.modeMenu?.hide();
			if (view.modeMenu && !view.modeMenu.kebab.isConnected) { view.headAside.after(view.modeMenu.kebab); view.headInner.append(view.modeMenu.menu); }
		}
	}

	function showSurface(mode, flow = 'none') {
		const self = ensureShell();
		self.mode = mode;
		self.flow = flow;
		self.root.dataset.mode = mode;
		self.pad = null;
		self.padWrap.hidden = true;
		delete self.root.dataset.pad;
		self.empty.hidden = mode !== 'empty';
		if (mode !== 'empty') { self.sendPanel.hidden = true; self.sendSourcePanel.hidden = true; self.choices.hidden = false; }
		self.compose.hidden = mode !== 'compose';
		self.stage.hidden = !isStageMode(mode);
		self.statusWrap.hidden = mode !== 'status';
		self.doneWrap.hidden = !isStageMode(mode);
		const needsName = flow === 'client-link' || (flow === 'sign-own' && isPageMode(mode));
		self.nameInput.hidden = !needsName;
		self.barInfoBtn.hidden = !needsName;
		self.doneWrap.dataset.named = needsName ? 'true' : 'false';
		if (needsName && self.nameFlow !== flow + ':' + (self.linkSession?.id || '')) {
			self.nameFlow = flow + ':' + (self.linkSession?.id || '');
			self.nameInput.value = flow === 'client-link' ? (self.linkSession?.signerName || '') : self.nameInput.value;
			self.nameInput.removeAttribute('aria-invalid');
		}
		self.p2Dock.hidden = flow !== 'pathway2';
		updateTopBar();
		if (!self.open) {
			self.wasFocus = document.activeElement instanceof HTMLElement && !self.root.contains(document.activeElement) ? document.activeElement : null;
			self.open = true;
			self.aside = self.root.hidden = false;
			if (typeof _rapierBackHold === 'function') _rapierBackHold();
			try { document.documentElement.classList.remove('rapier-signature-start'); } catch (_) {}
			if (typeof _rapierPageBehind === 'function') self.inert = _rapierPageBehind(self.root, 'confirm-overlay', 'notes-sync-overlay');
			const notices = document.getElementById('toast-root');
			if (notices) { self.notices = {root: notices, home: notices.parentElement}; self.root.append(notices); if (typeof _rapierScheduleToastLift === 'function') _rapierScheduleToastLift(); }
			self.roomTimer ||= setInterval(leaveRoom, 200);
		}
		if (typeof _rapierRenderModeSelector === 'function') _rapierRenderModeSelector();
		if (self.themeEl && typeof renderSwitch === 'function' && typeof RapierPreferences !== 'undefined') renderSwitch(self.themeEl, RapierPreferences.look('theme'));
		if (mode === 'empty' && flow !== 'client-link' && flow !== 'client-done') {
			void refreshCloudflareSignedCopies();
		}
	}

	const touched = () => view.dropped?.length > 0 || view.boxes.some(box => box.added || inkOf(box) !== box.came || shapeOf(box) !== box.shape);

	function aside(on) {
		if (!view) return;
		view.open = !on;
		_rapierViewAside(view, 'signature', on);
	}
	function unfinished() {
		return !!view && (view.open || view.aside === true) && (view.mode === 'compose' ? !!view.editor.value.trim()
			: isStageMode(view.mode) && (!!(view.pad?.strokes.length || view.pad?.live) || view.boxes.some(isBoxSigned) && touched() || view.textBoxes.some(box => box.isFormField ? box.dirty : !!box.text.trim())));
	}

	function fitTables() {
		for (const table of view?.docHost?.querySelectorAll('table') || []) {
			const left = table.scrollLeft, room = table.parentElement.clientWidth, wide = () => table.getBoundingClientRect().width > room + 1;
			delete table.dataset.cut;
			for (const size of ['', '.88em', '.78em', '.7em']) { table.style.fontSize = size; if (!wide()) break; }
			if (!wide()) { table.removeAttribute('tabindex'); continue; }
			table.dataset.cut = '';
			table.tabIndex = 0;
			table.scrollLeft = left;
		}
	}

	function tellOfPaper({tracked, comments} = {}) {
		view.trackedNote.hidden = !tracked;
		view.commentsNote.hidden = !comments;
	}

	const pdfWritten = self => isPageMode(self.mode) && self.lettersBase?.bytes === self.pdfBytes ? self.lettersBase : null;
	async function openAsPdf(markdown, name, flow, charts = false) {
		const stem = String(name || 'document').replace(/\.[^.]+$/, '') || 'document';
		const base = await runtime().renderMarkdownBasePdf(markdown, null, {title: stem});
		Object.assign(ensureShell(), {lettersBase: {bytes: base.pdfBytes, boxed: base.boxed, pictures: base.pictures || charts}, lettersKey: ''});
		return openPdf(base.pdfBytes, stem + '.pdf', {flow, presetBoxes: base.placements, written: true});
	}

	function closePdfSession() {
		if (view) tellOfPaper({});
		if (view?.pdfSession) {
			try { view.pdfSession.close(); } catch (_) {}
			view.pdfSession = null;
		}
	}

	function closeView() {
		if (!view || !view.open) return;
		closePad(false);
		closePdfSession();
		clearInterval(view.followTimer);
		clearInterval(view.roomTimer);
		view.followTimer = view.roomTimer = 0;
		view.stage.style.marginBottom = '';
		view.words = view.heldFor = null;
		view.held = 0;
		globalThis.CSS?.highlights?.delete('rapier-signature-new');
		view.open = view.over = false;
		view.root.hidden = true;
		if (typeof _rapierHoldBehind === 'function') _rapierHoldBehind(view.inert.splice(0), false);
		if (view.notices?.root.parentElement === view.root) view.notices.home.append(view.notices.root);
		view.notices = null;
		if (/^\/signature\/?$/.test(String(location.pathname || ''))) {
			try { _rapierDoorPathMark?.('signature', false); } catch (_) {}
		}
		if (typeof _rapierBackHold === 'function') _rapierBackHold();
		if (typeof _rapierRenderModeSelector === 'function') _rapierRenderModeSelector();
		if (typeof renderRestore === 'function') renderRestore();
		const restore = view.wasFocus;
		view.wasFocus = null;
		if (restore?.isConnected && !restore.closest?.('[inert]')) try { restore.focus({preventScroll: true}); } catch (_) {}
	}

	function openPathwayOneCompose() {
		const self = ensureShell();
		closePdfSession();
		self.linkSession = null;
		self.p1Alert.hidden = true;
		showSurface('compose', 'pathway1-compose');
		requestAnimationFrame(() => { try { self.editor.focus(); } catch (_) {} });
	}

	async function handleTopBack() {
		if (!view) return;
		if (view.flow === 'pathway1-preview' || (view.flow === 'pathway2' && view.fromCompose)) {
			await togglePathwayOnePreview();
			return;
		}
		closePdfSession();
		view.linkSession = null;
		showSurface('empty', 'none');
	}

	async function handleTopAddBox() {
		if (!view) return;
		if (view.flow === 'pathway1-compose') {
			const cur = view.editor.value;
			const count = (cur.match(/rapier-signature\b/g) || []).length + 1;
			const fence = `\n\n\`\`\`rapier-signature id=sig-${count} label="Signature"\n\`\`\`\n`;
			const pos = Number.isFinite(view.editor.selectionStart) ? view.editor.selectionStart : cur.length;
			view.editor.value = cur.slice(0, pos) + fence + cur.slice(pos);
			view.editor.focus();
			return;
		}
		await addBox({label: told('Signature'), open: false});
	}

	async function togglePathwayOnePreview() {
		const self = ensureShell();
		const rt = runtime();
		if (self.flow === 'pathway1-preview' || (self.flow === 'pathway2' && self.fromCompose)) {
			self.fromCompose = false;
			const synced = await syncCurrentMarkdownBoxes(self.markdown);
			self.editor.value = await rt.compactMarkdownForLink(await placeless(synced), self.boxes);
			showSurface('compose', 'pathway1-compose');
			return;
		}
		if (!self.editor.value.trim()) {
			self.p1Alert.textContent = 'Write or paste a document first.';
			self.p1Alert.hidden = false;
			return;
		}
		self.p1Alert.hidden = true;
		const compact = await rt.compactMarkdownForLink(await placeless(self.editor.value));
		self.editor.value = compact;
		self.fromCompose = true;
		self.rawBytes = null;
		await openMarkdown({markdown: compact, flow: 'pathway2'});
	}

	function setStatusNote(words) {
		const self = ensureShell();
		self.statusNote.textContent = words || '';
		self.statusNote.hidden = !words;
	}

	function setComposeAlert(el, words) {
		if (!words) {
			el.hidden = true;
			el.textContent = '';
		} else {
			el.textContent = words;
			el.hidden = false;
		}
	}

	function showSendStep(step) {
		const self = ensureShell();
		self.choices.hidden = step !== 'choices';
		self.sendPanel.hidden = step !== 'signin';
		self.sendSourcePanel.hidden = step !== 'source';
		setComposeAlert(self.sendAlert, '');
	}
	const keptStore = async (mode, run) => {
		const db = await new Promise((resolve, reject) => {
			const request = indexedDB.open('rapier:signature' + (globalThis.RapierStorage?.scope || ''), 1);
			request.onupgradeneeded = () => request.result.createObjectStore('kept');
			request.onsuccess = () => resolve(request.result);
			request.onerror = () => reject(request.error);
		});
		try {
			return await new Promise((resolve, reject) => {
				const tx = db.transaction('kept', mode), request = run(tx.objectStore('kept'));
				tx.oncomplete = () => resolve(request?.result);
				tx.onerror = tx.onabort = () => reject(tx.error);
			});
		} finally { db.close(); }
	};
	async function keepDocument() {
		if (view?.flow !== 'pathway2') return;
		const kept = {...await signingPayload(view), base: pdfWritten(view), paper: {tracked: !view.trackedNote.hidden, comments: !view.commentsNote.hidden}, fromCompose: view.fromCompose === true, signerName: view.p2NameInput.value, at: Date.now()};
		await keptStore('readwrite', store => store.put(kept, 'document'));
	}
	async function takeKeptDocument() {
		try {
			const kept = await keptStore('readonly', store => store.get('document'));
			if (!kept) return null;
			const fresh = Date.now() - kept.at < 3600000;
			if (fresh && !await senderSignedIn()) return null;
			await keptStore('readwrite', store => store.delete('document'));
			return fresh ? kept : null;
		} catch (_) { return null; }
	}
	async function afterSenderSignIn() {
		showSendStep('source');
		await reopenKeptDocument();
	}
	async function reopenKeptDocument() {
		const self = ensureShell(), kept = await takeKeptDocument();
		if (!kept) return;
		self.fromCompose = kept.fromCompose;
		const options = {flow: 'pathway2', presetBoxes: kept.boxes};
		if (kept.kind === 'pdf') {
			if (kept.base) self.lettersBase = {...kept.base, bytes: kept.bytes};
			if (await openPdf(kept.bytes, kept.filename, options)) tellOfPaper(kept.paper);
		}
		else if (kept.kind === 'ora') await openOra(kept.bytes, kept.filename, options);
		else if (kept.kind === 'markdown') await openMarkdown({...options, markdown: new TextDecoder().decode(kept.bytes), filename: kept.filename, ...(kept.fromCompose ? {} : {rawBytes: kept.bytes})});
		else await openStructuredDocument(kept.bytes, kept.filename, {...options, kind: kept.kind});
		self.p2NameInput.value = kept.signerName;
	}
	function appleDidNotReturn() {
		let asked = 0, returnCtx = null;
		try {
			asked = Number(sessionStorage.getItem(APPLE_SIGNIN_MARK_KEY));
			if (!asked) return false;
			returnCtx = JSON.parse(sessionStorage.getItem(APPLE_SIGNIN_RETURN_KEY) || 'null');
			sessionStorage.removeItem(APPLE_SIGNIN_MARK_KEY);
			sessionStorage.removeItem(APPLE_SIGNIN_RETURN_KEY);
		} catch (_) { return false; }
		if (Date.now() - asked >= 3600000 || returnCtx?.step === 'status') return false;
		const self = ensureShell();
		showSurface('empty');
		showSendStep('signin');
		setComposeAlert(self.sendAlert, runtime().appleUnfinishedLine([['send-microsoft-signin', 'Microsoft'], ['send-cloudflare-signin', 'Cloudflare'], ['send-dropbox-signin', 'Dropbox']]
			.filter(([action]) => self.sendPanel.querySelector('[data-action="' + action + '"]')?.disabled === false).map(([, name]) => name)));
		return true;
	}
	async function senderSignedIn() {
		const [cf, apple, microsoft, dropbox] = await Promise.all([resolveCloudflareTarget(), resolveICloudTarget(), MICROSOFT_SENDING ? resolveOneDriveTarget() : null, resolveDropboxTarget()]);
		return Boolean((cf?.endpoint && cf?.accessToken) || (apple?.apiToken && apple?.webAuthToken) || microsoft?.accessToken || dropbox?.accessToken);
	}
	async function openSendFlow() {
		const self = ensureShell();
		showSendStep(await senderSignedIn().catch(() => false) ? 'source' : 'signin');
		return self;
	}
	function loadOwnAppleSession() {
		if (ownAppleSession) {
			if (Number(ownAppleSession.expiresAt) > Date.now()) return ownAppleSession;
			ownAppleSession = null;
		}
		try {
			const raw = localStorage.getItem(APPLE_AUTH_STORAGE_KEY);
			if (!raw) return null;
			const parsed = JSON.parse(raw);
			if (!parsed?.webAuthToken || !parsed?.apiToken || !parsed?.containerId || Number(parsed.expiresAt) <= Date.now()) {
				localStorage.removeItem(APPLE_AUTH_STORAGE_KEY);
				return null;
			}
			ownAppleSession = parsed;
			return ownAppleSession;
		} catch (_) {
			return null;
		}
	}

	function saveOwnAppleSession(next) {
		ownAppleSession = next;
		try {
			if (!next) localStorage.removeItem(APPLE_AUTH_STORAGE_KEY);
			else localStorage.setItem(APPLE_AUTH_STORAGE_KEY, JSON.stringify(next));
		} catch (_) {}
	}

	function readOwnAppleTarget() {
		const cur = loadOwnAppleSession();
		if (!cur) return null;
		return {
			__ownSigningApple: true,
			provider: 'icloud',
			containerId: cur.containerId,
			apiToken: cur.apiToken,
			environment: cur.environment || 'production',
			get webAuthToken() { return ownAppleSession?.webAuthToken || cur.webAuthToken; },
			userRecordName: cur.userRecordName || '',
			async rotateWebAuthToken(nextToken) {
				if (!nextToken || typeof nextToken !== 'string') return;
				const base = loadOwnAppleSession() || cur;
				saveOwnAppleSession({
					...base,
					webAuthToken: nextToken,
					expiresAt: Date.now() + 14 * 24 * 60 * 60 * 1000,
				});
			},
		};
	}

	async function startAppleSigningSignIn(returnContext = {step: 'source', hash: ''}) {
		if (windowsAppleSignIn()) { await windowsAppleSignIn()(); return true; }
		const existing = await resolveICloudTarget().catch(() => null);
		if (existing?.apiToken && existing?.webAuthToken) return true;
		const started = await runtime().beginAppleSigningAuth();
		await keepDocument();
		sessionStorage.setItem(APPLE_SIGNIN_MARK_KEY, String(Date.now()));
		try { sessionStorage.setItem(APPLE_SIGNIN_RETURN_KEY, JSON.stringify(returnContext)); } catch (_) {}
		location.assign(started.url);
		return false;
	}

	function readBirthAppleRedirect() {
		const birth = globalThis.RapierReturnAtBirth;
		const search = String(birth ? birth.search : (location.search || ''));
		const hash = String(birth ? birth.hash : (location.hash || ''));
		const combined = (search ? search.replace(/^\?/, '') : '') + (hash ? (search ? '&' : '') + hash.replace(/^#/, '') : '');
		if (!/(?:^|&)(?:ckSession|ckWebAuthToken|ckError)=/.test(combined)) return null;
		if (!birth) {
			try {
				const kept = search.replace(/^\?/, '').split('&').filter(part => part && !/^(?:ckSession|ckWebAuthToken|ckError)=/.test(part)).join('&');
				history.replaceState(history.state, '', location.pathname + (kept ? '?' + kept : ''));
			} catch (_) {}
		}
		return '?' + combined;
	}

	async function consumeAppleSigningReturn(rawRedirect) {
		let returnCtx = {step: 'source', hash: ''};
		try {
			sessionStorage.removeItem(APPLE_SIGNIN_MARK_KEY);
			const saved = sessionStorage.getItem(APPLE_SIGNIN_RETURN_KEY);
			sessionStorage.removeItem(APPLE_SIGNIN_RETURN_KEY);
			if (saved) returnCtx = JSON.parse(saved) || returnCtx;
		} catch (_) {}
		const self = ensureShell();
		self.p2PreferredProvider = 'icloud';
		if (returnCtx.step !== 'status') {
			showSurface('empty');
			showSendStep('signin');
		}
		try {
			const session = await runtime().completeAppleSigningAuth(rawRedirect);
			saveOwnAppleSession(session);
			if (returnCtx.step === 'status' && returnCtx.hash) {
				try { history.replaceState(history.state, '', location.pathname + location.search + returnCtx.hash); } catch (_) {}
				await openFromLocationHash(returnCtx.hash);
				return true;
			}
			showSurface('empty');
			await afterSenderSignIn();
			return true;
		} catch (err) {
			const words = _rapierErrorWords(err, 'Could not sign in with Apple.');
			if (returnCtx.step === 'status' && returnCtx.hash) {
				try { history.replaceState(history.state, '', location.pathname + location.search + returnCtx.hash); } catch (_) {}
				await openFromLocationHash(returnCtx.hash);
				self.statusAlert.textContent = words;
				self.statusAlert.hidden = false;
				return false;
			}
			showSurface('empty');
			showSendStep('signin');
			showToast(words);
			return false;
		}
	}

	async function handleSendSignIn(provider) {
		const self = ensureShell();
		self.p2PreferredProvider = provider;
		const done = async () => { if (await senderSignedIn().catch(() => false)) await afterSenderSignIn(); };
		if (provider === 'icloud') {
			if (globalThis.__rapierSignatureICloudTarget) { await done(); return; }
			if (windowsAppleSignIn()) { try { await windowsAppleSignIn()(); } catch (_) {} await done(); return; }
			try {
				if (await startAppleSigningSignIn({step: 'source', hash: ''})) await done();
			} catch (err) {
				showToast(_rapierErrorWords(err, 'Could not sign in with Apple.'));
			}
			return;
		}
		if (provider === 'onedrive' && globalThis.__rapierSignatureOneDriveTarget) { await done(); return; }
		if (provider === 'cloudflare' && globalThis.__rapierSignatureCloudflareTarget) { await done(); return; }
		if (provider === 'dropbox' && globalThis.__rapierSignatureDropboxTarget) { await done(); return; }
		await openSyncOverlayAndWait({provider}, done);
		await done();
	}

	async function resolveDropboxTarget() {
		if (globalThis.__rapierSignatureDropboxTarget) {
			return typeof globalThis.__rapierSignatureDropboxTarget === 'function'
				? await globalThis.__rapierSignatureDropboxTarget()
				: globalThis.__rapierSignatureDropboxTarget;
		}
		if (!globalThis._rapierDropboxShown?.()) return null;
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			await _rapierPartReady('notes', 'Sync');
		}
		return typeof _rapierNotesSyncUi?.dropboxSignatureTarget === 'function' ? await _rapierNotesSyncUi.dropboxSignatureTarget() : null;
	}
	async function resolveDropboxShare(ask) {
		if (globalThis.__rapierSignatureDropboxShare) {
			return typeof globalThis.__rapierSignatureDropboxShare === 'function'
				? await globalThis.__rapierSignatureDropboxShare({ask})
				: globalThis.__rapierSignatureDropboxShare;
		}
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			await _rapierPartReady('notes', 'Sync');
		}
		return typeof _rapierNotesSyncUi?.dropboxShareToken === 'function' ? await _rapierNotesSyncUi.dropboxShareToken({ask}) : null;
	}
	const OWN_STORAGE = Object.freeze({
		onedrive: Object.freeze({folder: 'OneDrive', target: () => resolveOneDriveTarget(), share: ask => resolveOneDriveShare(ask), send: 'sendMicrosoftSigningLink', read: 'readMicrosoftClientDocument', words: 'MICROSOFT_SIGNING_WORDS', ttl: 'MAX_MICROSOFT_TTL_SECONDS'}),
		dropbox: Object.freeze({folder: 'Dropbox', target: () => resolveDropboxTarget(), share: ask => resolveDropboxShare(ask), send: 'sendDropboxSigningLink', read: 'readDropboxClientDocument', words: 'DROPBOX_SIGNING_WORDS', ttl: 'MAX_DROPBOX_TTL_SECONDS'}),
	});

	async function resolveCloudflareTarget() {
		if (globalThis.__rapierSignatureCloudflareTarget) {
			return typeof globalThis.__rapierSignatureCloudflareTarget === 'function'
				? await globalThis.__rapierSignatureCloudflareTarget()
				: globalThis.__rapierSignatureCloudflareTarget;
		}
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			await _rapierPartReady('notes', 'Sync');
		}
		if (typeof _rapierNotesSyncUi?.cloudflareSignatureTarget === 'function') {
			return await _rapierNotesSyncUi.cloudflareSignatureTarget();
		}
		return null;
	}

	async function resolveICloudTarget() {
		if (globalThis.__rapierSignatureICloudTarget) {
			return typeof globalThis.__rapierSignatureICloudTarget === 'function'
				? await globalThis.__rapierSignatureICloudTarget()
				: globalThis.__rapierSignatureICloudTarget;
		}
		if (windowsAppleTarget()) {
			const nativeTarget = await windowsAppleTarget()();
			if (nativeTarget?.apiToken && nativeTarget?.webAuthToken) return nativeTarget;
		}
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function' &&
				(typeof _rapierPartAvailable !== 'function' || _rapierPartAvailable('notes'))) {
			await _rapierPartReady('notes', 'Sync').catch(() => false);
		}
		if (typeof _rapierNotesSyncUi?.icloudSignatureTarget === 'function') {
			const syncTarget = await _rapierNotesSyncUi.icloudSignatureTarget();
			if (syncTarget?.apiToken && syncTarget?.webAuthToken) return syncTarget;
		}
		return readOwnAppleTarget();
	}

	async function resolveOneDriveTarget() {
		if (globalThis.__rapierSignatureOneDriveTarget) {
			return typeof globalThis.__rapierSignatureOneDriveTarget === 'function'
				? await globalThis.__rapierSignatureOneDriveTarget()
				: globalThis.__rapierSignatureOneDriveTarget;
		}
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			await _rapierPartReady('notes', 'Sync');
		}
		if (typeof _rapierNotesSyncUi?.onedriveSignatureTarget === 'function') {
			return await _rapierNotesSyncUi.onedriveSignatureTarget();
		}
		return null;
	}

	async function resolveOneDriveShare(ask) {
		if (globalThis.__rapierSignatureOneDriveShare) {
			return typeof globalThis.__rapierSignatureOneDriveShare === 'function'
				? await globalThis.__rapierSignatureOneDriveShare({ask})
				: globalThis.__rapierSignatureOneDriveShare;
		}
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			await _rapierPartReady('notes', 'Sync');
		}
		return typeof _rapierNotesSyncUi?.onedriveShareToken === 'function' ? await _rapierNotesSyncUi.onedriveShareToken({ask}) : null;
	}

	function applyPathwayTwoProviderUi(provider) {
		if (!view) return;
		const signedIn = provider === 'cloudflare' || provider === 'icloud' || Boolean(OWN_STORAGE[provider]);
		const isStore = provider === 'icloud' || Boolean(OWN_STORAGE[provider]);
		view.p2Provider = provider;
		view.p2SignInBtn.hidden = signedIn;
		view.p2AppleSignInBtn.hidden = signedIn;
		view.p2AuthedWrap.hidden = !signedIn;
		view.p2ApplePrivacy.hidden = !isStore;
		view.p2ApplePrivacy.textContent = 'Your file stays in your ' + (OWN_STORAGE[provider]?.folder || 'iCloud') + '.';
	}

	async function refreshPathwayTwoAuthState() {
		if (!view || view.flow !== 'pathway2') return;
		const [cfTarget, appleTarget, msTarget, dbxTarget] = await Promise.all([resolveCloudflareTarget(), resolveICloudTarget(), resolveOneDriveTarget(), resolveDropboxTarget()]);
		view.p2Target = cfTarget;
		view.p2AppleTarget = appleTarget;
		view.p2MicrosoftTarget = msTarget;
		view.p2DropboxTarget = dbxTarget;
		const cfOk = Boolean(cfTarget?.endpoint && cfTarget?.accessToken);
		const appleOk = Boolean(appleTarget?.apiToken && appleTarget?.webAuthToken);
		const msOk = Boolean(msTarget?.accessToken);
		const dbxOk = Boolean(dbxTarget?.accessToken);
		let provider = null;
		if (view.p2PreferredProvider === 'icloud' && appleOk) provider = 'icloud';
		else if (view.p2PreferredProvider === 'onedrive' && msOk) provider = 'onedrive';
		else if (view.p2PreferredProvider === 'dropbox' && dbxOk) provider = 'dropbox';
		else if (view.p2PreferredProvider === 'cloudflare' && cfOk) provider = 'cloudflare';
		else if (appleOk) provider = 'icloud';
		else if (msOk) provider = 'onedrive';
		else if (dbxOk) provider = 'dropbox';
		else if (cfOk) provider = 'cloudflare';
		applyPathwayTwoProviderUi(provider);
		void keepSigningLinksOnWindows();
	}

	async function openSyncOverlayAndWait(openOpts, onClose) {
		if (typeof _rapierNotesSyncUi === 'undefined' && typeof _rapierPartReady === 'function') {
			const ok = await _rapierPartReady('notes', 'Sync');
			if (!ok) return;
		}
		if (typeof _rapierNotesSyncUi?.open === 'function') {
			_rapierNotesSyncUi.open(openOpts);
			const overlay = document.getElementById('notes-sync-overlay');
			if (overlay) {
				const obs = new MutationObserver(() => {
					if (!overlay.classList.contains('open')) {
						obs.disconnect();
						void onClose();
					}
				});
				obs.observe(overlay, {attributes: true, attributeFilter: ['class', 'inert']});
			}
		}
	}

	async function handlePathwayTwoSignIn(provider = 'cloudflare') {
		if (view) view.p2PreferredProvider = provider;
		if (provider === 'icloud') {
			if (globalThis.__rapierSignatureICloudTarget) {
				await refreshPathwayTwoAuthState();
				return;
			}
			try {
				if (await startAppleSigningSignIn({step: 'source', hash: ''})) await refreshPathwayTwoAuthState();
			} catch (err) {
				if (view?.p2Alert) setComposeAlert(view.p2Alert, _rapierErrorWords(err, 'Could not sign in with Apple.'));
			}
			return;
		}
		if (provider === 'onedrive' && globalThis.__rapierSignatureOneDriveTarget) {
			await refreshPathwayTwoAuthState();
			return;
		}
		if (provider === 'cloudflare' && globalThis.__rapierSignatureCloudflareTarget) {
			await refreshPathwayTwoAuthState();
			return;
		}
		await openSyncOverlayAndWait(
			{provider},
			refreshPathwayTwoAuthState,
		);
		await refreshPathwayTwoAuthState();
	}

	function senderStore(provider) {
		if (provider === 'icloud') return {name: 'Apple', signInText: 'Sign in with Apple', target: resolveICloudTarget, ok: t => Boolean(t?.apiToken && t?.webAuthToken),
			signInBtn: self => self.statusAppleSignInBtn, saved: rt => rt.APPLE_SIGNING_WORDS.savedToICloud, auth: rt => rt.APPLE_SIGNING_WORDS.authRequired,
			pickup: 'checkAndPickupAppleSignature', remove: 'deleteAppleSigningLink'};
		if (provider === 'onedrive') return {name: 'Microsoft', signInText: 'Sign in with Microsoft', target: resolveOneDriveTarget, ok: t => Boolean(t?.accessToken),
			signInBtn: self => self.statusMicrosoftSignInBtn, saved: rt => rt.MICROSOFT_SIGNING_WORDS.savedToOneDrive, auth: rt => rt.MICROSOFT_SIGNING_WORDS.authRequired,
			pickup: 'checkAndPickupMicrosoftSignature', remove: 'deleteMicrosoftSigningLink'};
		if (provider === 'dropbox') return {name: 'Dropbox', signInText: 'Sign in with Dropbox', target: resolveDropboxTarget, ok: t => Boolean(t?.accessToken),
			signInBtn: self => self.statusDropboxSignInBtn, saved: rt => rt.DROPBOX_SIGNING_WORDS.savedToDropbox, auth: rt => rt.DROPBOX_SIGNING_WORDS.authRequired,
			pickup: 'checkAndPickupDropboxSignature', remove: 'deleteDropboxSigningLink'};
		return null;
	}
	async function handleStatusSignIn(provider) {
		const globalTarget = provider === 'onedrive' ? globalThis.__rapierSignatureOneDriveTarget : provider === 'dropbox' ? globalThis.__rapierSignatureDropboxTarget : globalThis.__rapierSignatureICloudTarget;
		if (globalTarget) { await refreshStatusLink(); return; }
		if (provider === 'icloud' && windowsAppleSignIn()) { try { await windowsAppleSignIn()(); } catch (_) {} await refreshStatusLink(); return; }
		await openSyncOverlayAndWait({provider}, refreshStatusLink);
		await refreshStatusLink();
	}
	async function handleStatusAppleSignIn() {
		if (globalThis.__rapierSignatureICloudTarget) {
			await refreshStatusLink();
			return;
		}
		if (windowsAppleSignIn()) {
			try { await windowsAppleSignIn()(); } catch (_) {}
			await refreshStatusLink();
			return;
		}
		try {
			if (await startAppleSigningSignIn({step: 'status', hash: String(location.hash || '')})) await refreshStatusLink();
		} catch (err) {
			const self = ensureShell();
			self.statusAlert.textContent = _rapierErrorWords(err, 'Could not sign in with Apple.');
			self.statusAlert.hidden = false;
		}
	}

	const placeless = async text => typeof _rapierSourceWithoutPlace === 'function' ? _rapierSourceWithoutPlace(text, {docKind: 'markdown'}) : text;
	async function placelessBytes(bytes) {
		const text = new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes), clean = await placeless(text);
		return clean === text ? bytes : encoder.encode(clean);
	}
	async function signingPayload(self) {
		const rt = runtime();
		const pageLike = isPageMode(self.mode);
		const kind = self.fromCompose
			? 'markdown'
			: (self.docKind || rt.classifySignatureFormat(pageLike ? self.pdfName : self.docName) || 'pdf');
		const filename = pageLike
			? (self.pdfName || rt.defaultFilenameForKind(kind))
			: (self.docName || rt.defaultFilenameForKind(kind));
		const bytes = self.fromCompose || !self.rawBytes
			? (pageLike
				? self.pdfBytes
				: encoder.encode(await rt.compactMarkdownForLink(await placeless(await syncCurrentMarkdownBoxes(self.markdown)), self.boxes)))
			: kind === 'markdown' ? await placelessBytes(rt.markdownBytesForLink(self.rawBytes)) : self.rawBytes;
		const boxes = pageLike
			? self.boxes.map(b => ({
				id: b.id,
				label: b.label || '',
				pageIndex: b.pageIndex ?? 0,
				x: b.xPt,
				y: b.yPt,
				width: b.wPt,
				height: b.hPt,
				viewW: b.viewW,
				viewH: b.viewH,
				...(kind === 'pdf' ? {namePlaces: namePlacesFor(b)} : {}),
			}))
			: self.boxes.map(b => ({
				id: b.id,
				label: b.label || '',
				viewW: b.viewW,
				viewH: b.viewH,
				widthPct: b.widthPct ?? 60,
				offsetPct: b.offsetPct ?? 0,
			}));
		return {kind, filename, bytes, boxes};
	}

	async function handleMakePathwayTwoLink() {
		const self = ensureShell();
		const rt = runtime();
		setComposeAlert(self.p2Alert, '');
		self.p2Links.clear();
		await refreshPathwayTwoAuthState();

		if (self.p2Provider === 'icloud' || OWN_STORAGE[self.p2Provider]) {
			const own = OWN_STORAGE[self.p2Provider], isMs = Boolean(own);
			const appleTarget = own ? (self.p2Provider === 'dropbox' ? self.p2DropboxTarget : self.p2MicrosoftTarget) : self.p2AppleTarget;
			if (isMs ? !appleTarget?.accessToken : (!appleTarget?.apiToken || !appleTarget?.webAuthToken)) {
				await refreshPathwayTwoAuthState();
				return;
			}
			let shareToken = '';
			if (isMs) {
				const got = await own.share(true);
				if (!got?.accessToken) {
					setComposeAlert(self.p2Alert, got?.blocked ? 'Allow pop-ups for this page, then press the button again to approve sharing.' : rt[own.words].shareNeeded);
					return;
				}
				shareToken = got.accessToken;
			}
			self.p2MakeBtn.disabled = true;
			try {
				const {kind, filename, bytes: payloadBytes, boxes: serializedBoxes} = await signingPayload(self);
				const ttlSeconds = own ? rt[own.ttl] : rt.MAX_APPLE_TTL_SECONDS;
				const out = await (own ? rt[own.send] : rt.sendAppleSigningLink)({
					target: appleTarget,
					...(isMs ? {shareToken} : {}),
					kind,
					filename,
					bytes: payloadBytes,
					boxes: serializedBoxes,
					ttlSeconds,
					signerName: rt.cleanSignerName(self.p2NameInput.value),
					baseUrl: currentSignaturePageUrl(),
					...linkReach(isMs ? 'onedrive' : 'icloud'),
				});
				self.p2Links.setLinks(out.clientLink, out.statusLink);
				void rt.handSigningLinkToApps?.({id: out.id, provider: own ? self.p2Provider : 'icloud', senderToken: out.senderToken, filename, expiresAt: out.expiresAt});
			} catch (err) {
				if (!isMs && appleTarget?.__ownSigningApple && err?.code === 'auth') {
					saveOwnAppleSession(null);
					await refreshPathwayTwoAuthState();
				} else if (!isMs && windowsAppleSignIn() && err?.code === 'auth') applyPathwayTwoProviderUi(null);
				setComposeAlert(self.p2Alert, told(err?.message) || (own ? 'Could not make the signing link in your ' + own.folder + '.' : 'Could not publish locked signing copy to iCloud.'));
			} finally {
				self.p2MakeBtn.disabled = false;
			}
			return;
		}

		const target = self.p2Target;
		if (!target?.endpoint || !target?.accessToken) {
			await refreshPathwayTwoAuthState();
			return;
		}
		self.p2MakeBtn.disabled = true;
		try {
			const workerOrigin = new URL(target.endpoint).origin;
			const {kind, filename, bytes: payloadBytes, boxes: serializedBoxes} = await signingPayload(self);
			const links = await rt.makePathwayTwoLinks({workerOrigin, filename, signerName: rt.cleanSignerName(self.p2NameInput.value)});
			const docSha = await rt.sha256Hex(payloadBytes);
			const encBytes = await rt.encryptPathwayTwoDocument({
				key: links.key,
				id: links.id,
				kind,
				filename,
				bytes: payloadBytes,
				boxes: serializedBoxes,
				documentSha256: docSha,
			});
			const ttlSeconds = rt.SIGNATURE_EXPIRY_SECONDS.week;
			const metaHeader = rt.toBase64Url(encoder.encode(JSON.stringify({
				senderHash: links.senderHash,
				ttlSeconds,
			})));
			const res = await workerFetch(`${workerOrigin}/signature/s/${links.id}`, {
				method: 'PUT',
				headers: {
					Authorization: `Bearer ${target.accessToken}`,
					'Content-Type': 'application/octet-stream',
					'X-Rapier-Meta': metaHeader,
				},
				body: encBytes,
			});
			if (res.status === 429) {
				setComposeAlert(self.p2Alert, rt.SIGNATURE_DAILY_LIMIT_WORDS);
				return;
			}
			const outJson = await res.json().catch(() => ({}));
			if (!res.ok) {
				setComposeAlert(self.p2Alert, outJson?.error === 'sign_in_required' ? 'Sign in with Cloudflare again.' : 'Could not upload encrypted file.');
				return;
			}
			if (typeof rt.recordCloudflareSentLink === 'function') {
				const expiresAt = Number(outJson?.expiresAt) || (Date.now() + ttlSeconds * 1000);
				await rt.recordCloudflareSentLink({
					target,
					id: links.id,
					key: links.key,
					senderToken: links.senderToken,
					workerOrigin,
					kind,
					filename,
					expiresAt,
					fetch: workerFetch,
				}).catch(() => {});
			}
			self.p2Links.setLinks(links.clientLink, links.statusLink);
			void rt.handSigningLinkToApps?.({id: links.id, provider: 'cloudflare', workerOrigin, senderToken: links.senderToken, filename, expiresAt: Number(outJson?.expiresAt) || (Date.now() + ttlSeconds * 1000)});
		} catch (_) {
			setComposeAlert(self.p2Alert, 'Could not reach your Cloudflare Worker.');
		} finally {
			self.p2MakeBtn.disabled = false;
		}
	}

	function renderSignedMark(summary) {
		if (!view) return;
		const waiting = Array.isArray(summary?.waiting) ? summary.waiting : [];
		const count = Number(summary?.waitingCount ?? waiting.length) || 0;
		const unseen = Number(summary?.unseenCount ?? waiting.filter(l => !l.seenAt).length) || 0;
		view.cfWaiting = waiting;
		view.signedMarkBtn.hidden = count <= 0;
		view.signedMarkBtn.textContent = count > 0 ? count + ' SIGNED' : '';
		view.signedMarkBtn.dataset.active = unseen > 0 ? 'true' : 'false';
		view.headAside.hidden = !view.themeEl && view.signedMarkBtn.hidden;
	}

	async function keepSigningLinksOnWindows() {
		const keep = globalThis.RapierPlatform?.host?.keepSigningLinks;
		const rt = runtime();
		if (typeof keep !== 'function' || typeof rt?.handPendingToHost !== 'function') return null;
		try {
			const [cloudflare, icloud, onedrive, dropbox] = await Promise.all([resolveCloudflareTarget(), resolveICloudTarget(), resolveOneDriveTarget(), resolveDropboxTarget()].map(task => task.catch(() => null)));
			return await rt.handPendingToHost({
				targets: {
					cloudflare: cloudflare?.endpoint && cloudflare?.accessToken ? cloudflare : null,
					icloud: icloud?.apiToken && icloud?.webAuthToken ? icloud : null,
					onedrive: onedrive?.accessToken ? onedrive : null,
					dropbox: dropbox?.accessToken ? dropbox : null,
				},
				lists: {
					icloud: options => rt.listApplePendingLinks({...options, ...linkReach('icloud')}),
					onedrive: rt.listMicrosoftPendingLinks,
					dropbox: rt.listDropboxPendingLinks,
					cloudflare: options => rt.listCloudflarePendingLinks({...options, fetch: workerFetch}),
				},
				keep,
				fetch: globalThis.fetch.bind(globalThis),
			});
		} catch (_) {
			return null;
		}
	}

	async function refreshCloudflareSignedCopies() {
		const self = ensureShell();
		if (self.flow === 'client-link' || self.flow === 'client-done') return null;
		if (self.cfSyncing) return self.cfSyncing;
		const rt = runtime();
		if (typeof rt?.syncCloudflareSignedCopies !== 'function') return null;
		const run = (async () => {
			try {
				const target = await resolveCloudflareTarget();
				if (!target?.endpoint || !target?.accessToken) {
					renderSignedMark(null);
					return null;
				}
				const out = await rt.syncCloudflareSignedCopies({target, fetch: workerFetch});
				renderSignedMark(out);
				return out;
			} catch (_) {
				return null;
			}
		})().finally(() => {
			if (self.cfSyncing === run) self.cfSyncing = null;
		});
		self.cfSyncing = run;
		return run;
	}

	async function openCloudflareSignedInbox(preferredId = '') {
		const self = ensureShell();
		const rt = runtime();
		const target = await resolveCloudflareTarget();
		if (!target?.endpoint || !target?.accessToken) return false;
		if (!self.cfWaiting.length) await refreshCloudflareSignedCopies();
		const entry = (preferredId && self.cfWaiting.find(x => x.id === preferredId)) ||
			self.cfWaiting.find(x => !x.seenAt) ||
			self.cfWaiting[0];
		if (!entry) return false;

		showSurface('status', 'cloudflare-inbox');
		offerSendOn(null);
		self.linkSession = {pathway: 2, provider: 'cloudflare', role: 'inbox', id: entry.id};
		self.statusAlert.hidden = true;
		self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;
		self.statusRefreshBtn.hidden = true;

		const loaded = await rt.readCloudflareSignedCopy({target, id: entry.id, fetch: workerFetch});
		if (!loaded) {
			self.statusState.textContent = 'Expired';
			setStatusNote('This signed copy is no longer in your Cloudflare.');
			self.statusTime.hidden = true;
			self.statusDownloadBtn.hidden = true;
			self.statusDeleteBtn.hidden = true;
			await refreshCloudflareSignedCopies();
			return false;
		}
		const seenSummary = await rt.markCloudflareSignedCopySeen({target, id: entry.id, fetch: workerFetch}).catch(() => null);
		if (seenSummary) renderSignedMark(seenSummary);

		self.lastSavedPdf = {name: loaded.filename, bytes: loaded.signedBytes || loaded.signedPdfBytes, kind: loaded.kind || ''};
		self.statusState.textContent = 'Signed';
		self.statusTime.textContent = formatSignedTimestamp(loaded.signedAt);
		self.statusTime.dataset.signedAt = loaded.signedAt || '';
		self.statusTime.hidden = !loaded.signedAt;
		setStatusNote(rt.CLOUDFLARE_SIGNING_WORDS.savedToCloudflare);
		offerSendOn(loaded.openBoxes);
		self.statusDownloadBtn.hidden = false;
		self.statusDeleteBtn.hidden = false;
		return true;
	}

	async function openChosen(file, options) {
		try { await intakeFile(file, options); }
		catch (error) { if (error?.name !== 'AbortError') showToast("Couldn't open this document.", 'error', null, error); }
	}

	async function intakeFile(file, {pathwayTwo = false, flow: explicitFlow = null, presetBoxes = null} = {}) {
		if (view) view.fromCompose = false;
		const rt = runtime();
		const name = String(file.name || 'document');
		const lower = name.toLowerCase();
		const type = String(file.type || '').toLowerCase().split(';')[0].trim();
		const flow = explicitFlow || (pathwayTwo ? 'pathway2' : 'none');
		const rawBytes = new Uint8Array(await file.arrayBuffer());
		const kind = rt.classifySignatureFormat(name, type);

		if (kind === 'pdf') {
			await openPdf(rawBytes, name, {flow, presetBoxes});
			return;
		}
		if (flow !== 'sign-own' && kind) {
			if (kind === 'ora') {
				await openOra(rawBytes, name, {flow});
				return;
			}
			if (kind === 'markdown') {
				if (flow === 'none' && typeof RapierTextCodec !== 'undefined' && typeof RapierTextCodec.readDocumentRecord === 'function' && typeof rapierOpenPlatformPayload === 'function') {
					const rec = await RapierTextCodec.readDocumentRecord(file, {});
					const txt = rec.text.charCodeAt(0) === 0xFEFF ? rec.text.slice(1) : rec.text;
					await rapierOpenPlatformPayload({
						text: txt,
						name,
						admittedBytes: rec.bytes,
						bom: rec.bom,
						encoding: rec.encoding,
					});
					await openMarkdown({rawBytes, filename: name, autoDetected: true, flow});
					return;
				}
				const decoded = new TextDecoder('utf-8', {fatal: false}).decode(rawBytes);
				await openMarkdown({markdown: decoded, rawBytes, filename: name, autoDetected: true, flow});
				return;
			}
			await openStructuredDocument(rawBytes, name, {kind, flow});
			return;
		}

		const openConvertedForOwn = async (markdownText, charts) => {
			let md = String(markdownText || '');
			const found = rt.findMarkdownSignatureBoxes(md);
			if (!found.length) {
				const candidates = rt.detectMarkdownSignatures(md);
				if (candidates.length) md = await rt.applyDetectedMarkdownBoxes(md, candidates);
			}
			await openAsPdf(md, name, 'sign-own', charts);
		};
		const importKind = typeof _rapierImportKind === 'function' ? _rapierImportKind(lower, type) : null;
		if (importKind === 'textpack' || importKind === 'ora') {
			if (typeof _rapierReadImportedDocument !== 'function' && typeof _rapierPartReady === 'function') {
				await _rapierPartReady('convert', 'Document converter');
			}
			if (typeof _rapierReadImportedDocument === 'function') {
				const imported = await _rapierReadImportedDocument(file, name, {quiet: true, original: true});
				if (imported?.text) {
					await openConvertedForOwn(imported.text);
					return;
				}
			}
		}
		if (kind && kind !== 'markdown') {
			const inspected = await rt.inspectSignatureDocument({kind, filename: name, bytes: rawBytes});
			await openConvertedForOwn(await rt.stageMarkdown(inspected), inspected.charts);
			tellOfPaper(inspected);
			return;
		}
		const decoded = new TextDecoder('utf-8', {fatal: false}).decode(rawBytes);
		await openConvertedForOwn(decoded);
	}

	function appendInlineMarkdown(parent, raw, sources = null) {
		const text = String(raw || '');
		if (sources) {
			const parts = runtime().splitPictures(text, sources);
			for (const part of parts) if (typeof part === 'string') appendInlineMarkdown(parent, part); else {
				const node = pictureNode(part);
				if (parts.length > 1) node.style.display = 'inline-block';
				parent.append(node);
			}
			return;
		}
		for (const run of runtime().inlineRuns(runtime().asWritten(text, runtime().withoutLook))) {
			let node = document.createTextNode(run.text);
			for (const [on, tag] of [[run.code, 'code'], [run.strike, 's'], [run.italic, 'em'], [run.bold, 'strong']]) if (on) { const around = make(tag); around.append(node); node = around; }
			parent.append(node);
		}
		parent.normalize();
	}

	function pictureNode(picture) {
		const key = JSON.stringify([picture.url, picture.alt, picture.title, picture.width, picture.px, picture.x, picture.align]);
		const name = () => Object.assign(make('span', '', runtime().pictureName(picture)), {picture: key, title: picture.title});
		if (!picture.kept) return name();
		const img = make('img', 'rapier-signature-doc-img');
		img.alt = picture.alt;
		img.title = picture.title || picture.alt;
		img.picture = key;
		if (picture.width) img.style.width = picture.width + '%';
		else if (picture.px) img.style.width = picture.px + 'px';
		if (picture.x) img.style.marginLeft = picture.x + '%';
		else if (picture.align === 'center' || picture.align === 'right') { img.style.marginLeft = 'auto'; if (picture.align === 'center') img.style.marginRight = 'auto'; }
		img.addEventListener('error', () => { const words = name(), own = (view.words || []).filter(word => word.node === img); img.replaceWith(words); for (const word of own) { word.node = words; word.range.selectNode(words); } });
		if (!/^data:image\/(?:jxl|svg)/i.test(picture.url) || !globalThis.RapierEmbeddedImages) img.src = picture.url;
		else RapierEmbeddedImages.portable('', picture.url).then(row => { img.src = row.url; }, () => img.dispatchEvent(new Event('error')));
		return img;
	}

	function plainJpeg(bytes) {
		for (let at = 2; at + 9 < bytes.length && bytes[at] === 0xff;) {
			const kind = bytes[at + 1], length = bytes[at + 2] << 8 | bytes[at + 3];
			if (kind === 0xe1 || kind === 0xe2 || kind === 0xee) return null;
			if (kind >= 0xc0 && kind <= 0xc2) return [1, 3].includes(bytes[at + 9]) ? {height: bytes[at + 5] << 8 | bytes[at + 6], width: bytes[at + 7] << 8 | bytes[at + 8], gray: bytes[at + 9] === 1} : null;
			at += 2 + length;
		}
		return null;
	}

	async function pictureForPdf(url) {
		const vector = /^data:image\/svg/i.test(url);
		if (vector || /^data:image\/jxl/i.test(url)) url = (await RapierEmbeddedImages.portable('', url)).url;
		const img = new Image();
		img.src = url;
		await img.decode();
		const shown = img.naturalWidth, bytes = /^data:image\/jpe?g;base64,/i.test(url) ? RapierImageAssets.decodeDataImage(url) : null, plain = bytes && plainJpeg(bytes);
		if (plain?.width === shown && plain.height === img.naturalHeight) return {...plain, shown, jpeg: bytes};
		const scale = (vector ? 2000 : Math.min(3000, Math.max(shown, img.naturalHeight))) / Math.max(shown, img.naturalHeight);
		const canvas = document.createElement('canvas'), width = canvas.width = Math.max(1, Math.round(shown * scale)), height = canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
		const context = canvas.getContext('2d', {willReadFrequently: true});
		context.drawImage(img, 0, 0, width, height);
		const {data} = context.getImageData(0, 0, width, height), rgb = new Uint8Array(width * height * 3), alpha = new Uint8Array(width * height);
		let clear = false;
		for (let at = 0, to = 0; at < alpha.length; at++) {
			rgb[to++] = data[at * 4]; rgb[to++] = data[at * 4 + 1]; rgb[to++] = data[at * 4 + 2];
			alpha[at] = data[at * 4 + 3];
			clear ||= alpha[at] < 255;
		}
		if (!clear && !vector && (bytes || alpha.length > 1.5e6)) return {width, height, shown, jpeg: new Uint8Array(await (await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.95))).arrayBuffer())};
		return {width, height, shown, rgb, alpha: clear ? alpha : null};
	}

	function holdSigned() {
		for (const box of view.boxes) box.held = Boolean(box.lost) || (view.flow === 'client-link' || view.flow === 'pathway2') && isBoxSigned(box);
	}

	function isBoxSigned(box) {
		return box.strokes.length > 0 || box.existingPaths.length > 0;
	}

	function isBoxTaken(box) {
		return Boolean(box.held) || isBoxSigned(box);
	}

	function setActiveBox(id, {scroll = false} = {}) {
		if (!view) return;
		view.activeId = id || '';
		for (const box of view.boxes) {
			const active = box.id === view.activeId;
			box.el.dataset.active = active ? 'true' : 'false';
			if (active && scroll) {
				const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
				try { box.el.scrollIntoView({behavior: reduced ? 'auto' : 'smooth', block: 'center'}); } catch (_) {}
			}
		}
	}

	function scrollBoxAbovePad(box) {
		if (!view || !box?.el) return;
		const stageRect = view.stage.getBoundingClientRect();
		const sheetRect = view.pad && !view.padWrap.hidden ? view.padSheet.getBoundingClientRect() : null;
		const availBottom = sheetRect && sheetRect.height > 0 ? Math.min(stageRect.bottom, sheetRect.top) : stageRect.bottom;
		const availHeight = Math.max(80, availBottom - stageRect.top);
		const targetY = stageRect.top + availHeight * 0.5;
		const boxRect = box.el.getBoundingClientRect();
		const dy = (boxRect.top + boxRect.height * 0.5) - targetY;
		if (Math.abs(dy) > 12) view.stage.scrollTop += dy;
		if (isStageMode(view.mode) && (view.pdfZoom || 1) > 1) {
			const targetX = stageRect.left + stageRect.width * 0.5;
			const dx = (boxRect.left + boxRect.width * 0.5) - targetX;
			if (Math.abs(dx) > 12) view.stage.scrollLeft += dx;
		}
	}
	function namePlacesFor(box) {
		const page = view.pdfPages[box.pageIndex ?? 0];
		if (!page) return null;
		const rect = item => ({x: item.xPt, y: item.yPt, width: item.wPt, height: item.hPt}), here = item => item !== box && (item.pageIndex ?? 0) === page.pageIndex;
		const typed = (view.textBoxes || []).filter(item => here(item) && String(item.text || '').trim());
		return runtime().namePlaces(rect(box), [...page.marks || [], ...view.boxes.filter(here).map(rect), ...typed.map(item => ({...rect(item), str: item.text}))], page.heightPt, page.widthPt);
	}

	function redrawBoxSvg(box) {
		const rt = runtime();
		const isPdf = isPageMode(view?.mode);
		if (isPdf) syncPdfBoxViewSize(box);
		while (box.svgEl.firstChild) box.svgEl.firstChild.remove();
		const svgH = isPdf ? box.viewH : Math.max(24, Math.round(box.viewH * 0.78));
		box.svgEl.setAttribute('viewBox', `0 0 ${box.viewW} ${svgH}`);
		box.svgEl.setAttribute('preserveAspectRatio', isPdf ? 'xMidYMid meet' : 'xMinYMax meet');
		for (const d of box.existingPaths) {
			box.svgEl.append(makeSvg('path', {d, fill: 'currentColor'}));
		}
		for (const stroke of box.strokes) {
			const d = rt.signingPenPath(stroke);
			if (d) box.svgEl.append(makeSvg('path', {d, fill: 'currentColor'}));
		}
		box.el.dataset.signed = isBoxTaken(box) ? 'true' : 'false';
		if (box.againEl) box.againEl.hidden = inkOf(box) !== box.came;
		updateBar();
	}

	async function checkLetters() {
		const self = view;
		if (!self) return;
		const signs = self.flow === 'client-link' || self.flow === 'sign-own', short = self.flow === 'client-link' && self.linkSession?.pathway === 1;
		const texts = signs && (short || self.docKind === 'pdf') ? [self.nameInput.value && runtime().signedBy(self.nameInput.value, runtime().pageLanguage()), ...(self.flow === 'sign-own' ? self.textBoxes || [] : []).map(item => item.text)] : [];
		const key = JSON.stringify([texts, short && self.linkSession.id, Boolean(pdfWritten(self))]);
		if (self.lettersKey === key) return;
		self.lettersKey = key;
		let boxed = [], pictures = false;
		try {
			boxed = (await runtime().lettersFor(texts)).boxed();
			const base = short ? await runtime().renderMarkdownBasePdf(self.linkSession.markdown) : pdfWritten(self);
			if (base) { boxed.push(...base.boxed); pictures = base.pictures; }
		} catch { if (self.lettersKey === key) self.lettersKey = ''; return; }
		if (self.lettersKey === key) { self.lettersNote.hidden = !boxed.length; self.picturesNote.hidden = !pictures; }
	}

	function updateBar() {
		if (!view) return;
		void checkLetters();
		const left = view.boxes.some(b => !isBoxTaken(b));
		if (view.flow === 'sign-own') {
			const hasEdits = view.boxes.some(isBoxSigned) ||
				(view.textBoxes || []).some(t => t.isFormField ? t.dirty : t.text.trim().length > 0);
			if (!left) {
				view.nextBtn.hidden = true;
				view.doneBtn.textContent = 'DONE';
				view.doneBtn.dataset.state = 'done';
			} else if (hasEdits) {
				view.nextBtn.hidden = false;
				view.doneBtn.textContent = 'DONE';
				view.doneBtn.dataset.state = 'done';
			} else {
				view.nextBtn.hidden = true;
				view.doneBtn.textContent = 'NEXT';
				view.doneBtn.dataset.state = 'next';
			}
			return;
		}
		const inEditor = view.flow === 'none' && view.mode === 'markdown', mine = (view.flow === 'client-link' || inEditor) && view.boxes.some(b => isBoxSigned(b) && (inEditor ? inkOf(b) !== b.came : !b.held));
		view.nextBtn.hidden = !(left && mine);
		view.doneBtn.textContent = left && !mine ? 'NEXT' : inEditor ? 'SIGN' : 'DONE';
		view.doneBtn.dataset.state = left && !mine ? 'next' : 'done';
	}

	function attachBoxWidget(box) {
		const el = make('div', 'rapier-signature-box');
		el.tabIndex = box.held ? -1 : 0;
		el.dataset.boxId = box.id;
		el.dataset.active = 'false';
		el.dataset.signed = isBoxTaken(box) ? 'true' : 'false';
		if (box.held) {
			el.dataset.held = 'true';
			el.setAttribute('role', 'img');
			el.setAttribute('aria-label', ['Signed', box.label, box.signer].filter(Boolean).join(': '));
		} else {
			el.setAttribute('role', 'button');
			el.setAttribute('aria-label', box.label ? `Sign: ${box.label}` : 'Sign');
		}

		const isPdf = isPageMode(view?.mode);
		if (!isPdf) {
			el.append(make('span', 'rapier-signature-cta', 'SIGN'));
			el.append(make('span', 'rapier-signature-rule'));
			const label = [box.label, box.held && box.signer, box.held && box.unconfirmed && (globalThis.RapierWords?.say('Not confirmed') ?? 'Not confirmed')].filter(Boolean).join(' \u00b7 ');
			if (label) el.append(make('span', 'rapier-signature-label', label));
		}
		const svgH = isPdf ? box.viewH : Math.max(24, Math.round(box.viewH * 0.78));
		const svgEl = makeSvg('svg', {
			class: 'rapier-signature-pad',
			viewBox: `0 0 ${box.viewW} ${svgH}`,
			preserveAspectRatio: isPdf ? 'xMidYMid meet' : 'xMinYMax meet',
		});
		el.append(svgEl);

		const moveGrip = make('div', 'rapier-signature-move');
		const resizeGrip = make('div', 'rapier-signature-resize');
		if (!box.held) el.append(moveGrip, resizeGrip);

		if (isPdf && view?.flow === 'sign-own') {
			const delBtn = make('button', 'rapier-signature-box-delete');
			delBtn.type = 'button';
			delBtn.tabIndex = -1;
			delBtn.setAttribute('aria-label', 'Delete signature');
			delBtn.append(makeCrossIcon());
			delBtn.addEventListener('pointerdown', event => {
				event.preventDefault();
				event.stopPropagation();
			});
			delBtn.addEventListener('click', event => {
				event.preventDefault();
				event.stopPropagation();
				deleteBox(box.id);
			});
			el.append(delBtn);
		}

		box.el = el;
		box.svgEl = svgEl;

		el.addEventListener('click', event => {
			if (event.target.closest('.rapier-signature-box-delete')) return;
			if (view && (performance.now() < view.pinchSwallowUntil || leftOver(event))) return;
			setActiveTextBox('');
			openPad(box, {scroll: true});
		});
		el.addEventListener('keydown', event => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault();
			openPad(box, {scroll: true});
		});

		wireMoveAndResize(box, moveGrip, resizeGrip);
		redrawBoxSvg(box);
		return el;
	}

	function openPad(boxOrId, {scroll = true} = {}) {
		if (!view || !view.open) return false;
		const box = typeof boxOrId === 'string' ? view.boxes.find(b => b.id === boxOrId) : boxOrId;
		if (!box || box.held) return false;
		setActiveBox(box.id, {scroll: false});
		const anew = box.unconfirmed && inkOf(box) === box.came, wasSigned = isBoxSigned(box) && !anew;
		const strokes = anew ? [] : box.rawPadStrokes?.length
			? cloneStrokes(box.rawPadStrokes)
			: box.strokes.length ? mapBoxStrokesToPad(box.strokes) : [];
		const existingPaths = !anew && !strokes.length && box.existingPaths.length ? box.existingPaths.slice() : [];
		view.pad = {box, strokes, existingPaths, live: null, wasSigned, kx: 48, ky: Math.round(PAD_H * 0.62), kbStroke: null};
		view.head.inert = true;
		view.stage.inert = true;
		view.doneWrap.inert = true;
		view.padWrap.hidden = false;
		view.root.dataset.pad = 'open';
		drawPad();
		if (scroll) scrollBoxAbovePad(box);
		requestAnimationFrame(() => { try { view.padSvg.focus({preventScroll: true}); } catch (_) {} });
		return true;
	}

	function closePad(restoreFocus = true) {
		if (!view || !view.pad) return;
		const closedBox = view.pad.box;
		view.pad = null;
		view.padWrap.hidden = true;
		view.head.inert = false;
		view.stage.inert = false;
		view.doneWrap.inert = false;
		delete view.root.dataset.pad;
		if (view.flow === 'sign-own' && closedBox?.freeSpot && !isBoxSigned(closedBox)) {
			deleteBox(closedBox.id);
			return;
		}
		setActiveBox('', {scroll: false});
		updateBar();
		if (restoreFocus && closedBox?.el?.isConnected) try { closedBox.el.focus({preventScroll: true}); } catch (_) {}
	}

	function drawPad() {
		const rt = runtime();
		const svg = view.padSvg, pad = view.pad;
		while (svg.firstChild) svg.firstChild.remove();
		svg.append(makeSvg('line', {x1: 16, y1: Math.round(PAD_H * 0.76), x2: PAD_W - 16, y2: Math.round(PAD_H * 0.76),
			stroke: 'currentColor', 'stroke-opacity': '0.22', 'stroke-width': '1'}));
		if (!pad) return;
		for (const d of pad.existingPaths) svg.append(makeSvg('path', {d, fill: 'currentColor'}));
		for (const stroke of [...pad.strokes, ...(pad.live ? [pad.live] : [])]) {
			const d = rt.signingPenPath(stroke);
			if (d) svg.append(makeSvg('path', {d, fill: 'currentColor'}));
		}
		const ink = pad.strokes.length > 0 || pad.existingPaths.length > 0;
		view.padUndo.disabled = !ink;
		view.padClear.disabled = !ink;
		view.padSign.disabled = !ink && !pad.wasSigned;
	}

	function wirePadDrawing(state) {
		const svg = state.padSvg;
		let drawingId = null;
		const point = event => {
			const r = svg.getBoundingClientRect();
			const k = Math.min(r.width / PAD_W, r.height / PAD_H) || 1;
			const ox = r.left + (r.width - PAD_W * k) / 2, oy = r.top + (r.height - PAD_H * k) / 2;
			const x = clamp((event.clientX - ox) / k, 0, PAD_W), y = clamp((event.clientY - oy) / k, 0, PAD_H);
			const t = Number.isFinite(event.timeStamp) ? Math.round(event.timeStamp * 10) / 10 : 0;
			return event.pointerType === 'pen' && event.pressure > 0 ? [x, y, t, event.pressure] : [x, y, t];
		};
		svg.addEventListener('pointerdown', event => {
			if (!state.pad || event.button > 0) return;
			event.preventDefault();
			drawingId = event.pointerId;
			try { svg.setPointerCapture(event.pointerId); } catch (_) {}
			state.pad.live = [point(event)];
			drawPad();
		});
		svg.addEventListener('pointermove', event => {
			if (drawingId !== event.pointerId || !state.pad?.live) return;
			event.preventDefault();
			const samples = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [event];
			for (const sample of samples.length ? samples : [event]) state.pad.live.push(point(sample));
			drawPad();
		});
		const end = event => {
			if (drawingId !== event.pointerId) return;
			try { svg.releasePointerCapture(event.pointerId); } catch (_) {}
			drawingId = null;
			const live = state.pad?.live;
			if (!live) return;
			if (live.length === 1) live.push([live[0][0] + 0.5, live[0][1] + 0.5, (live[0][2] || 0) + 12]);
			state.pad.strokes.push(live);
			state.pad.live = null;
			drawPad();
		};
		svg.addEventListener('pointerup', end);
		svg.addEventListener('pointercancel', end);
		svg.addEventListener('keydown', event => {
			const pad = state.pad;
			if (!pad) return;
			if (event.key === 'Enter') {
				event.preventDefault();
				if (!pad.strokes.length && !pad.existingPaths.length) {
					pad.strokes.push([[44, 98, 0], [82, 58, 24], [116, 102, 48], [156, 66, 72], [198, 96, 96], [248, 84, 120]]);
					drawPad();
				} else {
					placePad();
				}
			} else if (event.key === ' ') {
				event.preventDefault();
				if (pad.kbStroke) {
					pad.kbStroke = null;
				} else {
					pad.kbStroke = [[pad.kx, pad.ky, 0], [pad.kx + 1, pad.ky, 12]];
					pad.strokes.push(pad.kbStroke);
				}
				drawPad();
			} else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
				event.preventDefault();
				const step = event.shiftKey ? 24 : 12;
				if (!pad.kbStroke) {
					pad.kbStroke = [[pad.kx, pad.ky, 0]];
					pad.strokes.push(pad.kbStroke);
				}
				if (event.key === 'ArrowLeft') pad.kx = clamp(pad.kx - step, 12, PAD_W - 12);
				else if (event.key === 'ArrowRight') pad.kx = clamp(pad.kx + step, 12, PAD_W - 12);
				else if (event.key === 'ArrowUp') pad.ky = clamp(pad.ky - step, 12, PAD_H - 12);
				else if (event.key === 'ArrowDown') pad.ky = clamp(pad.ky + step, 12, PAD_H - 12);
				pad.kbStroke.push([pad.kx, pad.ky, pad.kbStroke.length * 16]);
				drawPad();
			}
		});
	}

	function keepOffTyped(box) {
		const page = view.pdfPages?.[box.pageIndex];
		if (!page || !Number.isFinite(box.yPt)) return false;
		let top = box.yPt;
		for (const typed of view.textBoxes) {
			const lines = typed.text.trim().split('\n'), wide = Math.min(typed.wPt, Math.max(...lines.map(line => line.length)) * typed.fontSizePt * 0.6);
			if (!lines[0] || typed.pageIndex !== box.pageIndex || typed.xPt > box.xPt + box.wPt || typed.xPt + wide < box.xPt) continue;
			const low = typed.yPt + (typed.hPt + typed.fontSizePt * (1.2 * lines.length - 0.3)) / 2;
			if (low > top && low < box.yPt + box.hPt - 14) top = low + 1;
		}
		if (top === box.yPt) return false;
		box.hPt -= top - box.yPt;
		box.yPt = top;
		syncPdfBoxViewSize(box);
		applyPdfBoxPosition(box, page);
		return true;
	}

	function placePad() {
		if (!view?.pad) return false;
		const {box, strokes, existingPaths, wasSigned} = view.pad;
		const hasInk = strokes.length > 0 || existingPaths.length > 0;
		if (!hasInk) {
			if (!wasSigned) return false;
			box.rawPadStrokes = null;
			[box.strokes, box.existingPaths] = box.unconfirmed ? JSON.parse(box.came) : [[], []];
			box.signedAt = null;
			closePad();
			redrawBoxSvg(box);
			return true;
		}
		if (strokes.length) {
			box.rawPadStrokes = cloneStrokes(strokes);
			keepOffTyped(box);
			box.strokes = runtime().normalizeSignatureStrokes(fitStrokesToBox(box.rawPadStrokes, box, view.mode));
			box.existingPaths = [];
		} else {
			box.rawPadStrokes = null;
			box.strokes = [];
			box.existingPaths = existingPaths.slice();
		}
		box.signedAt = todayIso();
		redrawBoxSvg(box);
		announce('Signature placed');
		if (view.flow === 'sign-own' || view.flow === 'client-link' || view.flow === 'none' && view.mode === 'markdown') {
			closePad();
			return true;
		}
		const idx = view.boxes.findIndex(b => b.id === box.id);
		const next = (idx >= 0 ? view.boxes.slice(idx + 1).find(b => !isBoxTaken(b)) : null) ||
			view.boxes.slice(0, Math.max(0, idx)).find(b => !isBoxTaken(b));
		if (next) openPad(next, {scroll: true});
		else closePad();
		return true;
	}

	function wireMoveAndResize(box, moveGrip, resizeGrip) {
		moveGrip.addEventListener('pointerdown', event => {
			if (event.button > 0 || (event.pointerType === 'touch' && view?.flow !== 'sign-own' && view?.flow !== 'client-link')) return;
			event.preventDefault();
			event.stopPropagation();
			const startX = event.clientX, startY = event.clientY;
			let moved = false;
			try { moveGrip.setPointerCapture(event.pointerId); } catch (_) {}
			if (isPageMode(view.mode)) {
				const page = view.pdfPages[box.pageIndex];
				const rect = page.node.getBoundingClientRect();
				const baseX = box.xPt, baseY = box.yPt;
				const onMove = e => {
					if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) <= 5) return;
					moved = true;
					const dxPt = ((e.clientX - startX) / Math.max(1, rect.width)) * page.widthPt;
					const dyPt = ((e.clientY - startY) / Math.max(1, rect.height)) * page.heightPt;
					box.xPt = clamp(baseX + dxPt, 0, page.widthPt - box.wPt);
					box.yPt = clamp(baseY + dyPt, 0, page.heightPt - box.hPt);
					applyPdfBoxPosition(box, page);
				};
				const onUp = () => {
					moveGrip.removeEventListener('pointermove', onMove);
					moveGrip.removeEventListener('pointerup', onUp);
					if (!moved) openPad(box, {scroll: true});
				};
				moveGrip.addEventListener('pointermove', onMove);
				moveGrip.addEventListener('pointerup', onUp);
			} else {
				const hostWidth = view.stage.querySelector('.rapier-signature-doc')?.getBoundingClientRect().width || 680;
				const baseOffset = box.offsetPct || 0;
				const onMove = e => {
					if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) <= 5) return;
					moved = true;
					const dPct = ((e.clientX - startX) / Math.max(1, hostWidth)) * 100;
					box.offsetPct = Math.round(clamp(baseOffset + dPct, 0, 100 - (box.widthPct || 60)));
					if (box.slotEl) box.slotEl.style.marginLeft = box.offsetPct ? box.offsetPct + '%' : '';
				};
				const onUp = () => {
					moveGrip.removeEventListener('pointermove', onMove);
					moveGrip.removeEventListener('pointerup', onUp);
					if (!moved) openPad(box, {scroll: true});
				};
				moveGrip.addEventListener('pointermove', onMove);
				moveGrip.addEventListener('pointerup', onUp);
			}
		});

		resizeGrip.addEventListener('pointerdown', event => {
			if (event.button > 0 || (event.pointerType === 'touch' && view?.flow !== 'sign-own' && view?.flow !== 'client-link')) return;
			event.preventDefault();
			event.stopPropagation();
			const startX = event.clientX, startY = event.clientY;
			let moved = false;
			try { resizeGrip.setPointerCapture(event.pointerId); } catch (_) {}
			if (isPageMode(view.mode)) {
				const page = view.pdfPages[box.pageIndex];
				const rect = page.node.getBoundingClientRect();
				const baseW = box.wPt, baseH = box.hPt;
				const onMove = e => {
					if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) <= 5) return;
					moved = true;
					const dwPt = ((e.clientX - startX) / Math.max(1, rect.width)) * page.widthPt;
					const dhPt = ((e.clientY - startY) / Math.max(1, rect.height)) * page.heightPt;
					box.wPt = clamp(baseW + dwPt, 48, page.widthPt - box.xPt);
					box.hPt = clamp(baseH + dhPt, 20, page.heightPt - box.yPt);
					applyPdfBoxPosition(box, page);
					if (box.rawPadStrokes?.length) box.strokes = fitStrokesToBox(box.rawPadStrokes, box, view.mode);
					redrawBoxSvg(box);
				};
				const onUp = () => {
					resizeGrip.removeEventListener('pointermove', onMove);
					resizeGrip.removeEventListener('pointerup', onUp);
					if (!moved) openPad(box, {scroll: true});
				};
				resizeGrip.addEventListener('pointermove', onMove);
				resizeGrip.addEventListener('pointerup', onUp);
			} else {
				const hostWidth = view.stage.querySelector('.rapier-signature-doc')?.getBoundingClientRect().width || 680;
				const basePct = box.widthPct || 60, baseH = box.heightPx || 104;
				const onMove = e => {
					if (!moved && Math.hypot(e.clientX - startX, e.clientY - startY) <= 5) return;
					moved = true;
					const dPct = ((e.clientX - startX) / Math.max(1, hostWidth)) * 100;
					box.widthPct = Math.round(clamp(basePct + dPct, 20, 100 - (box.offsetPct || 0)));
					box.heightPx = Math.round(clamp(baseH + (e.clientY - startY), 72, 320));
					if (box.slotEl) box.slotEl.style.width = box.widthPct + '%';
					box.el.style.height = box.heightPx + 'px';
				};
				const onUp = () => {
					resizeGrip.removeEventListener('pointermove', onMove);
					resizeGrip.removeEventListener('pointerup', onUp);
					if (!moved) openPad(box, {scroll: true});
				};
				resizeGrip.addEventListener('pointermove', onMove);
				resizeGrip.addEventListener('pointerup', onUp);
			}
		});
	}

	function applyPdfBoxPosition(box, page) {
		const leftPct = (box.xPt / page.widthPt) * 100;
		const topPct = (box.yPt / page.heightPt) * 100;
		const widthPct = (box.wPt / page.widthPt) * 100;
		const heightPct = (box.hPt / page.heightPt) * 100;
		box.el.style.left = leftPct.toFixed(3) + '%';
		box.el.style.top = topPct.toFixed(3) + '%';
		box.el.style.width = widthPct.toFixed(3) + '%';
		box.el.style.height = heightPct.toFixed(3) + '%';
	}

	function applyPdfTextPosition(tbox, page) {
		const leftPct = (tbox.xPt / page.widthPt) * 100;
		const topPct = (tbox.yPt / page.heightPt) * 100;
		const widthPct = (tbox.wPt / page.widthPt) * 100;
		const heightPct = (tbox.hPt / page.heightPt) * 100;
		tbox.el.style.left = leftPct.toFixed(3) + '%';
		tbox.el.style.top = topPct.toFixed(3) + '%';
		tbox.el.style.width = widthPct.toFixed(3) + '%';
		tbox.el.style.height = heightPct.toFixed(3) + '%';
		tbox.el.style.setProperty('--txt-pt', String(tbox.fontSizePt || 12));
		tbox.el.dataset.controlsBelow = tbox.yPt < 26 ? 'true' : 'false';
	}

	function setActiveTextBox(id) {
		if (!view) return;
		view.activeTextId = id || '';
		for (const tb of view.textBoxes || []) {
			tb.el.dataset.active = tb.id === view.activeTextId ? 'true' : 'false';
		}
	}

	const leftOver = event => !!view?.placed && performance.now() < view.placed.until && Math.hypot(event.clientX - view.placed.x, event.clientY - view.placed.y) <= 8;

	function fitTyped(tbox) {
		const {home, basePt, text} = tbox, pen = fitTyped.pen ||= document.createElement('canvas').getContext('2d');
		pen.font = '100px Helvetica, Arial, sans-serif';
		const size = lines => Math.min(basePt, Math.floor((tbox.wPt - 4.5) * 1000 / Math.max(1, ...lines.map(line => pen.measureText(line).width))) / 10);
		let lines = [text];
		if (home?.from !== undefined && size(lines) < basePt) { tbox.xPt = home.from; tbox.wPt = home.w + home.x - home.from; }
		tbox.fontSizePt = size(lines);
		if (tbox.fontSizePt < Math.min(6, basePt) && !tbox.date && !(text.length < 31 && /\d/.test(text))) {
			const tall = Math.floor((tbox.tall - 4) / 2.5 * 10) / 10;
			for (const {index} of text.matchAll(/(?<=\S) (?=\S)/g)) {
				const two = [text.slice(0, index), text.slice(index + 1)], pt = Math.min(tall, size(two));
				if (pt > tbox.fontSizePt) { tbox.fontSizePt = pt; lines = two; }
			}
		}
		const high = lines.length * tbox.fontSizePt * 1.25 + 4;
		if (home) {
			tbox.yPt = Math.max(4, home.y + basePt * 0.88 - tbox.fontSizePt * (0.88 + 1.25 * (lines.length - 1)));
			tbox.hPt = Math.max(high, home.y + home.h - tbox.yPt);
		} else tbox.hPt = Math.max(high, tbox.hPt);
		return lines;
	}

	function autoGrowTextBox(tbox) {
		if (!view || tbox.isFormField || !tbox.inputEl) return;
		const page = view.pdfPages[tbox.pageIndex];
		if (!page) return;
		const pageRect = page.node.getBoundingClientRect();
		if (pageRect.height <= 0) return;
		if (tbox.line) {
			const {home} = tbox;
			tbox.fontSizePt = tbox.basePt;
			if (home) Object.assign(tbox, {xPt: home.x, yPt: home.y, wPt: home.w, hPt: home.h});
			tbox.lines = tbox.text.includes('\n') ? null : fitTyped(tbox);
			tbox.inputEl.wrap = tbox.lines?.length === 1 ? 'off' : 'soft';
			const words = tbox.lines && document.activeElement !== tbox.inputEl ? tbox.lines.join('\n') : tbox.text;
			if (tbox.inputEl.value !== words) tbox.inputEl.value = words;
			applyPdfTextPosition(tbox, page);
			if (tbox.lines) return;
		}
		const neededPx = tbox.inputEl.scrollHeight;
		const curPx = tbox.el.clientHeight;
		if (neededPx > curPx + 2) {
			const neededPt = (neededPx / pageRect.height) * page.heightPt;
			tbox.hPt = clamp(Math.ceil(neededPt), 20, page.heightPt - tbox.yPt);
			applyPdfTextPosition(tbox, page);
		}
	}

	function wireTextMoveAndResize(tbox, moveBtn, resizeGrip) {
		moveBtn.addEventListener('pointerdown', event => {
			if (event.button > 0) return;
			event.preventDefault();
			event.stopPropagation();
			setActiveTextBox(tbox.id);
			const page = view.pdfPages[tbox.pageIndex];
			if (!page) return;
			const rect = page.node.getBoundingClientRect();
			const startX = event.clientX, startY = event.clientY;
			const baseX = tbox.xPt, baseY = tbox.yPt;
			tbox.home = null;
			try { moveBtn.setPointerCapture(event.pointerId); } catch (_) {}
			const onMove = e => {
				const dxPt = ((e.clientX - startX) / Math.max(1, rect.width)) * page.widthPt;
				const dyPt = ((e.clientY - startY) / Math.max(1, rect.height)) * page.heightPt;
				tbox.xPt = clamp(Math.round((baseX + dxPt) * 10) / 10, 4, page.widthPt - tbox.wPt - 4);
				tbox.yPt = clamp(Math.round((baseY + dyPt) * 10) / 10, 4, page.heightPt - tbox.hPt - 4);
				applyPdfTextPosition(tbox, page);
			};
			const onUp = () => {
				moveBtn.removeEventListener('pointermove', onMove);
				moveBtn.removeEventListener('pointerup', onUp);
				moveBtn.removeEventListener('pointercancel', onUp);
			};
			moveBtn.addEventListener('pointermove', onMove);
			moveBtn.addEventListener('pointerup', onUp);
			moveBtn.addEventListener('pointercancel', onUp);
		});

		resizeGrip.addEventListener('pointerdown', event => {
			if (event.button > 0) return;
			event.preventDefault();
			event.stopPropagation();
			setActiveTextBox(tbox.id);
			const page = view.pdfPages[tbox.pageIndex];
			if (!page) return;
			const rect = page.node.getBoundingClientRect();
			const startX = event.clientX, startY = event.clientY;
			const baseW = tbox.wPt, baseH = tbox.hPt, baseFont = tbox.basePt || tbox.fontSizePt || 12;
			const singleLine = !tbox.text.includes('\n');
			tbox.home = null;
			try { resizeGrip.setPointerCapture(event.pointerId); } catch (_) {}
			const onMove = e => {
				const dwPt = ((e.clientX - startX) / Math.max(1, rect.width)) * page.widthPt;
				const dhPt = ((e.clientY - startY) / Math.max(1, rect.height)) * page.heightPt;
				tbox.wPt = clamp(Math.round((baseW + dwPt) * 10) / 10, 40, page.widthPt - tbox.xPt - 4);
				tbox.hPt = clamp(Math.round((baseH + dhPt) * 10) / 10, 16, page.heightPt - tbox.yPt - 4);
				if (singleLine && Math.abs(dhPt) >= 3) {
					tbox.basePt = tbox.fontSizePt = clamp(Math.round(baseFont * (tbox.hPt / Math.max(12, baseH)) * 10) / 10, 7, 48);
				}
				applyPdfTextPosition(tbox, page);
				tbox.tall = tbox.hPt;
				if (tbox.line) autoGrowTextBox(tbox);
			};
			const onUp = () => {
				resizeGrip.removeEventListener('pointermove', onMove);
				resizeGrip.removeEventListener('pointerup', onUp);
				resizeGrip.removeEventListener('pointercancel', onUp);
			};
			resizeGrip.addEventListener('pointermove', onMove);
			resizeGrip.addEventListener('pointerup', onUp);
			resizeGrip.addEventListener('pointercancel', onUp);
		});
	}

	function attachTextWidget(tbox) {
		const el = make('div', 'rapier-signature-text');
		el.dataset.textId = tbox.id;
		el.dataset.active = 'false';
		el.dataset.formField = tbox.isFormField ? 'true' : 'false';
		el.dataset.dirty = tbox.dirty ? 'true' : 'false';
		el.dataset.empty = tbox.text.trim() ? 'false' : 'true';
		if (tbox.fieldName) el.dataset.fieldName = tbox.fieldName;

		const useInput = tbox.isFormField && !tbox.multiline;
		const inputEl = make(useInput ? 'input' : 'textarea', 'rapier-signature-text-input');
		if (useInput) inputEl.type = 'text';
		else inputEl.rows = 1;
		inputEl.value = tbox.text;
		inputEl.spellcheck = false;
		inputEl.setAttribute('aria-label', tbox.label || tbox.fieldName || 'Text');
		if (tbox.maxLen) inputEl.maxLength = tbox.maxLen;
		el.append(inputEl);

		if (!tbox.isFormField) {
			const moveBtn = make('button', 'rapier-signature-text-move');
			moveBtn.type = 'button';
			moveBtn.tabIndex = -1;
			moveBtn.setAttribute('aria-label', 'Move text');
			moveBtn.append(makeMoveIcon());

			const delBtn = make('button', 'rapier-signature-text-delete');
			delBtn.type = 'button';
			delBtn.tabIndex = -1;
			delBtn.setAttribute('aria-label', 'Delete text');
			delBtn.append(makeCrossIcon());
			delBtn.addEventListener('pointerdown', event => {
				event.preventDefault();
				event.stopPropagation();
			});
			delBtn.addEventListener('click', event => {
				event.preventDefault();
				event.stopPropagation();
				deleteTextBox(tbox.id);
			});

			const resizeGrip = make('div', 'rapier-signature-text-resize');
			resizeGrip.setAttribute('aria-hidden', 'true');

			el.append(moveBtn, delBtn, resizeGrip);
			wireTextMoveAndResize(tbox, moveBtn, resizeGrip);
		}

		tbox.el = el;
		tbox.inputEl = inputEl;

		el.addEventListener('pointerdown', event => {
			event.stopPropagation();
			if (!event.target.closest('.rapier-signature-text-delete')) {
				setActiveTextBox(tbox.id);
			}
		});
		el.addEventListener('click', event => event.stopPropagation());

		inputEl.addEventListener('focus', () => {
			setActiveTextBox(tbox.id);
			if (inputEl.value !== tbox.text) {
				const {selectionStart, selectionEnd} = inputEl;
				inputEl.value = tbox.text;
				inputEl.setSelectionRange(selectionStart, selectionEnd);
			}
		});
		inputEl.addEventListener('input', () => {
			tbox.text = inputEl.value;
			if (tbox.isFormField) {
				tbox.dirty = tbox.text !== tbox.initialValue;
				el.dataset.dirty = tbox.dirty ? 'true' : 'false';
			} else {
				autoGrowTextBox(tbox);
			}
			el.dataset.empty = tbox.text.trim() ? 'false' : 'true';
			updateBar();
		});
		inputEl.addEventListener('blur', event => {
			if (event.relatedTarget && el.contains(event.relatedTarget)) return;
			inputEl.scrollLeft = 0;
			if (!tbox.isFormField && !tbox.text.trim()) {
				deleteTextBox(tbox.id);
				return;
			}
			if (tbox.line) autoGrowTextBox(tbox);
			if (view?.activeTextId === tbox.id) setActiveTextBox('');
			for (const box of view?.boxes || []) {
				if (!box.rawPadStrokes || !keepOffTyped(box)) continue;
				box.strokes = runtime().normalizeSignatureStrokes(fitStrokesToBox(box.rawPadStrokes, box, view.mode));
				redrawBoxSvg(box);
			}
		});
		return el;
	}

	function addPdfTextBox(pageIndex, spec = {}, {focus = true} = {}) {
		if (!view || view.mode !== 'pdf') return null;
		const page = view.pdfPages[pageIndex] || view.pdfPages[0];
		if (!page) return null;
		const isFormField = Boolean(spec.isFormField);
		const fontSizePt = clamp(Number(spec.fontSize || 12), 7, 48);
		const wPt = clamp(Number(spec.width || Math.min(180, page.widthPt - 24)), 12, page.widthPt - 8);
		const hPt = clamp(Number(spec.height || Math.max(24, Math.round(fontSizePt * 2.1))), 10, page.heightPt - 8);
		const xPt = clamp(Number(spec.x ?? 72), isFormField ? 0 : 4, Math.max(0, page.widthPt - wPt - (isFormField ? 0 : 4)));
		const yPt = clamp(Number(spec.y ?? 72), isFormField ? 0 : 4, Math.max(0, page.heightPt - hPt - (isFormField ? 0 : 4)));
		const id = spec.id || ('pdf-txt-' + ((view.textBoxes?.length || 0) + 1) + '-' + Date.now().toString(36));
		const initialValue = String(spec.text ?? spec.value ?? '');
		const tbox = {
			id,
			pageIndex: page.pageIndex,
			xPt,
			yPt,
			wPt,
			hPt,
			fontSizePt,
			basePt: fontSizePt,
			text: initialValue,
			initialValue,
			isFormField,
			annotObjNum: spec.annotObjNum ?? null,
			fieldName: String(spec.fieldName || ''),
			label: String(spec.label || ''),
			multiline: spec.multiline !== undefined ? Boolean(spec.multiline) : !isFormField,
			maxLen: spec.maxLen ?? null,
			dirty: Boolean(spec.dirty),
			line: !isFormField && Boolean(spec.line),
			lines: null,
			date: Boolean(spec.date),
			tall: Number(spec.tall) || hPt,
			home: spec.line ? {x: xPt, y: yPt, w: wPt, h: hPt, ...(Number.isFinite(spec.from) && spec.from < xPt && {from: spec.from})} : null,
			el: null,
			inputEl: null,
		};
		view.textBoxes.push(tbox);
		const el = attachTextWidget(tbox);
		applyPdfTextPosition(tbox, page);
		page.node.append(el);
		updateBar();
		if (focus) {
			setActiveTextBox(tbox.id);
			try { tbox.inputEl.focus({preventScroll: true}); } catch (_) {}
		}
		return tbox.id;
	}

	function setTextBoxValue(id, text) {
		const tbox = view?.textBoxes?.find(t => t.id === id);
		if (!tbox) return false;
		tbox.text = String(text ?? '');
		if (tbox.inputEl) tbox.inputEl.value = tbox.text;
		if (tbox.isFormField) {
			tbox.dirty = tbox.text !== tbox.initialValue;
			tbox.el.dataset.dirty = tbox.dirty ? 'true' : 'false';
		} else {
			autoGrowTextBox(tbox);
		}
		tbox.el.dataset.empty = tbox.text.trim() ? 'false' : 'true';
		updateBar();
		return true;
	}

	function moveTextBox(id, spec = {}) {
		const tbox = view?.textBoxes?.find(t => t.id === id);
		if (!tbox || tbox.isFormField) return false;
		const page = view.pdfPages[tbox.pageIndex];
		if (!page) return false;
		tbox.home = null;
		if (Number.isFinite(spec.x)) tbox.xPt = clamp(spec.x, 4, page.widthPt - tbox.wPt - 4);
		if (Number.isFinite(spec.y)) tbox.yPt = clamp(spec.y, 4, page.heightPt - tbox.hPt - 4);
		applyPdfTextPosition(tbox, page);
		return true;
	}

	function resizeTextBox(id, spec = {}) {
		const tbox = view?.textBoxes?.find(t => t.id === id);
		if (!tbox || tbox.isFormField) return false;
		const page = view.pdfPages[tbox.pageIndex];
		if (!page) return false;
		const prevH = tbox.hPt;
		tbox.home = null;
		if (Number.isFinite(spec.width)) tbox.wPt = clamp(spec.width, 40, page.widthPt - tbox.xPt - 4);
		if (Number.isFinite(spec.height)) tbox.hPt = clamp(spec.height, 16, page.heightPt - tbox.yPt - 4);
		if (Number.isFinite(spec.fontSize)) {
			tbox.fontSizePt = clamp(spec.fontSize, 7, 48);
		} else if (Number.isFinite(spec.height) && !tbox.text.includes('\n') && Math.abs(tbox.hPt - prevH) >= 3) {
			tbox.fontSizePt = clamp(Math.round(tbox.basePt * (tbox.hPt / Math.max(12, prevH)) * 10) / 10, 7, 48);
		} else {
			tbox.fontSizePt = tbox.basePt;
		}
		tbox.basePt = tbox.fontSizePt;
		tbox.tall = tbox.hPt;
		applyPdfTextPosition(tbox, page);
		if (tbox.line) autoGrowTextBox(tbox);
		return true;
	}

	function deleteTextBox(id) {
		if (!view || !view.open) return false;
		const idx = (view.textBoxes || []).findIndex(t => t.id === id);
		if (idx < 0) return false;
		const [removed] = view.textBoxes.splice(idx, 1);
		removed.el?.remove();
		if (view.activeTextId === id) view.activeTextId = '';
		updateBar();
		return true;
	}

	function renderMarkdownStage(markdown, boxRecords) {
		const self = ensureShell();
		self.stage.replaceChildren();
		if (self.flow === 'pathway2') self.stage.append(self.p2Dock);
		const doc = make('div', 'rapier-signature-doc');
		self.docHost = doc;
		self.tableRoom.disconnect();
		self.tableRoom.observe(doc);
		const byId = new Map(boxRecords.map(b => [b.id, b]));
		const byAsset = new Map(boxRecords.filter(b => b.assetLabel).map(b => [b.assetLabel.toUpperCase(), b]));
		const renderedIds = new Set();

		const sources = runtime().pictureSources(markdown);
		const lines = runtime().lookLines(runtime().numberNotes(runtime().drawnMarkdown(markdown).split(/\r?\n/), number => '\\[' + number + '\\]'));
		let start = 0;
		const closes = lines[0]?.trim() === '---' ? lines.findIndex((line, at) => at && /^(?:---|\.\.\.)\s*$/.test(line)) : -1;
		if (closes > 0 && lines.slice(1, closes).every(line => /^(?:[^\s:][^:]*:(?:\s|$)|\s|-\s|#|$)/.test(line))) {
			doc.append(make('pre', 'rapier-signature-doc-head', lines.slice(0, closes + 1).join('\n')));
			start = closes + 1;
		}
		for (let i = start; i < lines.length; i++) {
			const line = lines[i];
			const trimmed = line.trim();
			if (!trimmed) continue;
			if (runtime().isFileLine(line)) continue;

			const caption = (box, alt) => { const name = alt === null ? '' : runtime().writtenWords(alt); return name && name !== (box.label || 'Signature') ? make('p', '', name) : ''; };
			const place = (box, end, alt = null) => {
				if (!box || renderedIds.has(box.id)) return false;
				renderedIds.add(box.id);
				doc.append(buildMarkdownSlot(box), caption(box, alt));
				i = end;
				return true;
			};
			const mark = runtime().signatureMark(lines, i), picture = mark || runtime().pictureLine(line);
			if (picture && place(mark && byId.get(mark.id) || byAsset.get(picture.label), mark ? mark.end : i, picture.alt)) continue;
			const fence = runtime().codeFence(lines, i);
			if (fence) {
				const signature = runtime().signatureFence(lines, i);
				if (signature && place(signature.id ? byId.get(signature.id) : boxRecords.find(b => !renderedIds.has(b.id)), signature.end)) continue;
				doc.append(make('pre', '', lines.slice(i, fence.end + 1).join('\n')));
				i = fence.end;
				continue;
			}
			const h = /^(#{1,6})\s+(.+)$/.exec(trimmed);
			if (h) {
				const el = make('h' + Math.min(3, h[1].length));
				appendInlineMarkdown(el, h[2], sources);
				doc.append(el);
				continue;
			}
			if (trimmed.includes('|') && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s|:-]*$/.test(lines[i + 1])) {
				const table = make('table'), thead = make('thead'), tbody = make('tbody'), trHead = make('tr');
				const splitCells = row => row.trim().replace(/^\||(?<!\\)\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
				for (const cell of splitCells(line)) { const th = make('th'); appendInlineMarkdown(th, cell, sources); trHead.append(th); }
				thead.append(trHead);
				i += 2;
				for (; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) {
					const tr = make('tr');
					for (const cell of splitCells(lines[i])) {
						const td = make('td');
						const cellPicture = runtime().pictureLine(cell), cellBox = byAsset.get(cellPicture?.label);
						if (cellBox && !renderedIds.has(cellBox.id)) {
							renderedIds.add(cellBox.id);
							cellBox.widthPct = 100;
							td.append(buildMarkdownSlot(cellBox), caption(cellBox, cellPicture.alt));
						} else {
							appendInlineMarkdown(td, cell, sources);
						}
						tr.append(td);
					}
					tbody.append(tr);
				}
				i--;
				table.append(thead, tbody);
				doc.append(table);
				continue;
			}
			if (/^[-*+]\s+/.test(trimmed)) {
				const ul = make('ul');
				for (; i < lines.length && /^\s*[-*+]\s+/.test(lines[i]) && !runtime().codeFence(lines, i); i++) {
					const li = make('li');
					appendInlineMarkdown(li, lines[i].replace(/^\s*[-*+]\s+/, ''), sources);
					ul.append(li);
				}
				i--;
				doc.append(ul);
				continue;
			}
			const p = make('p');
			appendInlineMarkdown(p, trimmed, sources);
			doc.append(p);
		}

		for (const box of boxRecords) {
			if (!renderedIds.has(box.id)) doc.append(buildMarkdownSlot(box));
		}

		doc.addEventListener('dblclick', event => {
			if (event.target.closest('.rapier-signature-box')) return;
			void addBox();
		});

		self.stage.append(doc);
	}

	function buildMarkdownSlot(box) {
		const slot = make('div', 'rapier-signature-slot');
		slot.style.width = (box.widthPct || 60) + '%';
		if (box.offsetPct) slot.style.marginLeft = box.offsetPct + '%';
		const widget = attachBoxWidget(box);
		widget.style.height = (box.heightPx || 104) + 'px';
		box.slotEl = slot;
		slot.append(widget);
		if (box.unconfirmed && !box.held) {
			const press = make('button', 'rapier-signature-again', 'Sign again'), row = make('div', 'rapier-signature-unconfirmed');
			press.type = 'button';
			press.addEventListener('click', event => { event.stopPropagation(); openPad(box, {scroll: true}); });
			row.append(make('span', '', 'Not confirmed'), press);
			slot.append(box.againEl = row);
		}
		return slot;
	}

	async function openMarkdown(options = {}) {
		const rt = runtime();
		const self = ensureShell();
		closePdfSession();
		self.pagesHost = null;
		self.docHost = null;
		self.words = null;
		self.pdfZoom = 1;
		self.pdfBaseWidth = 0;
		const flow = options.flow || 'none';
		let md = typeof options.markdown === 'string'
			? options.markdown
			: (typeof _rapierSourceText === 'function' ? _rapierSourceText() : '');
		const opened = flow === 'none' && typeof options.markdown !== 'string' ? md : null, openedAs = String(rapier?.identity?.authority || '');
		const waits = opened !== null && !options.mine ? waitingSignature() : null;
		if (waits) options = {...options, mine: waits.mine, presetBoxes: [...options.presetBoxes || [], ...waits.mine.filter(box => box.added)]};
		self.still = (waits?.kept.times || 0) + (self.held || 0) > 1;
		self.dropped = [];
		self.docKind = 'markdown';
		self.rawBytes = options.rawBytes instanceof Uint8Array ? options.rawBytes : null;
		const editorFname = !self.fromCompose && typeof rapier !== 'undefined' && rapier?.document?.filename !== 'welcome.md' ? rapier?.document?.filename : '';
		self.docName = String(options.filename || editorFname || 'document.md');
		let found = rt.findMarkdownSignatureBoxes(md);
		if (!found.length) {
			const candidates = rt.detectMarkdownSignatures(md);
			if (candidates.length) {
				md = await rt.applyDetectedMarkdownBoxes(md, candidates);
				found = rt.findMarkdownSignatureBoxes(md);
			} else if (options.autoDetected || _rapierSignatureDoor?.born || flow !== 'none') {
				const added = await rt.addMarkdownSignatureBox(md, {label: 'Signature', layout: {width: 60}});
				md = added.source;
				found = rt.findMarkdownSignatureBoxes(md);
			}
		} else if (found.every(entry => entry.box.signed)) {
			const candidates = rt.detectMarkdownSignatures(md);
			if (candidates.length) {
				md = await rt.applyDetectedMarkdownBoxes(md, candidates);
				found = rt.findMarkdownSignatureBoxes(md);
			}
		}
		if (flow === 'none') {
			for (const entry of found) {
				if (entry.kind === 'fence' && rt.signatureFence(md.slice(entry.start, entry.end).split(/\r?\n/), 0)) {
					const projected = await rt.updateMarkdownSignatureBox(md, entry.id, {});
					if (projected) md = projected.source;
				}
			}
			found = rt.findMarkdownSignatureBoxes(md);
		}

		if (Array.isArray(options.presetBoxes) && options.presetBoxes.length) {
			const existingIds = new Set(found.map(f => f.id));
			for (const pb of options.presetBoxes) {
				if (pb?.id && !existingIds.has(pb.id)) {
					const added = await rt.addMarkdownSignatureBox(md, {
						id: pb.id,
						label: pb.label || 'Signature',
						width: pb.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
						height: pb.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
						layout: {width: pb.widthPct ?? 60, ...(pb.offsetPct ? {x: pb.offsetPct} : {})},
					});
					md = added.source;
					existingIds.add(pb.id);
				}
			}
			found = rt.findMarkdownSignatureBoxes(md);
		}
		const presetMap = new Map((options.presetBoxes || []).map(b => [b.id, b]));
		self.shownSource = opened;
		self.shownAuthority = openedAs;
		self.markdown = md;
		self.boxes = found.map(entry => {
			const ov = presetMap.get(entry.id);
			return {
				id: entry.id,
				assetLabel: entry.assetLabel || '',
				label: ov?.label ?? entry.box.label ?? '',
				viewW: ov?.viewW || entry.box.width || rt.DEFAULT_SIGNATURE_WIDTH,
				viewH: ov?.viewH || entry.box.height || rt.DEFAULT_SIGNATURE_HEIGHT,
				widthPct: ov?.widthPct ?? entry.layoutProps?.width ?? 60,
				offsetPct: ov?.offsetPct ?? entry.layoutProps?.x ?? 0,
				heightPx: Math.round((ov?.viewH || entry.box.height || rt.DEFAULT_SIGNATURE_HEIGHT) * 0.95),
				strokes: Array.isArray(entry.box.strokes) ? cloneStrokes(entry.box.strokes) : [],
				rawPadStrokes: null,
				existingPaths: Array.isArray(entry.box.paths) ? entry.box.paths.slice() : [],
				signedAt: entry.box.date || null,
				signer: entry.box.signer || '',
				unconfirmed: entry.box.unconfirmed === true,
				lost: entry.box.signed === true && !entry.box.strokes?.length && !entry.box.paths?.length,
			};
		});
		for (const box of self.boxes) {
			box.came = inkOf(box);
			box.shape = shapeOf(box);
			const mine = options.mine?.find(row => row.id === box.id && row.came === box.came);
			if (mine) for (const key of ['strokes', 'rawPadStrokes', 'existingPaths', 'signedAt', 'widthPct', 'offsetPct', 'heightPx', 'added']) box[key] = mine[key];
		}
		self.activeId = '';
		showSurface('markdown', flow);
		self.over = options.over === true;
		holdSigned();
		renderMarkdownStage(self.markdown, self.boxes);
		self.stage.scrollTop = 0;
		self.stage.scrollLeft = 0;
		self.pdfBaseWidth = self.docHost?.getBoundingClientRect().width || 0;
		updateBar();
		if (self.shownSource !== null) self.followTimer ||= setInterval(() => { lookedAt(); if (sourceRoot() !== view.shownRoot) void followDocument(); }, 300);
		self.shownRoot = self.shownSource === null ? null : sourceRoot();
		if (flow === 'pathway2') {
			self.p2Links.clear();
			setComposeAlert(self.p2Alert, '');
			await refreshPathwayTwoAuthState();
		}
		return true;
	}

	function openLoaded(options) {
		const goesOn = view?.open && view.mode === 'markdown' && view.shownSource != null && view.shownAuthority === String(rapier?.identity?.authority || '');
		if (goesOn && options.over && !options.own) view.over = true;
		return goesOn ? followDocument() : openMarkdown(options);
	}

	const isAct = id => row => row.transaction?.id === id || row.transaction?.remoteTransactionId === id;

	function waitingSignature() {
		const kept = typeof rapier === 'undefined' ? null : globalThis.RapierAgentBrowser?.lastSigned?.(), rows = kept && rapier.undo?.ledger;
		if (!rows) return null;
		const at = rows.findLastIndex(row => row.transaction?.operation === 'document.signature_waits'), seen = kept.seen ? rows.findIndex(isAct(kept.seen)) : -1;
		if (at < 0 || at < rows.findLastIndex(isAct(kept.act)) || !rows.some(isAct(kept.act))) return null;
		const before = from => rows.slice(from).reduceRight((text, row) => text === null ? null : globalThis.RapierLedger._rapierTransformSplices(text, _rapierRecordSplices(row, rows) || [], true), _rapierSourceText());
		const rt = runtime(), signed = before(at), now = new Map(rt.findMarkdownSignatureBoxes(_rapierSourceText()).map(row => [row.id, row]));
		const mine = signed === null ? [] : rt.findMarkdownSignatureBoxes(signed).filter(row => row.box.signed && !now.get(row.id)?.box.signed).map(({id, box, layoutProps}) => {
			const viewH = box.height || rt.DEFAULT_SIGNATURE_HEIGHT, strokes = cloneStrokes(box.strokes || []), existingPaths = (box.paths || []).slice();
			return {id, label: box.label, viewW: box.width, viewH, heightPx: Math.round(viewH * 0.95), widthPct: layoutProps?.width ?? 60, offsetPct: layoutProps?.x ?? 0, strokes, existingPaths,
				rawPadStrokes: null, signedAt: box.date || null, added: !now.has(id), came: inkOf({strokes: [], existingPaths: []})};
		});
		return mine.length ? {id: rows[at].transaction.id, mine, read: kept.seen && seen < 0 ? null : before(seen + 1), kept} : null;
	}

	async function signAgain() {
		const waits = waitingSignature();
		if (!waits || waits.kept.told === waits.id || view?.open && view.flow !== 'none') return false;
		globalThis.RapierAgentBrowser.changeSigned(waits.kept.act, {told: waits.id, times: (waits.kept.times || 0) + 1});
		let had = null;
		if (waits.read !== null) { await openMarkdown({markdown: waits.read}); had = shownWords(); }
		await openMarkdown({autoDetected: true});
		if (had) markNewWords(had);
		say(view.still ? STILL : 'Someone changed this. Read it again, then sign.');
		return true;
	}
	const STILL = 'Still being changed. You sign what you see here.', say = words => { if (typeof showToast === 'function') showToast(words, 'success', {stay: true, id: 'signature-waits'}); };
	function heldBack() {
		if (view.still || view.heldFor === view.words) return;
		view.heldFor = view.words;
		view.held = (view.held || 0) + 1;
		if ((waitingSignature()?.kept.times || 0) + view.held < 2) return;
		view.still = true;
		say(STILL);
	}

	const sourceRoot = () => typeof rapier === 'undefined' ? null : rapier.document?.source?.rootId;
	const shapeOf = box => JSON.stringify([box.widthPct, box.offsetPct]);
	const inkOf = box => JSON.stringify([box.strokes, box.existingPaths]);
	const elsewhere = () => view.shownSource !== null && view.shownAuthority !== String(rapier?.identity?.authority || '') &&
		!(_rapierSourceText() === view.shownSource && rapier?.document?.filename === view.docName);

	async function followDocument() {
		const self = view;
		if (self?.following) return self.following;
		if (!self?.open || self.mode !== 'markdown' || self.flow !== 'none' || self.shownSource === null || self.still || self.pad?.live || _rapierSignatureDoor?.committing) return false;
		if (elsewhere() && (self.pad?.strokes.length || touched())) return false;
		const text = _rapierSourceText();
		if (text === self.shownSource) { self.shownRoot = sourceRoot(); if (!elsewhere()) self.shownAuthority = String(rapier?.identity?.authority || ''); return false; }
		self.following = showNewWords(self);
		try { return await self.following; } finally { self.following = null; }
	}

	async function showNewWords(self) {
		const same = self.shownAuthority === String(rapier?.identity?.authority || ''), pad = self.pad, dropped = self.dropped, top = self.stage.scrollTop;
		const mine = same ? self.boxes : [], had = same ? self.words || shownWords() : null;
		await openMarkdown({autoDetected: true, mine, presetBoxes: mine.filter(box => box.added), over: same && self.over});
		for (const id of same ? dropped : []) deleteBox(id);
		self.stage.scrollTop = top;
		if (had) markNewWords(had);
		const box = same && pad && self.boxes.find(row => row.id === pad.box.id && row.came === pad.box.came);
		if (box && openPad(box, {scroll: false})) { self.pad.strokes = pad.strokes; self.pad.existingPaths = pad.existingPaths; drawPad(); }
		return true;
	}

	function shownWords() {
		const words = [], host = view.docHost, places = new WeakSet();
		const add = (key, line, range, node) => {
			let up = range.startContainer, column = '';
			while (up.nodeType !== 1 || up !== host && up.parentNode !== host && !/^(?:LI|TD|TH)$/.test(up.nodeName)) up = up.parentNode;
			if (up !== host && /^T[DH]$/.test(up.nodeName)) column = '\ncolumn ' + up.cellIndex;
			const first = up !== host && !places.has(up);
			if (first) places.add(up);
			words.push({key: key + column + (first ? '\nfirst' : ''), line, range, node});
		};
		for (const [line, block] of [...host?.children || []].entries()) {
			const walk = document.createTreeWalker(block, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
			for (let node = block; node;) {
				const range = document.createRange();
				if (node.picture || node.nodeType === 1 && node.classList.contains('rapier-signature-slot')) {
					range.selectNode(node);
					add('\n' + (node.picture || (view.boxes.find(box => box.slotEl === node)?.label ?? '')), line, range, node);
					let next = null;
					for (let up = node; !next && up && up !== block; up = up.parentNode) next = up.nextSibling;
					if (next) walk.currentNode = next;
					node = next;
					continue;
				}
				if (/^T[DH]$/.test(node.nodeName) && !node.hasChildNodes()) { range.selectNodeContents(node); add('\n', line, range, null); words.at(-1).cell = node; }
				if (node.nodeType === 3) {
					let look = '';
					for (let up = node.parentNode; up !== host; up = up.parentNode) look += '\n' + up.nodeName;
					for (const word of node.data.matchAll(/[\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uff00-\uffef]{1,24}/g)) {
						const place = document.createRange();
						place.setStart(node, word.index); place.setEnd(node, word.index + word[0].length);
						add(word[0] + look, line, place);
					}
				}
				node = walk.nextNode();
			}
		}
		return words;
	}

	function sameRows(a, b) {
		const was = new Int32Array(b.length).fill(-1);
		let from = 0, x = a.length, y = b.length;
		while (from < x && from < y && a[from] === b[from]) { was[from] = from; from++; }
		while (x > from && y > from && a[x - 1] === b[y - 1]) was[--y] = --x;
		const m = x - from, n = y - from, w = n + 1;
		if (!m || !n || m * n > 4e6) return was;
		const best = new Uint16Array((m + 1) * w);
		for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--)
			best[i * w + j] = a[from + i] === b[from + j] ? best[(i + 1) * w + j + 1] + 1 : Math.max(best[(i + 1) * w + j], best[i * w + j + 1]);
		for (let i = 0, j = 0; i < m && j < n;) {
			if (a[from + i] === b[from + j]) was[from + j++] = from + i++;
			else if (best[(i + 1) * w + j] >= best[i * w + j + 1]) i++; else j++;
		}
		return was;
	}

	function markNewWords(before) {
		const words = shownWords(), lines = rows => {
			const out = [];
			rows.forEach((row, at) => { const line = out[row.line] ||= {key: '', at, end: at}; line.key += '\n' + row.key; line.end = at + 1; });
			return out.filter(Boolean);
		};
		const a = lines(before), b = lines(words), was = sameRows(a.map(row => row.key), b.map(row => row.key)), of = new Int32Array(words.length).fill(-1);
		for (let j = 0, i = 0; j <= b.length; j++) {
			let end = j;
			while (end < b.length && was[end] < 0) end++;
			const to = end < b.length ? was[end] : a.length;
			if (end > j && to > i) {
				const x = a[i].at, y = b[j].at;
				sameRows(before.slice(x, a[to - 1].end).map(row => row.key), words.slice(y, b[end - 1].end).map(row => row.key)).forEach((at, k) => { if (at >= 0) of[y + k] = x + at; });
			}
			if (end < b.length) for (let k = 0; k < b[end].end - b[end].at; k++) of[b[end].at + k] = a[to].at + k;
			i = to + 1; j = end;
		}
		let last = -1;
		words.forEach((word, k) => {
			const old = before[of[k]];
			word.marked = !old || old.marked || of[k] !== last + 1 && !(k && of[k - 1] < 0);
			word.unseen = word.marked && (!old || old.unseen || !old.marked || of[k] !== last + 1);
			if (old) last = of[k];
		});
		if (words.length && last + 1 < before.length && of[words.length - 1] >= 0) words.at(-1).marked = words.at(-1).unseen = true;
		view.words = words;
		for (const {node, marked} of words) if (node?.picture) node.classList.toggle('rapier-signature-doc-img--new', marked);
		if (globalThis.CSS?.highlights) CSS.highlights.set('rapier-signature-new', new Highlight(...words.filter(word => word.marked).map(word => word.range)));
		lookedAt();
	}

	function leaveRoom() {
		if (!view?.open || view.stage.hidden) return;
		const {stage, notices} = view, wasRoom = parseFloat(stage.style.marginBottom) || 0, end = stage.getBoundingClientRect().bottom + wasRoom;
		const waits = !notices || notices.root.dataset.rapierTransientState === 'waiting' || notices.root.hasAttribute('data-rapier-centered') || !view.padWrap.hidden;
		const tops = waits ? [] : [...notices.root.children].map(row => row.getBoundingClientRect()).filter(row => row.height && row.top < end).map(row => row.top);
		const room = tops.length ? Math.ceil(end - Math.min(...tops)) + 6 : 0;
		if (room === wasRoom) return;
		stage.style.marginBottom = room ? room + 'px' : '';
		if (view.sought?.unseen && view.words?.includes(view.sought)) bring(view.sought);
	}

	const SEEN_AFTER = 700;
	function lookedAt() {
		const open = view.words?.filter(word => word.unseen) || [];
		if (!open.length || document.visibilityState === 'hidden') return open;
		const stage = view.stage.getBoundingClientRect(), bottom = view.padWrap.hidden ? stage.bottom : Math.min(stage.bottom, view.padSheet.getBoundingClientRect().top), at = performance.now();
		return open.filter(word => {
			const place = (word.cell || word.range).getBoundingClientRect(), x = place.left + place.width / 2, y = place.top + place.height / 2;
			if (word.node?.localName === 'img' && !word.node.naturalWidth) return true;
			if (!place.width && !place.height) return word.unseen = false;
			if (x < stage.left || x > stage.right || y < stage.top || y > bottom) { word.since = 0; return true; }
			word.since ||= at;
			return word.unseen = at - word.since < SEEN_AFTER;
		});
	}

	function bring(word) {
		const stage = view.stage.getBoundingClientRect(), place = (word.cell || word.range).getBoundingClientRect(), x = place.left + place.width / 2;
		const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
		view.stage.scrollBy({top: place.top + place.height / 2 - (stage.top + stage.height / 2), left: x < stage.left || x > stage.right ? x - (stage.left + stage.width / 2) : 0, behavior: reduced ? 'auto' : 'smooth'});
	}

	function goToUnseen() {
		const [word] = lookedAt();
		if (!word) return false;
		if (view.root.contains(document.activeElement)) document.activeElement.blur();
		bring(view.sought = word);
		announce(word.node?.picture ? word.node.alt ?? word.node.textContent : word.node ? word.key.split('\n')[1] : (word.cell || word.range.startContainer).parentNode.textContent);
		return true;
	}

	async function ensurePdfReaderReady(written) {
		if (!globalThis.RapierPdfPlugin && typeof _rapierPartReady === 'function') {
			if (!await _rapierPartReady('pdf', 'PDF reader')) return false;
		}
		const plugin = globalThis.RapierPdfPlugin;
		if (!plugin) throw new Error('The PDF reader is unavailable.');
		if (!await plugin.checkInstalled()) {
			const run = {controller: new AbortController(), banner: null, wished: written && globalThis.__RAPIER_NATIVE_PLATFORM_ID === 'linux'};
			if (typeof _rapierEnsurePdfImportPlugin === 'function') {
				if (!await _rapierEnsurePdfImportPlugin(run, false)) return false;
			} else {
				await plugin.install({signal: run.controller.signal});
			}
		}
		await plugin.ensureLoaded();
		return true;
	}

	async function openPdf(blobOrBytes, filename = 'document.pdf', options = {}) {
		const rt = runtime();
		const self = ensureShell();
		const flow = options.flow || 'none';
		if (!await ensurePdfReaderReady(options.written)) {
			if (!self.open) showSurface('empty');
			return false;
		}
		const rawBytes = blobOrBytes instanceof Uint8Array
			? blobOrBytes
			: new Uint8Array(await blobOrBytes.arrayBuffer());
		const session = await globalThis.RapierPdfPlugin.createSession();
		let pdfDoc;
		try {
			const loadingTask = session.api.getDocument({
				data: rawBytes.slice(),
				worker: session.worker,
				...session.options,
			});
			pdfDoc = await Promise.race([loadingTask.promise, session.failure]);
		} catch (error) {
			try { session.close(); } catch (_) {}
			throw error;
		}
		closePdfSession();
		self.pdfSession = session;
		self.docKind = 'pdf';
		self.rawBytes = rawBytes;
		self.pdfBytes = rawBytes;
		self.pdfName = String(filename || 'document.pdf');
		self.pdfPages = [];
		self.boxes = [];
		self.textBoxes = [];
		self.activeTextId = '';
		self.docHost = null;
		self.pdfZoom = 1;
		if (flow === 'sign-own' && !optionsIsReopen) self.signOwnTool = 'text';

		showSurface('pdf', flow);
		self.stage.replaceChildren();
		if (flow === 'pathway2') self.stage.append(self.p2Dock);
		const pagesHost = make('div', 'rapier-signature-pages');
		self.pagesHost = pagesHost;
		self.stage.append(pagesHost);

		const presetBoxes = Array.isArray(options.presetBoxes) ? options.presetBoxes : null;
		const dpr = clamp(window.devicePixelRatio || 1, 1, 2);
		let boxSeq = 1;
		let fieldSeq = 1;
		for (let p = 1; p <= pdfDoc.numPages; p++) {
			const page = await pdfDoc.getPage(p);
			const baseVp = page.getViewport({scale: 1});
			const renderScale = (960 / Math.max(1, baseVp.width)) * dpr;
			const renderVp = page.getViewport({scale: renderScale});

			const pageNode = make('div', 'rapier-signature-page');
			pageNode.dataset.pageIndex = String(p - 1);
			pageNode.style.setProperty('--page-w-pt', String(baseVp.width));
			const canvas = make('canvas');
			canvas.width = Math.ceil(renderVp.width);
			canvas.height = Math.ceil(renderVp.height);
			pageNode.append(canvas);
			pagesHost.append(pageNode);

			const ctx = canvas.getContext('2d', {alpha: false});
			await page.render({canvasContext: ctx, viewport: renderVp}).promise;

			const pageRecord = {
				pageIndex: p - 1,
				widthPt: baseVp.width,
				heightPt: baseVp.height,
				node: pageNode,
				canvas,
			};
			self.pdfPages.push(pageRecord);

			let pageBoxes = [];
			let pageTextFields = [];
			const primitives = flow === 'client-link' ? null : await rt.extractPdfPagePrimitives(page, session.api.OPS);
			pageRecord.marks = rt.printedMarks(primitives);
			if (presetBoxes) {
				pageBoxes = presetBoxes.filter(b => (b.pageIndex ?? 0) === p - 1);
			} else if (primitives && !optionsIsReopen) {
				pageBoxes = rt.detectPdfPageSignatureBoxes(primitives, p - 1, boxSeq);
				boxSeq += pageBoxes.length;
				if (flow === 'sign-own' && typeof rt.detectPdfPageTextFields === 'function') {
					pageTextFields = rt.detectPdfPageTextFields(primitives, p - 1, fieldSeq);
					fieldSeq += pageTextFields.length;
				}
			}

			for (const det of pageBoxes) {
				const box = {
					id: det.id || ('pdf-sig-' + p + '-' + (boxSeq++)),
					pageIndex: p - 1,
					xPt: det.x ?? det.xPt ?? 72,
					yPt: det.y ?? det.yPt ?? Math.round(baseVp.height * 0.75),
					wPt: det.width ?? det.wPt ?? 180,
					hPt: Math.max(det.height ?? det.hPt ?? 46, 14),
					label: det.label || '',
					viewW: det.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
					viewH: det.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
					strokes: [],
					rawPadStrokes: null,
					existingPaths: [],
					signedAt: null,
				};
				syncPdfBoxViewSize(box);
				self.boxes.push(box);
				const el = attachBoxWidget(box);
				applyPdfBoxPosition(box, pageRecord);
				pageNode.append(el);
			}

			for (const tf of pageTextFields) {
				addPdfTextBox(p - 1, {
					id: tf.id,
					x: tf.x,
					y: tf.y,
					width: tf.width,
					height: tf.height,
					fontSize: tf.fontSize,
					value: tf.value,
					isFormField: true,
					annotObjNum: tf.annotObjNum,
					fieldName: tf.fieldName,
					label: tf.label,
					multiline: tf.multiline,
					maxLen: tf.maxLen,
				}, {focus: false});
			}

			let tapStart = null;
			const onWidget = event => {
				const el = event.target.closest('.rapier-signature-box, .rapier-signature-text');
				if (!el || self.signOwnTool === 'sign') return !!el;
				const rect = (event.target.closest('button, .rapier-signature-text-resize') || el).getBoundingClientRect();
				return event.clientX > rect.left - 1 && event.clientX < rect.right + 1 && event.clientY > rect.top - 1 && event.clientY < rect.bottom + 1;
			};
			pageNode.addEventListener('pointerdown', event => {
				if (self.flow !== 'sign-own' || self.pad || event.button > 0 || !event.isPrimary) return;
				if (onWidget(event)) return;
				if (event.target.closest('.rapier-signature-box, .rapier-signature-text')) event.stopPropagation();
				tapStart = {id: event.pointerId, x: event.clientX, y: event.clientY};
			}, true);
			pageNode.addEventListener('pointerup', event => {
				if (!tapStart || tapStart.id !== event.pointerId) return;
				const start = tapStart;
				tapStart = null;
				if (self.flow !== 'sign-own' || self.pad) return;
				if (performance.now() < self.pinchSwallowUntil) return;
				if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) return;
				if (onWidget(event)) return;
				const rect = pageNode.getBoundingClientRect();
				const xPt = ((event.clientX - rect.left) / Math.max(1, rect.width)) * baseVp.width;
				const yPt = ((event.clientY - rect.top) / Math.max(1, rect.height)) * baseVp.height;
				if (self.signOwnTool === 'sign') {
					const w = Math.min(180, baseVp.width - 24);
					const h = 46;
					addPdfBox(p - 1, {
						x: clamp(xPt - w / 2, 12, baseVp.width - w - 12),
						y: clamp(yPt - h / 2, 12, baseVp.height - h - 12),
						width: w,
						height: h,
						freeSpot: true,
					}, {open: true});
				} else {
					const {x, from, next, step, date, foot} = rt.roomForText(primitives, xPt, yPt);
					const w = clamp(next - 4 - x, 40, Math.min(180, baseVp.width - 24));
					const h = next < Infinity ? 16 : clamp(step, 16, 26);
					addPdfTextBox(p - 1, {
						x: clamp(x, 8, baseVp.width - w - 8),
						y: clamp(foot === undefined ? yPt - h / 2 : foot - 2 - 12 * 0.88, 6, baseVp.height - h - 6),
						width: w,
						height: h,
						fontSize: 12,
						line: true,
						from,
						tall: clamp(step, 16, 26),
						date,
					}, {focus: true});
					self.placed = {until: performance.now() + 320, x: event.clientX, y: event.clientY};
				}
			});
			pageNode.addEventListener('mousedown', event => {
				if (self.flow !== 'sign-own' || !leftOver(event)) return;
				event.preventDefault();
				event.stopPropagation();
			}, true);
			pageNode.addEventListener('pointercancel', () => { tapStart = null; });

			pageNode.addEventListener('dblclick', event => {
				if (self.flow === 'sign-own' || event.target.closest('.rapier-signature-box, .rapier-signature-text')) return;
				const rect = pageNode.getBoundingClientRect();
				const xPt = clamp(((event.clientX - rect.left) / Math.max(1, rect.width)) * baseVp.width - 90, 12, baseVp.width - 192);
				const yPt = clamp(((event.clientY - rect.top) / Math.max(1, rect.height)) * baseVp.height - 24, 12, baseVp.height - 60);
				addPdfBox(p - 1, {x: xPt, y: yPt, width: 180, height: 46}, {open: true});
			});
		}

		try { await pdfDoc.destroy(); } catch (_) {}
		closePdfSession();

		if (!self.boxes.length && self.pdfPages.length && !optionsIsReopen && flow !== 'sign-own') {
			const last = self.pdfPages.at(-1);
			addPdfBox(last.pageIndex, {
				x: clamp(last.widthPt * 0.12, 24, last.widthPt - 220),
				y: clamp(last.heightPt * 0.76, 24, last.heightPt - 72),
				width: Math.min(220, last.widthPt * 0.45),
				height: 48,
				label: 'Signature',
			}, {open: false});
		}

		self.activeId = '';
		self.stage.scrollTop = 0;
		self.stage.scrollLeft = 0;
		self.pdfBaseWidth = pagesHost.getBoundingClientRect().width || 0;
		updateBar();
		if (flow === 'pathway2') {
			self.p2Links.clear();
			setComposeAlert(self.p2Alert, '');
			await refreshPathwayTwoAuthState();
		}
		return true;
	}

	function appendStructuredRuns(parent, runs) {
		for (const run of runs || []) {
			const parts = String(run.text ?? '').split('\n');
			for (let idx = 0; idx < parts.length; idx++) {
				if (idx > 0) parent.append(make('br'));
				const seg = parts[idx];
				if (!seg) continue;
				let node = document.createTextNode(seg);
				if (run.code) { const w = make('code'); w.append(node); node = w; }
				if (run.strike) { const w = make('s'); w.append(node); node = w; }
				if (run.underline) { const w = make('u'); w.append(node); node = w; }
				if (run.italic) { const w = make('em'); w.append(node); node = w; }
				if (run.bold) { const w = make('strong'); w.append(node); node = w; }
				parent.append(node);
			}
		}
	}

	function renderStructuredStage(blocks, boxRecords) {
		const self = ensureShell();
		self.stage.replaceChildren();
		if (self.flow === 'pathway2') self.stage.append(self.p2Dock);
		const doc = make('div', 'rapier-signature-doc');
		self.docHost = doc;
		self.tableRoom.disconnect();
		self.tableRoom.observe(doc);
		const byId = new Map(boxRecords.map(b => [b.id, b]));
		const renderedIds = new Set();

		for (const block of blocks || []) {
			if (block.type === 'signature-slot') {
				const box = byId.get(block.boxId);
				if (box && !renderedIds.has(box.id)) {
					renderedIds.add(box.id);
					doc.append(buildMarkdownSlot(box));
				}
				continue;
			}
			if (block.type === 'heading') {
				const el = make('h' + clamp(block.level || 1, 1, 3));
				appendStructuredRuns(el, block.runs);
				doc.append(el);
				continue;
			}
			if (block.type === 'pre') {
				const pre = make('pre');
				appendStructuredRuns(pre, block.runs || [{text: block.text}]);
				doc.append(pre);
				continue;
			}
			if (block.type === 'blockquote') {
				const bq = make('blockquote');
				appendStructuredRuns(bq, block.runs);
				doc.append(bq);
				continue;
			}
			if (block.type === 'hr') {
				doc.append(make('hr'));
				continue;
			}
			if (block.type === 'list') {
				const listEl = make(block.ordered ? 'ol' : 'ul');
				for (const [at, itemRuns] of (block.items || []).entries()) {
					const li = make('li');
					if (block.numbers) li.value = block.numbers[at];
					li.style.listStyleType = block.marks?.[at] || (block.ordered ? 'decimal' : 'disc');
					appendStructuredRuns(li, itemRuns);
					listEl.append(li);
				}
				doc.append(listEl);
				continue;
			}
			if (block.type === 'table') {
				const table = make('table'), rows = block.rows || [], drawRow = cells => {
					const tr = make('tr');
					for (const cell of cells) {
						const el = make(cell.header ? 'th' : 'td');
						el.colSpan = cell.colSpan || 1;
						el.rowSpan = cell.rowSpan || 1;
						appendStructuredRuns(el, cell.runs);
						for (const sid of cell.sigIds || []) {
							const cb = byId.get(sid);
							if (cb && !renderedIds.has(cb.id)) {
								renderedIds.add(cb.id);
								cb.widthPct = 100;
								el.append(buildMarkdownSlot(cb));
							}
						}
						tr.append(el);
					}
					return tr;
				};
				const headed = rows[0]?.some(cell => cell.header) && !rows[0].some(cell => cell.rowSpan) ? 1 : 0;
				for (const [name, part] of [['thead', rows.slice(0, headed)], ['tbody', rows.slice(headed)]]) if (part.length) {
					const el = make(name);
					el.append(...part.map(drawRow));
					table.append(el);
				}
				doc.append(table);
				continue;
			}
			if (block.type === 'image' && block.dataUrl) {
				const img = make('img', 'rapier-signature-doc-img');
				img.src = block.dataUrl;
				if (block.alt) img.alt = block.alt;
				img.title = block.title || block.alt || '';
				if (block.width) img.style.width = block.width + 'px';
				doc.append(img);
				continue;
			}
			if (block.type === 'p') {
				const p = make('p');
				appendStructuredRuns(p, block.runs);
				doc.append(p);
			}
		}

		for (const box of boxRecords) {
			if (!renderedIds.has(box.id)) doc.append(buildMarkdownSlot(box));
		}

		doc.addEventListener('dblclick', event => {
			if (event.target.closest('.rapier-signature-box')) return;
			void addBox();
		});

		self.stage.append(doc);
	}

	async function openStructuredDocument(blobOrBytes, filename, options = {}) {
		const rt = runtime();
		const self = ensureShell();
		const rawBytes = blobOrBytes instanceof Uint8Array
			? blobOrBytes
			: new Uint8Array(await blobOrBytes.arrayBuffer());
		const flow = options.flow || 'none';
		const kind = options.kind || rt.classifySignatureFormat(filename) || 'text';
		const inspected = await rt.inspectSignatureDocument({kind, filename, bytes: rawBytes});
		if (flow === 'pathway2' && (inspected.tracked || inspected.comments)) {
			if (!inspected.boxes.length) inspected.boxes.push({id: 'sig-1', label: 'Signature', viewW: rt.DEFAULT_SIGNATURE_WIDTH, viewH: rt.DEFAULT_SIGNATURE_HEIGHT, strokes: [], existingPaths: []});
			if (await openAsPdf(await rt.stageMarkdown(inspected), filename, flow, inspected.charts)) tellOfPaper(inspected);
			return;
		}
		closePdfSession();
		tellOfPaper(inspected);
		self.docKind = kind;
		self.rawBytes = rawBytes;
		self.docName = String(filename || rt.defaultFilenameForKind(kind));
		self.pagesHost = null;
		self.docHost = null;
		self.pdfZoom = 1;
		self.pdfBaseWidth = 0;

		const parsedById = new Map((inspected.boxes || []).map(b => [b.id, b]));
		const sourceBoxes = Array.isArray(options.presetBoxes) && options.presetBoxes.length
			? options.presetBoxes.map(pb => {
				const orig = parsedById.get(pb.id);
				return {
					id: pb.id,
					label: pb.label ?? orig?.label ?? '',
					viewW: pb.viewW || orig?.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
					viewH: pb.viewH || orig?.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
					widthPct: pb.widthPct ?? orig?.widthPct ?? 60,
					offsetPct: pb.offsetPct ?? orig?.offsetPct ?? 0,
					strokes: orig?.strokes ? cloneStrokes(orig.strokes) : [],
					existingPaths: orig?.existingPaths ? orig.existingPaths.slice() : [],
					signedAt: orig?.signedAt || null,
					signer: orig?.signer || '',
					signed: orig?.signed,
				};
			})
			: (inspected.boxes || []);

		const blocks = (inspected.blocks || []).slice();
		if (!sourceBoxes.length && !optionsIsReopen) {
			sourceBoxes.push({
				id: 'sig-1',
				label: 'Signature',
				viewW: rt.DEFAULT_SIGNATURE_WIDTH,
				viewH: rt.DEFAULT_SIGNATURE_HEIGHT,
				widthPct: 60,
				offsetPct: 0,
				strokes: [],
				existingPaths: [],
				signedAt: null,
			});
			blocks.push({type: 'signature-slot', boxId: 'sig-1'});
		}

		self.boxes = sourceBoxes.map(entry => ({
			id: entry.id,
			label: entry.label || '',
			viewW: entry.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
			viewH: entry.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
			widthPct: entry.widthPct ?? 60,
			offsetPct: entry.offsetPct ?? 0,
			heightPx: Math.round((entry.viewH || rt.DEFAULT_SIGNATURE_HEIGHT) * 0.95),
			strokes: Array.isArray(entry.strokes) ? cloneStrokes(entry.strokes) : [],
			rawPadStrokes: null,
			existingPaths: Array.isArray(entry.existingPaths) ? entry.existingPaths.slice() : [],
			signedAt: entry.signedAt || null,
			signer: entry.signer || '',
			lost: entry.signed === true && !entry.strokes?.length && !entry.existingPaths?.length,
		}));
		self.activeId = '';
		showSurface('document', flow);
		holdSigned();
		renderStructuredStage(blocks, self.boxes);
		self.stage.scrollTop = 0;
		self.stage.scrollLeft = 0;
		self.pdfBaseWidth = self.docHost?.getBoundingClientRect().width || 0;
		updateBar();
		if (flow === 'pathway2') {
			self.p2Links.clear();
			setComposeAlert(self.p2Alert, '');
			await refreshPathwayTwoAuthState();
		}
		return true;
	}

	async function drawOraToCanvas(canvas, imageBytes, imageCodec, width, height) {
		canvas.width = width;
		canvas.height = height;
		const ctx = canvas.getContext('2d');
		ctx.fillStyle = '#ffffff';
		ctx.fillRect(0, 0, width, height);
		const url = URL.createObjectURL(new Blob([imageBytes], {type: imageCodec}));
		try {
			await new Promise((res, rej) => {
				const img = new Image();
				img.onload = () => {
					ctx.drawImage(img, 0, 0, width, height);
					res();
				};
				img.onerror = rej;
				img.src = url;
			});
		} catch (_) {
			if (imageCodec === 'image/png') {
				const decoded = await runtime().decodePngRgba(imageBytes);
				ctx.putImageData(new ImageData(new Uint8ClampedArray(decoded.rgba), decoded.width, decoded.height), 0, 0);
			}
		} finally {
			URL.revokeObjectURL(url);
		}
	}

	async function openOra(blobOrBytes, filename = 'document.ora', options = {}) {
		const rt = runtime();
		const self = ensureShell();
		const rawBytes = blobOrBytes instanceof Uint8Array
			? blobOrBytes
			: new Uint8Array(await blobOrBytes.arrayBuffer());
		const flow = options.flow || 'none';
		const ora = await rt.inspectSignatureDocument({kind: 'ora', filename, bytes: rawBytes});
		closePdfSession();
		self.docKind = 'ora';
		self.rawBytes = rawBytes;
		self.pdfBytes = rawBytes;
		self.pdfName = String(filename || 'document.ora');
		self.pdfPages = [];
		self.boxes = [];
		self.textBoxes = [];
		self.activeTextId = '';
		self.docHost = null;
		self.pdfZoom = 1;

		showSurface('ora', flow);
		holdSigned();
		self.stage.replaceChildren();
		if (flow === 'pathway2') self.stage.append(self.p2Dock);
		const pagesHost = make('div', 'rapier-signature-pages');
		self.pagesHost = pagesHost;
		self.stage.append(pagesHost);

		const pageNode = make('div', 'rapier-signature-page');
		pageNode.dataset.pageIndex = '0';
		pageNode.style.setProperty('--page-w-pt', String(ora.width));
		const canvas = make('canvas');
		pageNode.append(canvas);
		pagesHost.append(pageNode);
		await drawOraToCanvas(canvas, ora.imageBytes, ora.imageCodec, ora.width, ora.height);

		const pageRecord = {
			pageIndex: 0,
			widthPt: ora.width,
			heightPt: ora.height,
			node: pageNode,
			canvas,
		};
		self.pdfPages.push(pageRecord);

		const sourceBoxes = Array.isArray(options.presetBoxes) && options.presetBoxes.length
			? options.presetBoxes
			: (ora.boxes || []);
		let boxSeq = 1;
		for (const det of sourceBoxes) {
			const box = {
				id: det.id || ('ora-sig-' + (boxSeq++)),
				pageIndex: 0,
				xPt: det.x ?? det.xPt ?? Math.round(ora.width * 0.12),
				yPt: det.y ?? det.yPt ?? Math.round(ora.height * 0.72),
				wPt: det.width ?? det.wPt ?? Math.min(220, Math.round(ora.width * 0.45)),
				hPt: Math.max(det.height ?? det.hPt ?? 48, 20),
				label: det.label || '',
				viewW: det.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
				viewH: det.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
				strokes: Array.isArray(det.strokes) ? cloneStrokes(det.strokes) : [],
				rawPadStrokes: null,
				existingPaths: Array.isArray(det.existingPaths) ? det.existingPaths.slice() : [],
				signedAt: det.signedAt || null,
			};
			syncPdfBoxViewSize(box);
			self.boxes.push(box);
			const el = attachBoxWidget(box);
			applyPdfBoxPosition(box, pageRecord);
			pageNode.append(el);
		}

		pageNode.addEventListener('dblclick', event => {
			if (event.target.closest('.rapier-signature-box')) return;
			const rect = pageNode.getBoundingClientRect();
			const defW = clamp(Math.round(ora.width * 0.4), 48, Math.max(48, ora.width - 16));
			const defH = clamp(Math.round(defW * 0.28), 24, Math.max(24, ora.height - 16));
			const xPt = clamp(((event.clientX - rect.left) / Math.max(1, rect.width)) * ora.width - defW / 2, 8, Math.max(8, ora.width - defW - 8));
			const yPt = clamp(((event.clientY - rect.top) / Math.max(1, rect.height)) * ora.height - defH / 2, 8, Math.max(8, ora.height - defH - 8));
			addPdfBox(0, {x: xPt, y: yPt, width: defW, height: defH}, {open: true});
		});

		if (!self.boxes.length && !optionsIsReopen) {
			const defW = clamp(Math.round(ora.width * 0.45), 48, Math.max(48, ora.width - 16));
			const defH = clamp(Math.round(defW * 0.28), 24, Math.max(24, ora.height - 16));
			addPdfBox(0, {
				x: clamp(Math.round(ora.width * 0.12), 8, Math.max(8, ora.width - defW - 8)),
				y: clamp(Math.round(ora.height * 0.72), 8, Math.max(8, ora.height - defH - 8)),
				width: defW,
				height: defH,
				label: 'Signature',
			}, {open: false});
		}

		self.activeId = '';
		self.stage.scrollTop = 0;
		self.stage.scrollLeft = 0;
		self.pdfBaseWidth = pagesHost.getBoundingClientRect().width || 0;
		updateBar();
		if (flow === 'pathway2') {
			self.p2Links.clear();
			setComposeAlert(self.p2Alert, '');
			await refreshPathwayTwoAuthState();
		}
		return true;
	}

	function addPdfBox(pageIndex, rect = {}, {open = true} = {}) {
		if (!view || !isPageMode(view.mode)) return null;
		const rt = runtime();
		const page = view.pdfPages[pageIndex] || view.pdfPages[0];
		if (!page) return null;
		const id = 'pdf-sig-' + (view.boxes.length + 1) + '-' + Date.now().toString(36);
		const box = {
			id,
			pageIndex: page.pageIndex,
			xPt: rect.x ?? 72,
			yPt: rect.y ?? Math.round(page.heightPt * 0.75),
			wPt: rect.width ?? 180,
			hPt: rect.height ?? 46,
			label: rect.label || '',
			viewW: rt.DEFAULT_SIGNATURE_WIDTH,
			viewH: rt.DEFAULT_SIGNATURE_HEIGHT,
			strokes: [],
			rawPadStrokes: null,
			existingPaths: [],
			signedAt: null,
			freeSpot: Boolean(rect.freeSpot),
		};
		syncPdfBoxViewSize(box);
		view.boxes.push(box);
		const el = attachBoxWidget(box);
		applyPdfBoxPosition(box, page);
		page.node.append(el);
		updateBar();
		if (open) openPad(box, {scroll: true});
		return box.id;
	}

	async function addBox(spec = {}) {
		if (!view || !view.open) return null;
		if (isPageMode(view.mode)) return addPdfBox(spec.pageIndex ?? (view.pdfPages.length - 1), spec, {open: spec.open !== false});
		const rt = runtime();
		const widthPct = spec.widthPct ?? 60;
		const offsetPct = spec.offsetPct ?? 0;
		if (view.mode === 'document') {
			const record = {
				id: spec.id || ('sig-' + (view.boxes.length + 1) + '-' + Date.now().toString(36)),
				assetLabel: '',
				label: spec.label ?? 'Signature',
				viewW: spec.viewW || rt.DEFAULT_SIGNATURE_WIDTH,
				viewH: spec.viewH || rt.DEFAULT_SIGNATURE_HEIGHT,
				widthPct,
				offsetPct,
				heightPx: Math.round((spec.viewH || rt.DEFAULT_SIGNATURE_HEIGHT) * 0.95),
				strokes: [],
				rawPadStrokes: null,
				existingPaths: [],
				signedAt: null,
				freeSpot: Boolean(spec.freeSpot),
			};
			view.boxes.push(record);
			const doc = view.stage.querySelector('.rapier-signature-doc');
			if (doc) doc.append(buildMarkdownSlot(record));
			updateBar();
			if (spec.open !== false) openPad(record, {scroll: true});
			return record.id;
		}
		const synced = await syncCurrentMarkdownBoxes(view.markdown);
		const added = await rt.addMarkdownSignatureBox(synced, {
			id: spec.id,
			label: spec.label ?? '',
			layout: {width: widthPct, ...(offsetPct ? {x: offsetPct} : {})},
		});
		view.markdown = added.source;
		const entry = rt.findMarkdownSignatureBoxes(view.markdown).find(x => x.id === added.id);
		const record = {
			id: added.id,
			assetLabel: entry?.assetLabel || '',
			label: entry?.box.label || spec.label || '',
			viewW: rt.DEFAULT_SIGNATURE_WIDTH,
			viewH: rt.DEFAULT_SIGNATURE_HEIGHT,
			widthPct,
			offsetPct,
			heightPx: Math.round(rt.DEFAULT_SIGNATURE_HEIGHT * 0.95),
			strokes: [],
			rawPadStrokes: null,
			existingPaths: [],
			signedAt: null,
			freeSpot: Boolean(spec.freeSpot),
			added: true,
		};
		record.came = inkOf(record);
		record.shape = shapeOf(record);
		view.boxes.push(record);
		const doc = view.stage.querySelector('.rapier-signature-doc');
		if (doc) doc.append(buildMarkdownSlot(record));
		updateBar();
		if (spec.open !== false) openPad(record, {scroll: true});
		return record.id;
	}

	function deleteBox(id) {
		if (!view || !view.open) return false;
		const idx = view.boxes.findIndex(b => b.id === id);
		if (idx < 0) return false;
		const [removed] = view.boxes.splice(idx, 1);
		if (view.mode === 'markdown') {
			const res = runtime().removeMarkdownSignatureBox(view.markdown, id);
			if (res) view.markdown = res.source;
			view.dropped?.push(id);
			removed.slotEl?.remove();
		} else if (view.mode === 'document') {
			removed.slotEl?.remove();
		} else {
			removed.el?.remove();
		}
		if (view.activeId === id) {
			if (view.pad) closePad();
			else setActiveBox('', {scroll: false});
		}
		updateBar();
		return true;
	}

	function moveBox(id, spec = {}) {
		const box = view?.boxes.find(b => b.id === id);
		if (!box) return false;
		if (isPageMode(view.mode)) {
			const page = view.pdfPages[box.pageIndex];
			if (Number.isFinite(spec.x)) box.xPt = clamp(spec.x, 0, page.widthPt - box.wPt);
			if (Number.isFinite(spec.y)) box.yPt = clamp(spec.y, 0, page.heightPt - box.hPt);
			applyPdfBoxPosition(box, page);
		} else if (Number.isFinite(spec.offsetPct)) {
			box.offsetPct = Math.round(clamp(spec.offsetPct, 0, 100 - (box.widthPct || 60)));
			if (box.slotEl) box.slotEl.style.marginLeft = box.offsetPct ? box.offsetPct + '%' : '';
		}
		return true;
	}

	function resizeBox(id, spec = {}) {
		const box = view?.boxes.find(b => b.id === id);
		if (!box) return false;
		if (isPageMode(view.mode)) {
			const page = view.pdfPages[box.pageIndex];
			if (Number.isFinite(spec.width)) box.wPt = clamp(spec.width, 48, page.widthPt - box.xPt);
			if (Number.isFinite(spec.height)) box.hPt = clamp(spec.height, 20, page.heightPt - box.yPt);
			applyPdfBoxPosition(box, page);
			if (box.rawPadStrokes?.length) box.strokes = fitStrokesToBox(box.rawPadStrokes, box, view.mode);
			redrawBoxSvg(box);
		} else if (Number.isFinite(spec.widthPct)) {
			box.widthPct = Math.round(clamp(spec.widthPct, 20, 100 - (box.offsetPct || 0)));
			if (box.slotEl) box.slotEl.style.width = box.widthPct + '%';
		}
		return true;
	}

	async function withMyBoxes(text) {
		const rt = runtime(), boxes = view.boxes.slice(), known = () => new Set(rt.findMarkdownSignatureBoxes(text).map(row => row.id));
		for (const id of view.dropped) text = rt.removeMarkdownSignatureBox(text, id)?.source ?? text;
		for (const box of boxes) {
			if (inkOf(box) === box.came && shapeOf(box) === box.shape && !box.added) continue;
			const signed = isBoxSigned(box), layout = {width: box.widthPct || 60, ...(box.offsetPct ? {x: box.offsetPct} : {})};
			const spec = {label: box.label, width: box.viewW, height: box.viewH, signed, date: signed ? box.signedAt || todayIso() : '', strokes: box.strokes, paths: box.existingPaths, layout};
			if (!known().has(box.id)) {
				const line = rt.detectMarkdownSignatures(text).find(row => row.id === box.id);
				text = line ? await rt.applyDetectedMarkdownBoxes(text, [line]) : (await rt.addMarkdownSignatureBox(text, {id: box.id, label: box.label, layout})).source;
			}
			text = (await rt.updateMarkdownSignatureBox(text, box.id, spec))?.source ?? text;
		}
		return text;
	}

	function lineSplices(before, next) {
		const a = before.match(/[^\n]*\n|[^\n]+$/g) || [], b = next.match(/[^\n]*\n|[^\n]+$/g) || [], rows = [];
		for (let i = 0, j = 0, pos = 0; i < a.length || j < b.length;) {
			if (a[i] === b[j]) { pos += a[i].length; i++; j++; continue; }
			let to = i, at = -1;
			while (to < a.length && (!a[to].trim() || (at = b.indexOf(a[to], j)) < 0)) to++;
			if (to >= a.length) at = b.length;
			const removed = a.slice(i, to).join(''), inserted = b.slice(j, at).join('');
			rows.push({pos, removed, inserted});
			pos += removed.length; i = to; j = at;
		}
		return rows.reverse();
	}

	async function syncCurrentMarkdownBoxes(md) {
		const rt = runtime();
		let next = md;
		for (const box of view?.boxes || []) {
			if (box.lost) continue;
			const signed = isBoxSigned(box);
			const layout = {width: box.widthPct || 60, ...(box.offsetPct ? {x: box.offsetPct} : {})};
			const updated = await rt.updateMarkdownSignatureBox(next, box.id, {
				label: box.label,
				width: box.viewW,
				height: box.viewH,
				signed,
				date: signed ? (box.signedAt || todayIso()) : '',
				strokes: box.strokes,
				...(box.existingPaths.length && !box.strokes.length ? {paths: box.existingPaths} : {}),
				layout,
			});
			if (updated) next = updated.source;
		}
		return next;
	}

	async function finishClientLinkSigning() {
		const self = ensureShell();
		const rt = runtime();
		const session = self.linkSession;
		if (!session || !self.boxes.some(isBoxSigned)) return false;
		const signedAt = new Date().toISOString();
		const signerName = rt.cleanSignerName(self.nameInput.value), signerLanguage = rt.pageLanguage();
		if (!signerName) { self.nameInput.setAttribute('aria-invalid', 'true'); self.nameInput.focus(); return false; }

		if (session.pathway === 1) {
			const cleanBoxes = self.boxes.filter(isBoxSigned).map((b, idx) => ({
				id: String(b.id || ('sig-' + (idx + 1))),
				...(b.label ? {label: String(b.label).slice(0, 160)} : {}),
				viewW: Math.round(b.viewW || rt.DEFAULT_SIGNATURE_WIDTH),
				viewH: Math.round(b.viewH || rt.DEFAULT_SIGNATURE_HEIGHT),
				widthPct: Math.round(b.widthPct ?? 60),
				offsetPct: Math.round(b.offsetPct ?? 0),
				strokes: rt.normalizeSignatureStrokes(b.strokes),
			}));
			await makeSignedCopy(async () => ({name: 'signed-document.pdf', bytes: await rt.buildSignedMarkdownPdf({
				markdown: session.markdown,
				boxes: cleanBoxes,
				signedAt,
				documentSha256: session.documentSha256,
				signerName,
				signerLanguage,
			})}));

			const ciphertext = await rt.encryptSignaturePayload({
				key: session.key,
				id: session.id,
				boxes: cleanBoxes,
				signedAt,
				documentSha256: session.documentSha256,
				signerName,
				signerLanguage,
			});
			const bodyJson = JSON.stringify({ciphertext});
			const queueItem = {
				id: session.id,
				url: `/signature/s/${session.id}`,
				contentType: 'application/json',
				isText: true,
				bodyB64: rt.toBase64Url(encoder.encode(bodyJson)),
			};
			await deliverOrQueueClientUpload(queueItem, signedAt);
			return true;
		}

		const pageLike = isPageMode(self.mode);
		const cleanBoxes = self.boxes.filter(isBoxSigned).map((b, idx) => ({
			id: String(b.id || ('sig-' + (idx + 1))),
			label: b.label || '',
			viewW: Math.round(b.viewW || rt.DEFAULT_SIGNATURE_WIDTH),
			viewH: Math.round(b.viewH || rt.DEFAULT_SIGNATURE_HEIGHT),
			widthPct: Math.round(b.widthPct ?? 60),
			offsetPct: Math.round(b.offsetPct ?? 0),
			...(pageLike ? {
				pageIndex: b.pageIndex ?? 0,
				x: b.xPt,
				y: b.yPt,
				width: b.wPt,
				height: b.hPt,
			} : {}),
			strokes: rt.normalizeSignatureStrokes(b.strokes),
		}));
		const origBytes = session.bytes || self.rawBytes || self.pdfBytes || encoder.encode(session.markdown || '');
		const built = await rt.buildSignedDocument({
			kind: session.kind || self.docKind,
			filename: session.filename || (pageLike ? self.pdfName : self.docName),
			originalBytes: origBytes,
			metaBoxes: session.boxes || [],
			sigBoxes: cleanBoxes,
			signedAt,
			documentSha256: session.documentSha256,
			signerName,
			signerLanguage,
		});
		self.lastSavedPdf = {name: built.filename, bytes: built.bytes, kind: built.kind};
		self.signedCopyLater = null;

		if (session.provider === 'icloud' || session.provider === 'onedrive' || session.provider === 'dropbox') {
			const ciphertext = await rt.encryptSignaturePayload({
				key: session.key,
				id: session.id,
				boxes: cleanBoxes,
				signedAt,
				documentSha256: session.documentSha256,
				signerName,
				signerLanguage,
			});
			const bodyJson = JSON.stringify({ciphertext});
			const queueItem = {
				id: session.id,
				url: `/signature/s/${session.id}`,
				contentType: 'application/json',
				isText: true,
				bodyB64: rt.toBase64Url(encoder.encode(bodyJson)),
			};
			await deliverOrQueueClientUpload(queueItem, signedAt);
			return true;
		}

		const encCopy = await rt.encryptPathwayTwoSignedCopy({
			key: session.key,
			id: session.id,
			kind: built.kind,
			filename: built.filename,
			signedAt,
			documentSha256: session.documentSha256,
			boxes: cleanBoxes,
			signedBytes: built.bytes,
			signerName,
			open: built.open,
		});
		const queueItem = {
			id: session.id,
			url: `${session.workerOrigin}/signature/s/${session.id}`,
			contentType: 'application/octet-stream',
			isText: false,
			bodyB64: rt.toBase64Url(encCopy),
		};
		await deliverOrQueueClientUpload(queueItem, signedAt);
		return true;
	}

	async function deliverOrQueueClientUpload(queueItem, signedAt) {
		const item = {...queueItem, signedAt};
		settledUploads.delete(item.id);
		pendingQueue.set(item.id, item);
		persistQueue();
		uploadRetryCount = 0;
		showUploadOutcome(item, await sendQueuedItem(item));
		scheduleUploadRetry();
	}

	async function resumeClientUpload(session) {
		const settled = settledUploads.get(session.id);
		const item = settled?.item || pendingQueue.get(session.id);
		if (!item) return false;
		const self = ensureShell();
		if (self.clientDoneId !== item.id || !self.lastSavedPdf) await makeSignedCopy(() => rebuildSignedCopy(session, item)).catch(() => {});
		showUploadOutcome(item, settledUploads.get(item.id)?.outcome || await sendQueuedItem(item));
		scheduleUploadRetry();
		return true;
	}

	async function makeSignedCopy(make) {
		const self = ensureShell();
		self.lastSavedPdf = self.signedCopyLater = null;
		try { self.lastSavedPdf = await make(); }
		catch (error) {
			if (error?.code !== 'font_unavailable') throw error;
			self.signedCopyLater = make;
		}
	}

	async function downloadSignedCopy() {
		const self = view, later = self.signedCopyLater;
		if (!self.lastSavedPdf && later) {
			const made = await later();
			if (self.signedCopyLater !== later) return;
			self.lastSavedPdf = made;
			self.signedCopyLater = null;
		}
		const safari = !globalThis.RapierPlatform?.files?.exportArtifact && (/iPhone|iPad|iPod/.test(navigator.userAgent) || navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
		if (self.lastSavedPdf) await (safari ? saveOrSharePdf : triggerPdfDownload)(self.lastSavedPdf.name, self.lastSavedPdf.bytes, self.lastSavedPdf.kind || '');
	}

	async function rebuildSignedCopy(session, item) {
		const rt = runtime();
		const body = rt.fromBase64Url(item.bodyB64);
		if (!item.isText) {
			const copy = await rt.decryptPathwayTwoSignedCopy({key: session.key, id: session.id, encryptedBytes: body});
			return {name: copy.filename, bytes: copy.signedBytes || copy.signedPdfBytes, kind: copy.kind || ''};
		}
		const {ciphertext} = JSON.parse(new TextDecoder().decode(body));
		const signed = await rt.decryptSignaturePayload({key: session.key, id: session.id, ciphertext});
		const facts = {signedAt: signed.signedAt, documentSha256: signed.documentSha256, signerName: signed.signerName, signerLanguage: signed.signerLanguage};
		if (session.pathway === 1) {
			return {name: 'signed-document.pdf', bytes: await rt.buildSignedMarkdownPdf({markdown: session.markdown, boxes: signed.boxes, ...facts})};
		}
		const doc = await readProviderDocument(session);
		const built = await rt.buildSignedDocument({kind: doc.kind, filename: doc.filename, originalBytes: doc.bytes || doc.pdfBytes,
			metaBoxes: doc.boxes || [], sigBoxes: signed.boxes, ...facts});
		return {name: built.filename, bytes: built.bytes, kind: built.kind};
	}

	function readProviderDocument(session) {
		const rt = runtime();
		return session.provider === 'icloud'
			? rt.readAppleClientDocument({id: session.id, key: session.key, ...linkReach('icloud')})
			: rt[OWN_STORAGE[session.provider].read]({id: session.id, key: session.key, share: session.share, expiresAt: session.expiresAt});
	}

	function finishFromButton() { sayFontTrouble(finishSigning()); }

	function sayFontTrouble(work) {
		work.catch(error => {
			if (error?.code !== 'font_unavailable') throw error;
			if (typeof showToast === 'function') showToast(error.message, 'error');
			announce(told(error.message));
		});
	}

	async function finishSigning() {
		if (!view || !view.open) return false;
		if (view.pad && (view.pad.strokes.length > 0 || view.pad.existingPaths.length > 0)) placePad();
		closePad();
		if (view.flow === 'pathway1-preview') {
			await togglePathwayOnePreview();
			return true;
		}
		if (view.flow === 'client-link') {
			return await finishClientLinkSigning();
		}
		if (view.boxes.length && view.boxes.every(box => box.lost)) {
			closeView();
			return true;
		}
		const rt = runtime();
		if (view.mode === 'ora' || view.mode === 'document') {
			const pageLike = isPageMode(view.mode);
			const signedAt = new Date().toISOString();
			const origBytes = view.rawBytes || view.pdfBytes || new Uint8Array(0);
			const docSha = await rt.sha256Hex(origBytes);
			const cleanBoxes = view.boxes.filter(isBoxSigned).map((b, idx) => ({
				id: String(b.id || ('sig-' + (idx + 1))),
				label: b.label || '',
				viewW: Math.round(b.viewW || rt.DEFAULT_SIGNATURE_WIDTH),
				viewH: Math.round(b.viewH || rt.DEFAULT_SIGNATURE_HEIGHT),
				widthPct: Math.round(b.widthPct ?? 60),
				offsetPct: Math.round(b.offsetPct ?? 0),
				...(pageLike ? {pageIndex: b.pageIndex ?? 0, x: b.xPt, y: b.yPt, width: b.wPt, height: b.hPt} : {}),
				strokes: b.strokes,
			}));
			const built = await rt.buildSignedDocument({
				kind: view.docKind,
				filename: pageLike ? view.pdfName : view.docName,
				originalBytes: origBytes,
				metaBoxes: [],
				sigBoxes: cleanBoxes,
				signedAt,
				documentSha256: docSha,
			});
			view.lastSavedPdf = {name: built.filename, bytes: built.bytes, kind: built.kind};
			const exported = await triggerPdfDownload(built.filename, built.bytes, built.kind);
			if (exported === false) return false;
			optionsIsReopen = true;
			try {
				if (built.kind === 'ora') await openOra(built.bytes, built.filename, {flow: 'none'});
				else await openStructuredDocument(built.bytes, built.filename, {kind: built.kind, flow: 'none'});
			} finally {
				optionsIsReopen = false;
			}
			announce('Document signed');
			return true;
		}

		if (view.mode === 'pdf') {
			setActiveTextBox('');
			const signedAt = new Date().toISOString();
			const docSha = await rt.sha256Hex(view.pdfBytes);
			const placements = view.boxes.filter(isBoxSigned).map(box => ({
				pageIndex: box.pageIndex,
				x: box.xPt,
				y: box.yPt,
				width: box.wPt,
				height: box.hPt,
				svgWidth: box.viewW,
				svgHeight: box.viewH,
				namePlaces: namePlacesFor(box),
				id: box.id,
				label: view.lettersBase?.bytes === view.pdfBytes ? box.label : '',
				strokes: box.strokes,
			}));
			const textPlacements = (view.textBoxes || [])
				.filter(t => t.isFormField ? t.dirty : t.text.trim().length > 0)
				.map(t => ({
					pageIndex: t.pageIndex,
					x: t.xPt,
					y: t.yPt,
					width: t.wPt,
					height: t.hPt,
					fontSize: t.fontSizePt,
					text: t.text,
					isFormField: t.isFormField,
					multiline: t.multiline,
					lines: t.lines,
					dirty: t.dirty,
					annotObjNum: t.annotObjNum,
				}));
			const hasChanges = placements.length > 0 || textPlacements.length > 0;
			const signerName = placements.length ? rt.cleanSignerName(view.nameInput.value) : '';
			if (placements.length && !signerName) { view.nameInput.setAttribute('aria-invalid', 'true'); view.nameInput.focus(); return false; }
			const signedBytes = hasChanges
				? await rt.writeSignedPdf(view.pdfBytes, placements, {signedAt, documentSha256: docSha, signerName, signerLanguage: rt.pageLanguage()}, textPlacements)
				: view.pdfBytes.slice();
			const stem = String(view.pdfName || 'document.pdf').replace(/\.pdf$/i, '') || 'document';
			const outName = stem + (placements.length && !stem.endsWith('-signed') ? '-signed.pdf' : '.pdf');
			view.lastSavedPdf = {name: outName, bytes: signedBytes};
			const savedFlow = view.flow;
			const exported = savedFlow === 'sign-own'
				? await saveOrSharePdf(outName, signedBytes)
				: await triggerPdfDownload(outName, signedBytes);
			if (exported === false) return false;
			if (hasChanges || savedFlow !== 'sign-own') {
				optionsIsReopen = true;
				try { await openPdf(signedBytes, outName, {flow: savedFlow === 'sign-own' ? 'sign-own' : 'none'}); }
				finally { optionsIsReopen = false; }
			}
			if (placements.length) announce('Document signed');
			return true;
		}

		if (view.mode === 'markdown') {
			if (await followDocument()) return finishSigning();
			if (goToUnseen()) { heldBack(); return false; }
			const now = () => typeof _rapierSourceText === 'function' ? _rapierSourceText() : '', shown = view.shownSource;
			const next = shown === null ? await syncCurrentMarkdownBoxes(view.markdown) : await withMyBoxes(shown), other = elsewhere(), before = other ? shown : now();
			const {still} = view, waited = waitingSignature()?.kept.times || 0;
			if (shown !== null && !still && before !== shown) return finishSigning();
			const seen = typeof rapier === 'undefined' ? null : rapier.undo?.ledger?.at(-1)?.transaction;
			const door = _rapierSignatureDoor;
			let kept = false;
			if (door) door.committing = true;
			try {
				if (other && next !== before) {
					if (await rapierOpenPlatformPayload({text: next, name: view.docName, transient: true}) !== true) return false;
				} else if (next !== before) {
					let committed = false;
					if (typeof _rapierCommitSourceProjection === 'function') {
						try { committed = await _rapierCommitSourceProjection(lineSplices(before, next), still ? 'document.signed_aside' : 'document.signature') === true; } catch (_) { committed = false; }
					}
					if (!committed && shown !== null && now() !== (still ? before : shown)) return false;
					if (!committed && typeof rapierOpenPlatformPayload === 'function') {
						const curName = typeof rapier !== 'undefined' ? rapier?.document?.filename || 'signed.md' : 'signed.md';
						await rapierOpenPlatformPayload({text: next, name: curName, transient: true});
					}
					kept = committed;
				}
				if (typeof rapierFlushDirty === 'function') {
					try { await rapierFlushDirty({snapshot: true, durable: true}); } catch (_) {}
				}
				try { if (kept) globalThis.RapierAgentBrowser?.keepSigned?.(shown, {seen: seen?.remoteTransactionId || seen?.id || '', times: waited + (view.held || 0)}); globalThis.RapierAgentBrowser?.refresh?.(); } catch (_) {}
				const fname = typeof rapier !== 'undefined' ? rapier?.document?.filename || '' : '';
				const after = typeof _rapierSourceText === 'function' ? _rapierSourceText() : next;
				if (door) {
					const hasEmpty = door.hasEmptySignatureBox(after);
					door.dismissedKey = String(fname) + ':' + String(after).length + ':' + (hasEmpty ? '1' : '0');
				}
			} finally {
				if (door) door.committing = false;
			}
			document.getElementById('toast-root')?._rapierDismissNoticeId?.('signature-waits');
			closeView();
			if (typeof rapier !== 'undefined' && globalThis.RapierPlatform?.files?.keptNote?.(String(rapier.identity.authority || ''))) {
				const saved = await Promise.resolve(globalThis.RapierKeptSave.save({quiet: true, returnReceipt: true})).catch(() => null);
				if (saved?.saved !== true) { globalThis.RapierKeptSave.failed(saved); return true; }
			}
			announce('Document signed');
			return true;
		}
		closeView();
		return true;
	}

	const LINK_BROKEN = new Set(['invalid_fragment', 'invalid_base64url', 'invalid_key', 'invalid_id', 'decrypt_failed']);
	const LINK_SAID = new Set(['expired', 'not_found', 'too_large', 'rate_limited', 'throttled', 'quota_exceeded', 'quota', 'permission', 'provider', 'font_unavailable']);
	function linkTrouble(err, words) {
		if (LINK_BROKEN.has(err?.code)) return {broken: true, state: 'Invalid link', alert: ''};
		if (LINK_SAID.has(err?.code)) return {broken: false, state: 'Unavailable', alert: told(err.message || words)};
		return {broken: false, state: 'Unavailable', alert: told(navigator.onLine === false ? 'You\u2019re offline.' : words)};
	}

	function offerSendOn(openBoxes) {
		view.openBoxes = Array.isArray(openBoxes) ? openBoxes : [];
		view.statusSendBtn.hidden = !view.openBoxes.length;
	}

	async function sendOn() {
		const paper = view?.lastSavedPdf, presetBoxes = view?.openBoxes;
		if (!paper || !presetBoxes?.length) return;
		const provider = view.linkSession?.provider;
		if (provider) view.p2PreferredProvider = provider;
		await openChosen(new File([paper.bytes], paper.name, {type: runtime().mimeForSignatureFormat(paper.name, paper.kind)}), {pathwayTwo: true, presetBoxes});
	}

	async function refreshStatusLink() {
		const self = ensureShell();
		const rt = runtime();
		const session = self.linkSession;
		if (!session || session.role !== 'status') return false;

		showSurface('status', 'status-link');
		offerSendOn(null);
		self.statusAlert.hidden = true;
		setStatusNote('');
		self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;

		const store = session.pathway === 2 ? senderStore(session.provider) : null;
		if (store) {
			const appleTarget = await store.target();
			if (!store.ok(appleTarget)) {
				self.statusState.textContent = store.signInText;
				self.statusTime.hidden = true;
				store.signInBtn(self).hidden = false;
				self.statusDownloadBtn.hidden = true;
				self.statusRefreshBtn.hidden = true;
				self.statusDeleteBtn.hidden = true;
				return false;
			}
			try {
				const picked = await rt[store.pickup]({
					target: appleTarget,
					id: session.id,
					key: session.key,
					senderToken: session.senderToken,
					filename: session.filename,
					...linkReach(session.provider),
				});
				if (picked.status === 'Expired' || picked.status === 'Signed') void rt.dropSigningLinkFromApps?.(session.id);
				if (picked.status === 'Expired') {
					self.statusState.textContent = 'Expired';
					setStatusNote('This link expired. Send the document again for a new one.');
					self.statusTime.hidden = true;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = true;
					self.statusDeleteBtn.hidden = true;
					return true;
				}
				if (picked.status !== 'Signed') {
					self.statusState.textContent = 'Waiting';
					setStatusNote('Waiting for the signature. Refresh to check again.');
					self.statusTime.hidden = true;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = false;
					self.statusDeleteBtn.hidden = false;
					return true;
				}
				self.lastSavedPdf = {name: picked.filename, bytes: picked.signedBytes || picked.signedPdfBytes, kind: picked.kind || ''};
				self.statusState.textContent = 'Signed';
				self.statusTime.textContent = formatSignedTimestamp(picked.signedAt);
				self.statusTime.dataset.signedAt = picked.signedAt || '';
				self.statusTime.hidden = !picked.signedAt;
				setStatusNote(store.saved(rt));
				offerSendOn(picked.openBoxes);
				self.statusDownloadBtn.hidden = false;
				self.statusRefreshBtn.hidden = true;
				self.statusDeleteBtn.hidden = true;
				return true;
			} catch (err) {
				if (err?.code === 'auth') {
					if (appleTarget?.__ownSigningApple) saveOwnAppleSession(null);
					self.statusState.textContent = store.signInText;
					self.statusTime.hidden = true;
					store.signInBtn(self).hidden = false;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = true;
					self.statusDeleteBtn.hidden = true;
					self.statusAlert.textContent = told(err?.message) || store.auth(rt);
					self.statusAlert.hidden = false;
					return false;
				}
				if (err?.code === 'forbidden') {
					self.statusState.textContent = 'Denied';
					self.statusTime.hidden = true;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = true;
					self.statusDeleteBtn.hidden = true;
					return false;
				}
				const trouble = err?.code === 'tampered' ? {state: 'Unavailable', alert: told(err.message)} : linkTrouble(err, 'Could not check status.');
				self.statusState.textContent = trouble.state;
				self.statusTime.hidden = true;
				self.statusDownloadBtn.hidden = true;
				self.statusAlert.textContent = trouble.alert;
				self.statusAlert.hidden = !trouble.alert;
				self.statusRefreshBtn.hidden = trouble.broken === true;
				return false;
			}
		}

		const baseUrl = session.pathway === 2 ? session.workerOrigin : '';
		try {
			const res = await workerFetch(`${baseUrl}/signature/s/${session.id}`, {
				headers: {'X-Rapier-Sender': session.senderToken},
			});
			if (res.status === 404) {
				if (session.pathway === 2 && session.provider === 'cloudflare' && typeof rt.readCloudflareSignedCopy === 'function') {
					const cfTarget = await resolveCloudflareTarget().catch(() => null);
					if (cfTarget?.endpoint && cfTarget?.accessToken) {
						const saved = await rt.readCloudflareSignedCopy({target: cfTarget, id: session.id, fetch: workerFetch}).catch(() => null);
						if (saved) {
							self.lastSavedPdf = {name: saved.filename, bytes: saved.signedBytes || saved.signedPdfBytes, kind: saved.kind || ''};
							self.statusState.textContent = 'Signed';
							self.statusTime.textContent = formatSignedTimestamp(saved.signedAt);
							self.statusTime.dataset.signedAt = saved.signedAt || '';
							self.statusTime.hidden = !saved.signedAt;
							setStatusNote(rt.CLOUDFLARE_SIGNING_WORDS.savedToCloudflare);
							offerSendOn(saved.openBoxes);
							self.statusDownloadBtn.hidden = false;
							self.statusRefreshBtn.hidden = true;
							self.statusDeleteBtn.hidden = false;
							return true;
						}
					}
				}
				self.statusState.textContent = 'Expired';
				setStatusNote('This link expired. Send the document again for a new one.');
				self.statusTime.hidden = true;
				self.statusDownloadBtn.hidden = true;
				self.statusRefreshBtn.hidden = true;
				self.statusDeleteBtn.hidden = true;
				return true;
			}
			if (res.status === 403) {
				self.statusState.textContent = 'Denied';
				self.statusTime.hidden = true;
				self.statusDownloadBtn.hidden = true;
				self.statusRefreshBtn.hidden = true;
				self.statusDeleteBtn.hidden = true;
				return false;
			}
			if (!res.ok) throw new Error('Could not check status.');
			const data = await res.json();
			if (data.status !== 'Signed') {
				self.statusState.textContent = 'Waiting';
				setStatusNote('Waiting for the signature. Refresh to check again.');
				self.statusTime.hidden = true;
				self.statusDownloadBtn.hidden = true;
				self.statusRefreshBtn.hidden = false;
				self.statusDeleteBtn.hidden = false;
				return true;
			}
			let signedPdfBytes, openBoxes = null, signedAt = data.signedAt, outName = 'signed-document.pdf';
			if (session.pathway === 1) {
				const decrypted = await rt.decryptSignaturePayload({
					key: session.key,
					id: session.id,
					ciphertext: data.ciphertext,
				});
				signedAt = decrypted.signedAt || signedAt;
				signedPdfBytes = await rt.buildSignedMarkdownPdf({
					markdown: session.markdown,
					boxes: decrypted.boxes,
					signedAt: decrypted.signedAt,
					documentSha256: decrypted.documentSha256,
					signerName: decrypted.signerName,
					signerLanguage: decrypted.signerLanguage,
				});
			} else {
				const dlRes = await workerFetch(`${baseUrl}/signature/s/${session.id}`, {
					headers: {
						'X-Rapier-Sender': session.senderToken,
						Accept: 'application/octet-stream',
					},
				});
				if (!dlRes.ok) throw new Error('Could not download encrypted signed copy.');
				const encBytes = new Uint8Array(await dlRes.arrayBuffer());
				const decrypted = await rt.decryptPathwayTwoSignedCopy({
					key: session.key,
					id: session.id,
					encryptedBytes: encBytes,
				});
				signedAt = decrypted.signedAt || signedAt;
				outName = decrypted.filename || outName;
				signedPdfBytes = decrypted.signedPdfBytes;
				openBoxes = decrypted.openBoxes;
			}
			self.lastSavedPdf = {name: outName, bytes: signedPdfBytes, kind: rt.classifySignatureFormat(outName) || ''};
			self.statusState.textContent = 'Signed';
			self.statusTime.textContent = formatSignedTimestamp(signedAt);
			self.statusTime.dataset.signedAt = signedAt || '';
			self.statusTime.hidden = !signedAt;
			offerSendOn(openBoxes);
			self.statusDownloadBtn.hidden = false;
			self.statusRefreshBtn.hidden = true;
			self.statusDeleteBtn.hidden = false;
			return true;
		} catch (err) {
			const trouble = linkTrouble(err, 'Could not check status.');
			self.statusState.textContent = trouble.state;
			self.statusTime.hidden = true;
			self.statusDownloadBtn.hidden = true;
			self.statusAlert.textContent = trouble.alert;
			self.statusAlert.hidden = !trouble.alert;
			self.statusRefreshBtn.hidden = trouble.broken;
			return false;
		}
	}

	async function deleteStatusLink() {
		const self = ensureShell();
		const rt = runtime();
		const session = self.linkSession;
		if (!session || (session.role !== 'status' && session.role !== 'inbox')) return false;
		if (session.role === 'inbox') {
			try {
				const target = await resolveCloudflareTarget();
				if (target?.endpoint && target?.accessToken) {
					const out = await rt.deleteCloudflareSignedCopy({target, id: session.id, fetch: workerFetch});
					renderSignedMark(out);
					if (out?.waiting?.length) {
						return await openCloudflareSignedInbox(out.waiting[0].id);
					}
					self.lastSavedPdf = null;
					self.statusState.textContent = 'Deleted';
					offerSendOn(null);
					setStatusNote('');
					self.statusTime.hidden = true;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = true;
					self.statusDeleteBtn.hidden = true;
					return true;
				}
			} catch (_) {}
			self.statusAlert.textContent = 'Could not delete signature record.';
			self.statusAlert.hidden = false;
			return false;
		}
		const store = session.pathway === 2 ? senderStore(session.provider) : null;
		if (store) {
			try {
				const appleTarget = await store.target();
				if (!store.ok(appleTarget)) {
					store.signInBtn(self).hidden = false;
					self.statusAlert.textContent = store.auth(rt);
					self.statusAlert.hidden = false;
					return false;
				}
				const out = await rt[store.remove]({
					target: appleTarget,
					id: session.id,
					senderToken: session.senderToken,
					...linkReach(session.provider),
				});
				if (out?.deleted) {
					self.lastSavedPdf = null;
					self.statusState.textContent = 'Deleted';
					offerSendOn(null);
					self.statusTime.hidden = true;
					self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;
					self.statusDownloadBtn.hidden = true;
					self.statusRefreshBtn.hidden = true;
					self.statusDeleteBtn.hidden = true;
					return true;
				}
			} catch (_) {}
			self.statusAlert.textContent = 'Could not delete signature record.';
			self.statusAlert.hidden = false;
			return false;
		}
		const baseUrl = session.pathway === 2 ? session.workerOrigin : '';
		try {
			const res = await workerFetch(`${baseUrl}/signature/s/${session.id}`, {
				method: 'DELETE',
				headers: {'X-Rapier-Sender': session.senderToken},
			});
			if (res.ok || res.status === 404) {
				self.lastSavedPdf = null;
				self.statusState.textContent = 'Deleted';
				offerSendOn(null);
				self.statusTime.hidden = true;
				self.statusDownloadBtn.hidden = true;
				self.statusRefreshBtn.hidden = true;
				self.statusDeleteBtn.hidden = true;
				return true;
			}
		} catch (_) {}
		self.statusAlert.textContent = 'Could not delete signature record.';
		self.statusAlert.hidden = false;
		return false;
	}

	async function openFromLocationHash(hash = location.hash) {
		const rt = runtime();
		const isSignerHash = /^#(?:s|p2)(?:=|$)/i.test(String(hash || '').trim());
		const errorFlow = isSignerHash ? 'client-done' : 'status-link';
		let parsed = null;
		try {
			parsed = await rt.parseSignatureLinkFragment(hash);
		} catch (_) {
			const self = ensureShell();
			showSurface('status', errorFlow);
			self.statusState.textContent = 'Invalid link';
			self.statusTime.hidden = true;
			self.statusDownloadBtn.hidden = true;
			self.statusRefreshBtn.hidden = true;
			self.statusDeleteBtn.hidden = true;
			self.statusAlert.textContent = '';
			self.statusAlert.hidden = true;
			return false;
		}
		if (!parsed) return false;
		const self = ensureShell();
		closePdfSession();
		self.linkSession = parsed;

		if (parsed.role === 'status') {
			return await refreshStatusLink();
		}

		if (await resumeClientUpload(parsed)) return true;

		const signed = parsed.pathway === 2 && parsed.provider === 'cloudflare' ? null : isAlreadySigned(parsed);
		const opened = await openClientDocument(parsed, errorFlow, signed);
		void signed?.then(yes => { if (yes && self.linkSession?.id === parsed.id && self.flow === 'client-link') showAlreadySigned(); });
		return opened;
	}

	async function isAlreadySigned(session) {
		try {
			const res = await workerFetch(`/signature/s/${session.id}`);
			return res.status === 409 && (await res.json())?.error === 'already_signed';
		} catch (_) {
			return false;
		}
	}

	function showAlreadySigned() {
		const self = ensureShell();
		closePad();
		closePdfSession();
		showSurface('status', 'client-done');
		self.statusState.textContent = 'Already signed';
		setStatusNote('');
		self.statusTime.hidden = true;
		self.statusAlert.hidden = true;
		self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;
		self.statusDownloadBtn.hidden = true;
		self.statusRefreshBtn.hidden = true;
		self.statusDeleteBtn.hidden = true;
	}

	async function openClientDocument(parsed, errorFlow, signed) {
		const self = ensureShell();
		const rt = runtime();
		if (parsed.pathway === 1) {
			return await openMarkdown({markdown: parsed.markdown, flow: 'client-link'});
		}

		try {
			let doc;
			if (parsed.provider === 'icloud' || OWN_STORAGE[parsed.provider]) {
				doc = await readProviderDocument(parsed);
			} else {
				const res = await workerFetch(`${parsed.workerOrigin}/signature/s/${parsed.id}`);
				if (res.status === 409) { showAlreadySigned(); return true; }
				if (res.status === 404 || res.status === 410) throw Object.assign(new Error('Expired or missing signing link.'), {code: 'not_found'});
				if (!res.ok) throw new Error('Could not load document.');
				const encBytes = new Uint8Array(await res.arrayBuffer());
				doc = await rt.decryptPathwayTwoDocument({
					key: parsed.key,
					id: parsed.id,
					encryptedBytes: encBytes,
				});
			}
			self.linkSession = {
				...parsed,
				kind: doc.kind,
				filename: doc.filename,
				documentSha256: doc.documentSha256,
				boxes: doc.boxes || [],
				bytes: doc.bytes,
				markdown: doc.markdown || '',
			};
			if (doc.kind === 'pdf') {
				return await openPdf(doc.bytes || doc.pdfBytes, doc.filename, {
					flow: 'client-link',
					presetBoxes: doc.boxes,
				});
			}
			if (doc.kind === 'ora') {
				return await openOra(doc.bytes, doc.filename, {
					flow: 'client-link',
					presetBoxes: doc.boxes,
				});
			}
			if (doc.kind === 'markdown') {
				return await openMarkdown({
					markdown: doc.markdown,
					rawBytes: doc.bytes,
					filename: doc.filename,
					flow: 'client-link',
					presetBoxes: doc.boxes,
				});
			}
			return await openStructuredDocument(doc.bytes, doc.filename, {
				kind: doc.kind,
				flow: 'client-link',
				presetBoxes: doc.boxes,
			});
		} catch (err) {
			if (await signed) {
				if (self.linkSession?.id === parsed.id) showAlreadySigned();
				return true;
			}
			showSurface('status', errorFlow);
			const trouble = linkTrouble(err, 'Could not load document.');
			self.statusState.textContent = err?.code === 'expired' || err?.code === 'not_found' ? 'Expired' : trouble.state;
			self.statusTime.hidden = true;
			self.statusAppleSignInBtn.hidden = self.statusMicrosoftSignInBtn.hidden = self.statusDropboxSignInBtn.hidden = true;
			self.statusDownloadBtn.hidden = true;
			self.statusRefreshBtn.hidden = true;
			self.statusDeleteBtn.hidden = true;
			self.statusAlert.textContent = trouble.alert;
			self.statusAlert.hidden = !trouble.alert;
			return false;
		}
	}

	function bootFromDoor() {
		loadSavedQueue();
		void flushPendingQueue();
		const appleRedirect = readBirthAppleRedirect();
		if (appleRedirect) {
			void consumeAppleSigningReturn(appleRedirect);
			return;
		}
		addEventListener('pageshow', event => { if (event.persisted) appleDidNotReturn(); });
		if (appleDidNotReturn()) return;
		const door = _rapierSignatureDoor;
		const bootHash = door?.hasLinkHash?.() ? String(location.hash) : (door?.initialHash || '');
		if (bootHash) {
			if (door) door.initialHash = '';
			if (location.hash !== bootHash) {
				try { history.replaceState(history.state, '', location.pathname + location.search + bootHash); } catch (_) {}
			}
			void openFromLocationHash(bootHash);
			return;
		}
		if (!door || door.pendingOver) return;
		const fname = typeof rapier !== 'undefined' ? rapier?.document?.filename || '' : '';
		const md = typeof _rapierSourceText === 'function' ? _rapierSourceText() : '';
		const hasDoc = md.trim().length > 0 && fname !== 'welcome.md';
		if (door.pendingMarkdown || door.startsWithSignature(fname) || door.hasEmptySignatureBox(md) || (door.born && hasDoc)) {
			door.pendingMarkdown = false;
			void openMarkdown({autoDetected: door.startsWithSignature(fname)});
		} else if (door.born) {
			showSurface('empty');
			void reopenKeptDocument();
		}
	}

	window.addEventListener('online', () => { void flushPendingQueue(); });
	window.addEventListener('focus', () => {
		if (view?.open && view.flow !== 'client-link' && view.flow !== 'client-done') {
			void refreshCloudflareSignedCopies();
		}
	});
	document.addEventListener('visibilitychange', () => {
		if (document.visibilityState === 'visible' && view?.open && view.flow !== 'client-link' && view.flow !== 'client-done') {
			void refreshCloudflareSignedCopies();
		}
	});

	void keepSigningLinksOnWindows();
	_rapierSignaturePart = Object.freeze({
		isOpen: () => !!view?.open,
		get state() { return Object.freeze({open: !!view?.open}); },
		aside,
		unfinished,
		mode: () => view?.mode || 'empty',
		docKind: () => view?.docKind || '',
		flow: () => view?.flow || 'none',
		tool: () => view?.flow === 'sign-own' ? (view.signOwnTool || 'text') : '',
		setTool: setSignOwnTool,
		boxes: () => (view?.boxes || []).map(b => ({
			id: b.id,
			label: b.label,
			signed: isBoxTaken(b),
			pageIndex: b.pageIndex ?? null,
			widthPct: b.widthPct ?? null,
			offsetPct: b.offsetPct ?? null,
			x: b.xPt ?? null,
			y: b.yPt ?? null,
			width: b.wPt ?? null,
			height: b.hPt ?? null,
			viewWidth: b.viewW ?? null,
			viewHeight: b.viewH ?? null,
		})),
		textBoxes: () => (view?.textBoxes || []).map(t => ({
			id: t.id,
			pageIndex: t.pageIndex,
			x: t.xPt,
			y: t.yPt,
			width: t.wPt,
			height: t.hPt,
			fontSize: t.fontSizePt,
			text: t.text,
			isFormField: t.isFormField,
			fieldName: t.fieldName,
			dirty: t.dirty,
		})),
		activeId: () => view?.activeId || '',
		activeTextId: () => view?.activeTextId || '',
		payload: () => signingPayload(view),
		isPadOpen: () => !!(view?.open && view?.pad),
		activateBox: id => openPad(id, {scroll: true}),
		openPad: id => openPad(id, {scroll: true}),
		closePad: () => closePad(),
		placePad: () => placePad(),
		zoom: () => isStageMode(view?.mode) ? (view.pdfZoom || 1) : 1,
		setZoom: (z, ax, ay) => setPdfZoom(z, ax, ay),
		addBox,
		moveBox,
		resizeBox,
		deleteBox,
		addTextBox: (spec = {}) => addPdfTextBox(spec.pageIndex ?? 0, spec, {focus: spec.focus !== false}),
		setTextBoxValue,
		moveTextBox,
		resizeTextBox,
		deleteTextBox,
		openLoaded,
		signAgain,
		openSignOwnFile: file => openChosen(file, {flow: 'sign-own'}),
		openEmpty: () => showSurface('empty'),
		openPathwayOne: openPathwayOneCompose,
		openFromLocationHash,
		flushOfflineQueue: flushPendingQueue,
		refreshStatus: refreshStatusLink,
		checkSignedCopies: refreshCloudflareSignedCopies,
		openSignedInbox: openCloudflareSignedInbox,
		openMarkdown,
		openPdf,
		openOra,
		openStructuredDocument,
		done: finishSigning,
		close: closeView,
		lastSavedPdf: () => view?.lastSavedPdf || null,
	});

	if (typeof _rapierBootFactsPublished === 'object' && typeof _rapierBootFactsPublished?.then === 'function') {
		_rapierBootFactsPublished.then(bootFromDoor, bootFromDoor);
	} else {
		bootFromDoor();
	}
})();
