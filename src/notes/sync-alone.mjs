// SPDX-License-Identifier: AGPL-3.0-only
const LOOK = 1000, ANSWER = 2000;

export function syncAlone(locks, name, work, {lost = () => {}, page = globalThis.document} = {}) {
	if (!page || locks !== globalThis.navigator?.locks || !globalThis.BroadcastChannel) return locks.request(name, () => work());
	const me = crypto.randomUUID(), channel = new BroadcastChannel(name), waiting = new AbortController();
	let running = null, held = false, timer = null, answered = false;
	channel.onmessage = ({data}) => {
		if (data?.ask && held) channel.postMessage({awake: data.ask});
		else if (data?.awake === me) answered = true;
	};
	const gone = () => { if (held) { held = false; lost(); } };
	const hold = () => new Promise(leave => {
		const sleep = () => { gone(); leave(); };
		page.addEventListener('freeze', sleep, {capture: true, once: true});
		held = true; running = Promise.resolve().then(work);
		running.catch(() => {}).finally(() => { page.removeEventListener('freeze', sleep, true); held = false; leave(); });
	});
	const inFront = async () => {
		for (;;) {
			await new Promise(done => { timer = setTimeout(done, LOOK); });
			answered = false; channel.postMessage({ask: me});
			await new Promise(done => { timer = setTimeout(done, ANSWER); });
			if (running || !answered && page.visibilityState === 'visible') { waiting.abort(); return; }
		}
	};
	const place = async () => {
		void inFront();
		try { await locks.request(name, {signal: waiting.signal}, hold); }
		catch (error) {
			if (running) gone();
			else if (!waiting.signal.aborted) throw error;
			else try { await locks.request(name, {steal: true}, hold); } catch (error) { if (!running) throw error; gone(); }
		}
		return running;
	};
	return place().finally(() => { clearTimeout(timer); channel.close(); });
}
