// SPDX-License-Identifier: AGPL-3.0-only
// Included with the pinned vendor in Android's on-demand Complete pack. WebCodecs decodes on the page.
export function createMediabunnyReader(M) {
	async function withTrack(file, signal, use) {
		signal?.throwIfAborted();
		const source = (M.Source && file instanceof M.Source) ? file : new M.BlobSource(file);
		const input = new M.Input({formats: M.ALL_FORMATS, source});
		const abort = () => input.dispose();
		signal?.addEventListener('abort', abort, {once: true});
		try {
			const track = await input.getPrimaryVideoTrack();
			if (!track || !await track.canDecode()) throw new Error('This browser cannot play this video.');
			const [width, height, origin, end, audio] = await Promise.all([
				track.getDisplayWidth(), track.getDisplayHeight(), track.getFirstTimestamp(),
				track.getDurationFromMetadata().then(end => end ?? track.computeDuration()), input.getPrimaryAudioTrack(),
			]);
			const duration = end - origin;
			if (!width || !height || !Number.isFinite(duration) || duration <= 0) throw new Error('This file has no picture.');
			return await use(track, {width, height, origin, duration, sound: !!audio});
		} catch (error) {
			signal?.throwIfAborted();
			throw error;
		} finally {
			signal?.removeEventListener('abort', abort);
			input.dispose();
		}
	}
	return Object.freeze({
		version: '1.66.5',
		Mediabunny: M,
		probe: (file, signal) => withTrack(file, signal, (_track, info) => info),
		read(file, {signal, say = () => {}, progress = () => {}, start = 0, end = Infinity, fps, longSide, width = 0, height = 0, budget}, videoPlan) {
			return withTrack(file, signal, async (track, info) => {
				const from = Math.max(0, Math.min(Number(start) || 0, Math.max(0, info.duration - 0.001)));
				const to = Math.min(info.duration, end > from ? end : info.duration);
				const plan = videoPlan(info.width, info.height, to - from, {fps, longSide, width, height, budget});
				const maxFrames = Math.floor(budget / (plan.width * plan.height));
				if (maxFrames < 1 || plan.seconds <= 0) throw Object.assign(new Error('Over the pixels left for this call. Send it in another call.'), {shown: true});
				const first = info.origin + from, last = first + plan.seconds, step = 1 / plan.fps;
				const sink = new M.CanvasSink(track, {width: plan.width, height: plan.height, fit: 'fill', poolSize: 1});
				const frames = [];
				let previous = first, next = first + step, cut = plan.cut;
				for await (const {canvas, timestamp} of sink.canvases(first, last)) {
					signal?.throwIfAborted();
					const time = Math.max(first, timestamp);
					if (time >= last || (frames.length && (time <= previous || time < next - step / 4))) continue;
					if (frames.length >= maxFrames) { cut = true; break; }
					if (frames.length) frames.at(-1).duration = Math.max(1, (time - previous) * 1000);
					const image = canvas.getContext('2d').getImageData(0, 0, plan.width, plan.height);
					frames.push({data: new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength), duration: Math.max(1, step * 1000)});
					if (frames.length === 1) { previous = first; next = first + step; }
					else { previous = time; next = time >= next + step / 4 ? time + step : next + step; }
					say('Frame ' + frames.length);
					progress(Math.min(1, (time - first) / plan.seconds));
				}
				signal?.throwIfAborted();
				if (!frames.length) throw new Error('This file has no picture.');
				frames.at(-1).duration = Math.max(1, (last - previous) * 1000);
				return {...plan, loops: 0, frames, total: frames.length, cut, sound: info.sound};
			});
		},
	});
}
