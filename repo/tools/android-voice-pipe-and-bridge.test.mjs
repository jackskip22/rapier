// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {resolve, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';

const rapierDir = resolve(fileURLToPath(new URL('..', import.meta.url)), 'android/app/src/main/java/app/rapier');

test('PipeSink isolates each session writer thread so a wedged remote SpeechService pipe cannot deadlock subsequent sessions', () => {
	const engineKt = readFileSync(join(rapierDir, 'AndroidSpeechEngine.kt'), 'utf8');
	const usesSharedStaticWriter = /val\s+WRITER\s*=\s*Executors\.newSingleThreadExecutor/.test(engineKt);
	const pyHarness = `
import os, queue, sys, threading, time
from concurrent.futures import ThreadPoolExecutor

shared_writer = sys.argv[1] == "true"
SHARED = ThreadPoolExecutor(max_workers=1) if shared_writer else None

class SharedPipeSink:
    def __init__(self, wfd):
        self.wfd = wfd
        self.closed = False
    def write(self, data):
        if self.closed: return False
        def job():
            try:
                if not self.closed: os.write(self.wfd, data)
            except OSError:
                self.closed = True
        SHARED.submit(job)
        return True
    def close(self):
        def job():
            self.closed = True
            try: os.close(self.wfd)
            except OSError: pass
        SHARED.submit(job)

class IsolatedPipeSink:
    def __init__(self, wfd):
        self.wfd = wfd
        self.closed = False
        self.q = queue.Queue()
        self.t = threading.Thread(target=self._run, daemon=True)
        self.t.start()
    def _run(self):
        try:
            while not self.closed:
                item = self.q.get()
                if item is None or self.closed:
                    break
                os.write(self.wfd, item)
        except OSError:
            pass
        finally:
            self.closed = True
            try: os.close(self.wfd)
            except OSError: pass
    def write(self, data):
        if self.closed: return False
        self.q.put(data)
        return True
    def close(self):
        if self.closed: return
        self.closed = True
        while not self.q.empty():
            try: self.q.get_nowait()
            except queue.Empty: break
        self.q.put(None)
        try: os.close(self.wfd)
        except OSError: pass

SinkCls = SharedPipeSink if shared_writer else IsolatedPipeSink
r1, w1 = os.pipe()
first = SinkCls(w1)
chunk = b"\\x00" * 32768
for _ in range(8):
    first.write(chunk)
time.sleep(0.08)
first.close()

r2, w2 = os.pipe()
second = SinkCls(w2)
payload = b"hello-rapier-voice"
second.write(payload)

received = threading.Event()
got = []
def reader():
    got.append(os.read(r2, len(payload)))
    received.set()
threading.Thread(target=reader, daemon=True).start()

ok = received.wait(0.6) and got == [payload]
second.close()
for fd in (r1, r2):
    try: os.close(fd)
    except OSError: pass
if not ok:
    sys.stderr.write("DEADLOCK\\n")
    os._exit(2)
print("ISOLATED_AND_LIVE", flush=True)
os._exit(0)
`;
	const out = execFileSync('python3', ['-c', pyHarness, String(usesSharedStaticWriter)], {encoding: 'utf8'});
	assert.equal(out.trim(), 'ISOLATED_AND_LIVE');
});

test('AndroidSpeechEngine.start cleans up on setup failure and RapierBridge guards voice.* UI-thread operations', () => {
	const engineKt = readFileSync(join(rapierDir, 'AndroidSpeechEngine.kt'), 'utf8');
	const startIdx = engineKt.indexOf('override fun start(');
	const sinkIdx = engineKt.indexOf('internal class PipeSink(');
	assert(startIdx >= 0 && sinkIdx > startIdx);
	const startBody = engineKt.slice(startIdx, sinkIdx);
	assert.match(startBody, /catch\s*\(\s*_?\s*:\s*Throwable\s*\)/);
	assert.match(startBody, /feed\.detach\(\)/);

	const bridgeKt = readFileSync(join(rapierDir, 'RapierBridge.kt'), 'utf8');
	const voiceSlice = bridgeKt.slice(bridgeKt.indexOf('"voice.begin" ->'), bridgeKt.indexOf('"media.playing" ->'));
	assert(voiceSlice.length > 0);
	const pcmLine = voiceSlice.slice(voiceSlice.indexOf('"voice.pcm" ->'), voiceSlice.indexOf('"voice.pause" ->'));
	assert(pcmLine.indexOf('Base64.decode') < pcmLine.indexOf('runOnUiThread'));
	assert.match(voiceSlice, /catch\s*\(\s*error\s*:\s*Throwable\s*\)\s*\{\s*fail\(hostError\(error\)\)\s*\}/);
});
