// SPDX-License-Identifier: AGPL-3.0-only
(() => {
	if (globalThis.RapierJp2) return;
	const source = JSON.parse('RAPIER_JP2_SOURCE');
	globalThis.RapierJp2 = Object.freeze({decode: (bytes, limit, signal) => new Promise((resolve, reject) => {
		signal?.throwIfAborted();
		const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'})), worker = new Worker(url);
		const stop = () => { end(); reject(signal.reason); };
		const end = () => { worker.terminate(); URL.revokeObjectURL(url); signal?.removeEventListener('abort', stop); };
		signal?.addEventListener('abort', stop, {once: true});
		worker.onmessage = ({data}) => { end(); resolve(data); };
		worker.onerror = event => { end(); reject(new Error(event.message || 'JPEG 2000 worker failed')); };
		const copy = bytes.slice();
		worker.postMessage({bytes: copy, limit}, [copy.buffer]);
	})});
})();
