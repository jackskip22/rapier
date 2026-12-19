import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const self = fileURLToPath(import.meta.url);
const HEAP_LIMIT_BYTES = 128 * 1e6;
const CPU_LIMIT_MS = 4000;

const shapes = {
  short: {
    label: '9,900 short paragraphs near the 30,000-token limit',
    build: () => '# Many\n\n' + Array.from({length: 9900}, (_, i) => 'p' + i).join('\n\n') + '\n',
  },
  table: {
    label: '2,400-row three-column table',
    build: () =>
      '# Table\n\n| A | B | C |\n| --- | --- | --- |\n' +
      Array.from({length: 2400}, (_, i) => `| r${i} | ${i} | c${i} |`).join('\n') + '\n',
  },
  long: {
    label: '640 long paragraphs near the 256 KB byte limit',
    build: () =>
      '# Long\n\n' +
      Array.from({length: 640}, (_, i) =>
        `Paragraph ${i} ` +
        'carries steady plain prose across the line for export within the render limit. '.repeat(4) +
        `tail ${i}.`
      ).join('\n\n') + '\n',
  },
};

async function measureShape(key) {
  const {RENDER_LIMITS, renderDocx, renderPdf} = await import('../mcp/render-export.mjs');
  const text = shapes[key].build();
  assert.ok(Buffer.byteLength(text) <= RENDER_LIMITS.sourceBytes);
  const out = {};
  for (const [format, fn] of [['docx', renderDocx], ['pdf', renderPdf]]) {
    await fn(text, {filename: 'l.md'});
    globalThis.gc();
    let peak = process.memoryUsage().heapUsed;
    const timer = setInterval(() => {
      const used = process.memoryUsage().heapUsed;
      if (used > peak) peak = used;
    }, 1);
    const startCpu = process.cpuUsage();
    let rendered;
    try {
      rendered = await fn(text, {filename: 'l.md'});
      const after = process.memoryUsage().heapUsed;
      if (after > peak) peak = after;
    } finally {
      clearInterval(timer);
    }
    const elapsed = process.cpuUsage(startCpu);
    out[format] = {
      bytes: rendered.bytes.byteLength,
      peak,
      peakMb: Math.round(peak / 1e6),
      cpuMs: Math.round((elapsed.user + elapsed.system) / 1000),
    };
  }
  return out;
}

if (process.argv[2] === '--measure') {
  const report = await measureShape(process.argv[3]);
  process.stdout.write(JSON.stringify(report) + '\n');
} else {
  const {default: test} = await import('node:test');
  const {RENDER_LIMITS} = await import('../mcp/render-export.mjs');

  test('RENDER_LIMITS stays at 256 KiB and 30,000 tokens', () => {
    assert.equal(RENDER_LIMITS.sourceBytes, 256 * 1024);
    assert.equal(RENDER_LIMITS.tokens, 30000);
  });

  for (const [key, {label}] of Object.entries(shapes)) {
    test(`${label} fits 128 MB peak heap and ${CPU_LIMIT_MS} ms CPU in renderDocx and renderPdf`, () => {
      const stdout = execFileSync(process.execPath, ['--expose-gc', self, '--measure', key], {
        encoding: 'utf8',
        env: {...process.env, NODE_TEST_CONTEXT: ''},
      });
      const report = JSON.parse(stdout.trim().split('\n').at(-1));
      for (const format of ['docx', 'pdf']) {
        const run = report[format];
        assert.ok(run.bytes > 0, `${format} produced empty output for ${label}`);
        assert.ok(
          run.peak < HEAP_LIMIT_BYTES,
          `${format} (${label}) used ${run.peakMb} MB peak heap (${run.peak} bytes), over 128 MB`
        );
        assert.ok(
          run.cpuMs < CPU_LIMIT_MS,
          `${format} (${label}) used ${run.cpuMs} ms CPU, over ${CPU_LIMIT_MS} ms`
        );
      }
    });
  }
}
