// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {inflateSync} from 'node:zlib';

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(process.env.RAPIER_TEST_REPO_ROOT || defaultRepoRoot);

const readRepo = rel => readFileSync(join(repoRoot, rel), 'utf8');
const readRepoBytes = rel => readFileSync(join(repoRoot, rel));
const importRepo = rel => import(pathToFileURL(join(repoRoot, rel)).href);

const {createTestDom} = await import(pathToFileURL(join(defaultRepoRoot, 'windows/converter/test-dom.mjs')).href);

function decodePngGlyphRuns(buf) {
  assert.deepEqual([...buf.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 'expected PNG signature');
  let pos = 8, w = 0, h = 0, ct = 0;
  const idatParts = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString('ascii');
    const chunk = buf.subarray(pos + 8, pos + 8 + len);
    pos += 12 + len;
    if (type === 'IHDR') {
      w = chunk.readUInt32BE(0);
      h = chunk.readUInt32BE(4);
      ct = chunk[9];
    } else if (type === 'IDAT') {
      idatParts.push(chunk);
    }
  }
  const bpp = ct === 2 ? 3 : ct === 6 ? 4 : 0;
  assert.ok(bpp > 0, `unsupported PNG color type ${ct}`);
  const raw = inflateSync(Buffer.concat(idatParts));
  const stride = 1 + w * bpp;
  const rows = [];
  let prev = new Uint8Array(w * bpp);
  for (let y = 0; y < h; y++) {
    const filter = raw[y * stride];
    const cur = new Uint8Array(raw.subarray(y * stride + 1, (y + 1) * stride));
    if (filter === 1) {
      for (let i = bpp; i < cur.length; i++) cur[i] = (cur[i] + cur[i - bpp]) & 0xff;
    } else if (filter === 2) {
      for (let i = 0; i < cur.length; i++) cur[i] = (cur[i] + prev[i]) & 0xff;
    } else if (filter === 3) {
      for (let i = 0; i < cur.length; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        cur[i] = (cur[i] + ((a + prev[i]) >> 1)) & 0xff;
      }
    } else if (filter === 4) {
      for (let i = 0; i < cur.length; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0;
        const b = prev[i];
        const c = i >= bpp ? prev[i - bpp] : 0;
        const p = a + b - c;
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
        const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
        cur[i] = (cur[i] + pr) & 0xff;
      }
    }
    prev = cur;
    rows.push(cur);
  }
  const y0 = Math.floor(h * 0.34), y1 = Math.floor(h * 0.66);
  const xBg = Math.max(2, Math.floor(w * 0.02));
  const xPad = Math.max(2, Math.floor(w * 0.03));
  const fg = new Array(w).fill(false);
  for (let y = y0; y < y1; y++) {
    const row = rows[y];
    const bg = row[xBg * bpp] + row[xBg * bpp + 1] + row[xBg * bpp + 2];
    for (let x = xPad; x < w - xPad; x++) {
      const px = row[x * bpp] + row[x * bpp + 1] + row[x * bpp + 2];
      if (Math.abs(px - bg) > 120) fg[x] = true;
    }
  }
  const runs = [];
  let inRun = false, start = 0;
  for (let x = 0; x < w; x++) {
    if (fg[x] && !inRun) { inRun = true; start = x; }
    else if (!fg[x] && inRun) { inRun = false; runs.push({start, end: x - 1, width: x - start}); }
  }
  if (inRun) runs.push({start, end: w - 1, width: w - start});
  return {width: w, height: h, runs};
}

async function bootConverterView({desktopPointer = true, androidBrowser = false, alone = false, jxlVersion = '9.0.0'} = {}) {
  const choices = await importRepo('jxl/choices.mjs');
  const largePhotoMod = await importRepo('jxl/large-photo.mjs');
  const convertMod = await importRepo('jxl/convert.mjs');
  const makerMod = await importRepo('jxl/maker.mjs');

  const env = createTestDom({url: 'https://rapier.website/jxl'});
  const {window, document} = env;
  const origCreateElement = document.createElement.bind(document);
  document.createElement = tag => {
    const el = origCreateElement(tag);
    if (String(tag).toLowerCase() === 'canvas') {
      el.getContext = kind => kind === '2d' ? ({
        setTransform() {},
        clearRect() {},
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        drawImage() {},
        fillRect() {},
        beginPath() {},
        rect() {},
        clip() {},
        getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4)}),
      }) : null;
      el.toBlob = cb => cb(new Blob([new Uint8Array([137, 80, 78, 71])], {type: 'image/png'}));
    }
    return el;
  };
  for (const id of ['toast-root', 'sr-live']) {
    const d = document.createElement('div');
    d.id = id;
    document.body.append(d);
  }
  const mediaListeners = new Set();
  let canHoverFine = desktopPointer;
  window.matchMedia = query => ({
    get matches() { return query.includes('hover: hover') ? canHoverFine : false; },
    addEventListener: (_t, fn) => mediaListeners.add(fn),
    removeEventListener: (_t, fn) => mediaListeners.delete(fn),
  });
  window.setPointerMode = next => {
    canHoverFine = next;
    for (const fn of mediaListeners) fn({matches: next});
  };
  window.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} };
  window.ResizeObserver = class { observe() {} disconnect() {} };
  window.showToast = () => {};
  window.featherIcon = name => {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('data-feather', name);
    return s;
  };
  window._rapierSwitchSlide = () => {};
  window._rapierProgressOpen = () => ({set() {}, now() {}, end() {}});
  window._rapierJxlEncoderPresent = () => true;
  window._rapierConverterAlone = () => alone;
  window._rapierAndroidBrowser = () => androidBrowser;
  window._rapierPartAvailable = () => true;
  window._rapierPartReady = async () => true;
  window._rapierToolAlso = () => document.createElement('div');
  window._rapierToolFooter = () => document.createElement('div');
  window._rapierInfoSheetShow = () => document.createElement('ul');
  window._rapierJxlDoor = {born: false};
  window.RapierParts = {status: () => ({status: 'ready'}), check: async () => {}, need: async () => {}};
  window.RapierLargePhoto = largePhotoMod;
  window.RapierJxlMaker = makerMod;
  window.RapierEmbeddedImages = {
    codec: async () => new Uint8Array([0xff, 0x0a]),
    whenJxlDisplayKnown: async () => false,
  };
  window.RapierJxlConvert = {
    ...choices,
    ...convertMod,
    pickWords: () => window.matchMedia('(hover: hover) and (pointer: fine)').matches ? 'Choose/drop files' : 'Choose files',
    pickLabel: span => {
      span.textContent = window.RapierJxlConvert.pickWords();
      window.matchMedia('(hover: hover) and (pointer: fine)').addEventListener('change', () => {
        if (span.isConnected) span.textContent = window.RapierJxlConvert.pickWords();
      });
      return span;
    },
    createPicture: () => ({source: async () => {}, finish: async () => {}, stop() {}, close() {}}),
    convert: async (file) => ({
      blob: new Blob([new Uint8Array([0xff, 0x0a, 1, 2])], {type: 'image/jxl'}),
      crc: 0,
      size: 4,
      before: file.size || 10,
      exact: false,
      mode: 'high',
      ext: '.jxl',
      width: 64,
      height: 64,
    }),
  };

  env.run(readRepo('jxl/large-photo.js'), 'large-photo.js');
  env.run(readRepo('jxl/crop.js'), 'crop.js');
  env.run(readRepo('jxl/maker.js'), 'maker.js');
  let viewSrc = readRepo('jxl/view.js');
  if (jxlVersion) {
    viewSrc = viewSrc.replace("'RAPIER_JXL_VERSION'", JSON.stringify(JSON.stringify(jxlVersion)));
  }
  env.run(viewSrc, 'view.js');
  window._rapierJxlPart.open();
  await new Promise(r => setTimeout(r, 20));
  return env;
}

test('H2 & H8-B38: Quality rises High (90), Very high (95), Lossless (100) left to right across choices.mjs, /jxl, VS Code, and Obsidian, with High default and never a main number slider', async () => {
  const choices = await importRepo('jxl/choices.mjs');
  assert.deepEqual(Object.entries(choices.QUALITY), [['high', 90], ['veryhigh', 95], ['lossless', 100]]);
  assert.equal(choices.qualityOf(), 90, 'High (90) is the default quality');

  const env = await bootConverterView();
  try {
    const qualityGroup = env.document.querySelector('#rapier-jxl-panel-still [role="radiogroup"][aria-label="Quality"]');
    assert.ok(qualityGroup, 'Still tab must render Quality radiogroup');
    const buttons = [...qualityGroup.querySelectorAll('button[role="radio"]')];
    assert.deepEqual(buttons.map(b => b.textContent), ['High', 'Very high', 'Lossless']);
    assert.deepEqual(buttons.map(b => b.dataset.mode), ['high', 'veryhigh', 'lossless']);
    assert.equal(buttons[0].getAttribute('aria-checked'), 'true', 'High must be selected first by default, never Lossless');
    assert.equal(buttons[2].getAttribute('aria-checked'), 'false');

    const outsideSliders = [...env.document.querySelectorAll('#rapier-jxl-panel-still input[type="range"]')]
      .filter(el => !el.closest('#rapier-jxl-advanced'));
    assert.equal(outsideSliders.length, 1);
    assert.doesNotMatch(outsideSliders[0].getAttribute('aria-label') || '', /quality/i);
  } finally {
    env.close();
  }

  const vscodePkg = JSON.parse(readRepo('jxl-vscode/package.json'));
  const vscodeQ = vscodePkg.contributes.configuration.properties['jxl.quality'];
  assert.deepEqual(vscodeQ.enum, [90, 95, 100]);
  assert.deepEqual(vscodeQ.enumItemLabels, ['High', 'Very high', 'Lossless']);
  assert.equal(vscodeQ.default, 90);

  const obsMain = readRepo('jxl-obsidian/src/main.ts');
  assert.match(obsMain, /options:\s*\{'90':\s*'High',\s*'95':\s*'Very high',\s*'100':\s*'Lossless'\}/);
  assert.doesNotMatch(obsMain, /type:\s*'slider'/);
});

test('H8-B26, B33 & B34: Thumbnails carry crop (top-left), pencil (top-middle), X (top-right); file name is editable before download; crop popup is wordless with corner brackets, straighten ruler, X and check only', async () => {
  const env = await bootConverterView();
  try {
    env.window.Image = class {
      constructor() { this.naturalWidth = 400; this.naturalHeight = 300; }
      set src(_v) { queueMicrotask(() => this.onload?.()); }
    };
    env.window.URL.createObjectURL = () => 'blob:test-crop';
    env.window.URL.revokeObjectURL = () => {};

    const sample = new env.window.File([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3])], 'vacation.png', {type: 'image/png'});
    env.window._rapierJxlPart.add([sample]);
    await new Promise(r => setTimeout(r, 35));

    const row = env.document.querySelector('.rapier-jxl-view__row');
    assert.ok(row, 'Queued file must create a row');

    const thumbBar = row.querySelector('.rapier-jxl-view__thumb-bar');
    assert.ok(thumbBar, 'Thumbnail must carry .rapier-jxl-view__thumb-bar');
    assert.equal(thumbBar.children.length, 3);
    const cropBtn = thumbBar.children[0].querySelector('.rapier-jxl-view__crop');
    const editBtn = thumbBar.children[1];
    const removeBtn = thumbBar.children[2];
    assert.ok(cropBtn && !cropBtn.hidden, 'Top-left icon must be crop button for still picture');
    assert.ok(editBtn.classList.contains('rapier-jxl-view__edit'), 'Top-middle icon must be pencil edit-details button');
    assert.ok(removeBtn.classList.contains('navigator-close'), 'Top-right icon must be X remove button');

    editBtn.click();
    const detailsDialog = env.document.querySelector('dialog.link-dialog__overlay');
    assert.ok(detailsDialog, 'Clicking pencil must open Image details dialog');
    const nameInput = detailsDialog.querySelector('#rapier-jxl-row-name-input');
    assert.ok(nameInput, 'Image details must expose editable File name input');
    assert.equal(nameInput.value, 'vacation.jxl');
    nameInput.value = 'beach-sunset';
    const saveBtn = [...detailsDialog.querySelectorAll('button')].find(b => b.textContent === 'Save');
    saveBtn.click();
    assert.equal(row.querySelector('.rapier-jxl-view__row-name').textContent, 'beach-sunset.jxl', 'Edited filename must apply before download');

    const cropPromise = env.window._rapierJxlCropPart.open(sample, null, env.document.body);
    await new Promise(r => setTimeout(r, 15));
    const cropModal = env.document.querySelector('.rapier-jxl-crop');
    assert.ok(cropModal, 'Crop popup must mount');
    assert.equal(cropModal.querySelectorAll('.rapier-jxl-crop__corner').length, 4, 'Crop box must carry 4 corner brackets');
    const ruler = cropModal.querySelector('.rapier-jxl-crop__ruler');
    assert.ok(ruler && ruler.getAttribute('role') === 'slider', 'Bottom controls must carry straighten ruler slider');
    assert.equal(ruler.getAttribute('aria-valuemin'), '-45');
    assert.equal(ruler.getAttribute('aria-valuemax'), '45');
    const angleNum = ruler.querySelector('.rapier-jxl-crop__angle');
    assert.ok(angleNum && angleNum.textContent === '0', 'Angle number must stand beside ruler');
    const bottomBtns = [...cropModal.querySelectorAll('.rapier-jxl-crop__bar > button')];
    assert.equal(bottomBtns.length, 2, 'Bottom bar must have only X (Cancel) and check (Apply)');
    assert.equal(bottomBtns[0].getAttribute('aria-label'), 'Cancel');
    assert.equal(bottomBtns[1].getAttribute('aria-label'), 'Apply');
    assert.equal(cropModal.textContent.trim(), '0', `Crop popup must be completely wordless (got text: ${JSON.stringify(cropModal.textContent)})`);
    assert.equal(cropModal.querySelectorAll('button').length, 2, 'No Auto-frame, aspect, flip, or top buttons allowed');
    bottomBtns[0].click();
    await cropPromise;

    removeBtn.click();
    assert.equal(env.document.querySelectorAll('.rapier-jxl-view__row').length, 0, 'X button removes item from queue');
  } finally {
    env.close();
  }

  assert.match(readRepo('ios-jpegxl/JPEGXL/UI/JXLItemDetailsSheet.swift'), /TextField\("File name"/);
  assert.match(readRepo('ios-jpegxl/JPEGXL/UI/JXLCropSheet.swift'), /straighten|angle/i);
});

test('H8-B27 & H8-B28: Collapsed Advanced section sits under Quality and Effort across converters, and agents get efforts 9 and 10 with slow warning', async () => {
  const choices = await importRepo('jxl/choices.mjs');
  const catalog = await importRepo('agent/catalog.mjs');

  assert.equal(choices.STILL_EFFORT.long, 9);
  assert.equal(choices.STILL_EFFORT.slow, 10);
  assert.match(choices.SLOW_WORDS, /12 MP photo can take 20 to 30 minutes/);

  const convertTool = catalog.TOOLS.find(t => t.name === 'convert');
  assert.ok(convertTool, 'Agent catalog must include convert tool');
  const effortProp = convertTool.inputSchema.properties.effort;
  assert.equal(effortProp.minimum, 1);
  assert.equal(effortProp.maximum, 10);
  assert.match(effortProp.description, /9-10 slow/, 'Agents must receive slow warning on efforts 9 and 10');
  assert.deepEqual(convertTool.inputSchema.properties.max_bytes.enum, [...choices.ADVANCED.limits]);
  assert.deepEqual(convertTool.inputSchema.properties.longer_side.enum, choices.ADVANCED.sides.filter(Boolean));
  assert.equal(convertTool.inputSchema.properties.remove_location.type, 'boolean');

  const env = await bootConverterView();
  try {
    const fold = env.document.querySelector('#rapier-jxl-panel-still .rapier-jxl-view__fold');
    const children = [...fold.children];
    const qIdx = children.findIndex(el => el.textContent.startsWith('Quality:'));
    const eIdx = children.findIndex(el => el.textContent.startsWith('Effort:'));
    const advIdx = children.findIndex(el => el.classList.contains('rapier-jxl-view__advanced'));
    assert.ok(qIdx >= 0 && eIdx > qIdx && advIdx > eIdx, 'Collapsed Advanced section must sit directly under Quality and Effort');

    const advNode = children[advIdx];
    const advBtn = advNode.querySelector('.rapier-jxl-view__advanced-title');
    const advShell = advNode.querySelector('#rapier-jxl-advanced');
    assert.equal(advBtn.textContent, 'Advanced');
    assert.equal(advBtn.getAttribute('aria-expanded'), 'false', 'Advanced starts collapsed');
    assert.equal(advShell.dataset.open, 'false');
    assert.equal(advShell.querySelector('input[aria-label="Quality number"]'), null, 'Advanced has no second quality control');
    assert.ok(advShell.querySelector('input[type="text"][aria-label="Size limit"]'), 'Advanced exposes a typed Size limit');
    assert.ok(advShell.querySelector('[aria-label="Longer side"]'), 'Advanced exposes Longer side');
    assert.ok(advShell.querySelector('[aria-label="Remove location"]'), 'Advanced exposes Remove location');
  } finally {
    env.close();
  }

  const iosConvertSheet = readRepo('ios-jpegxl/JPEGXL/UI/JXLConvertSheet.swift');
  assert.match(iosConvertSheet, /advanced/i);
});

test('H8-B29 & H9: Every JPEG XL app keeps image kinds (HEIC, 16-bit TIFF/PNG, PSD, raw DNG with JXL inside), color profiles, metadata and original file dates free with parity tests', () => {
  const convertSrc = readRepo('jxl/convert.mjs');
  const dngSrc = readRepo('jxl/dng.mjs');
  const pngSrc = readRepo('jxl/png.mjs');
  const metaSrc = readRepo('jxl/meta.mjs');
  const winHost = readRepo('windows/converter/host.js');
  const winCpp = readRepo('windows/converter/converter.cpp');
  const iosDng = readRepo('ios-jpegxl/JPEGXL/Engine/JXLDNGConverter.swift');
  const iosAdmission = readRepo('ios-jpegxl/JPEGXL/Engine/JXLImageAdmission.swift');

  assert.match(convertSrc, /toJxlDng/, 'Web/Rapier converter handles raw DNG with JPEG XL inside');
  assert.match(dngSrc, /\.jxl\.dng|Compression|52546|JPEG XL/i, 'dng.mjs writes DNG with JPEG XL inside');
  assert.match(pngSrc, /16/, 'png.mjs preserves 16-bit PNG samples');
  assert.match(convertSrc, /embeddedProfile/, 'convert.mjs preserves ICC color profiles');
  assert.match(metaSrc, /Exif|XMP/i, 'meta.mjs preserves Exif and XMP metadata');
  assert.match(convertSrc, /mtime\s*>\s*0\s*\?\s*dosDateTime\(mtime\)/, 'ZIP export preserves original file dates');
  assert.match(winHost, /WINDOWS_ONLY[\s\S]*heic[\s\S]*tiff?/i, 'Windows converter accepts HEIC and TIFF');
  assert.match(winHost, /PHOTOSHOP\s*=\s*\/\\\.psd\$\/i/, 'Windows converter accepts PSD');
  assert.match(winCpp, /KeepDates\(from,\s*target\)/, 'Windows converter preserves Created and Modified file dates');
  assert.match(iosDng, /DNG/i, 'iOS converter handles ProRAW/DNG');
  assert.match(iosAdmission, /colorSpace|icc|profile/i, 'iOS converter preserves color profiles');
  assert.equal(existsSync(join(repoRoot, 'windows/converter/feature-parity.test.mjs')), true, 'Windows parity test exists');
  assert.equal(existsSync(join(repoRoot, 'ios-jpegxl/converter-controls.test.mjs')), true, 'iOS parity test exists');
});

test('H8-B30 & H8-B35: High is lossy for JPEGs too while Lossless carries and restores exact JPEG bytes, and .jxl files convert back invisibly to exact JPEG or PNG', async () => {
  const convertMod = await importRepo('jxl/convert.mjs');

  const origAssets = globalThis.RapierImageAssets;
  const origEmbed = globalThis.RapierEmbeddedImages;
  const origCreateBitmap = globalThis.createImageBitmap;
  const origDoc = globalThis.document;

  try {
    const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, ...new Array(200).fill(0x55), 0xff, 0xd9]);
    const carriedJxl = new Uint8Array([0xff, 0x0a, ...new Array(120).fill(0x33)]);
    const smallerLossyJxl = new Uint8Array([0xff, 0x0a, ...new Array(60).fill(0x22)]);

    globalThis.RapierImageAssets = {
      imageDimensions: () => ({width: 16, height: 16}),
      inspectJPEGXL: bytes => ({width: 16, height: 16, alpha: false, reconstruction: bytes[2] === 0x33}),
    };
    globalThis.RapierEmbeddedImages = {
      whenJxlDisplayKnown: async () => false,
    };
    globalThis.createImageBitmap = async () => ({width: 16, height: 16, close() {}});
    const env = createTestDom();
    globalThis.document = env.document;
    const origCreateEl = env.document.createElement.bind(env.document);
    env.document.createElement = tag => {
      const el = origCreateEl(tag);
      if (String(tag).toLowerCase() === 'canvas') {
        el.getContext = kind => kind === '2d' ? ({
          drawImage() {},
          getImageData: (_x, _y, w, h) => ({data: new Uint8ClampedArray(w * h * 4).fill(128)}),
        }) : null;
      }
      return el;
    };

    const calls = [];
    const mockCodec = async (op, input, opts) => {
      calls.push({op, opts});
      if (op === 'recompress') return carriedJxl;
      if (op === 'restore') return fakeJpeg;
      if (op === 'encode') return smallerLossyJxl;
      if (op === 'decode') return {width: 2, height: 2, data: new Uint8Array(16).fill(200)};
      throw new Error('Unexpected codec op: ' + op);
    };

    const jpegFile = new File([fakeJpeg], 'camera.jpg', {type: 'image/jpeg'});
    const highOut = await convertMod.convert(jpegFile, {mode: 'high', codec: mockCodec});
    assert.equal(highOut.exact, false, 'High must be lossy for JPEGs too when lossy file is smaller');
    assert.equal(highOut.mode, 'high');
    assert.equal(highOut.size, smallerLossyJxl.length);
    assert.ok(calls.some(c => c.op === 'encode' && c.opts?.fidelity?.quality === 90), 'High must encode JPEG pixels at quality 90');

    calls.length = 0;
    const losslessOut = await convertMod.convert(jpegFile, {mode: 'lossless', codec: mockCodec});
    assert.equal(losslessOut.exact, true, 'Lossless must carry JPEG so it restores byte-for-byte');
    assert.equal(losslessOut.mode, 'lossless');
    assert.equal(losslessOut.size, carriedJxl.length);
    assert.equal(calls.some(c => c.op === 'encode'), false, 'Lossless JPEG carry must not re-encode pixels');

    const carriedFile = new File([carriedJxl], 'photo.jxl', {type: 'image/jxl'});
    const backJpeg = await convertMod.convert(carriedFile, {codec: mockCodec});
    assert.equal(backJpeg.back, 'jpeg');
    assert.equal(backJpeg.ext, '.jpg');
    assert.deepEqual(new Uint8Array(await backJpeg.blob.arrayBuffer()), fakeJpeg);

    const plainJxlFile = new File([smallerLossyJxl], 'graphic.jxl', {type: 'image/jxl'});
    const backPng = await convertMod.convert(plainJxlFile, {codec: mockCodec});
    assert.equal(backPng.back, 'png');
    assert.equal(backPng.ext, '.png');
    const pngBytes = new Uint8Array(await backPng.blob.arrayBuffer());
    assert.deepEqual([...pngBytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    env.close();
  } finally {
    globalThis.RapierImageAssets = origAssets;
    globalThis.RapierEmbeddedImages = origEmbed;
    globalThis.createImageBitmap = origCreateBitmap;
    globalThis.document = origDoc;
  }

  const iosPrefs = readRepo('ios-jpegxl/JPEGXL/UI/JXLConverterPreferences.swift');
  assert.match(iosPrefs, /preserveExactBytes/);
  assert.match(iosPrefs, /reencodePixels/);
});

test('H8-B31: Final JPEG XL app logos place dot on the left, X dead centre, and L foot 31 px longer than original (209 px at 1024, narrower than X)', () => {
  const dotSvg = readRepo('ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/01_Dot.svg');
  const lettersSvg = readRepo('ios-jpegxl/JPEGXL/JPEGXLAppIcon.icon/Assets/02_JXL_Letters.svg');
  const xsOf = d => [...d.matchAll(/[ML]\s*([\d.]+)\s+[\d.]+|A\s*[\d.]+\s+[\d.]+\s+\d+\s+\d+\s+\d+\s+([\d.]+)\s+[\d.]+/g)]
    .map(m => Number(m[1] ?? m[2]));
  const dotXs = xsOf(dotSvg.match(/id="glyph-dot"[^>]*d="([^"]+)"/)[1]);
  const jXs = xsOf(lettersSvg.match(/id="glyph-J"[^>]*d="([^"]+)"/)[1]);
  const xXs = xsOf(lettersSvg.match(/id="glyph-X"[^>]*d="([^"]+)"/)[1]);
  const lXs = xsOf(lettersSvg.match(/id="glyph-L"[^>]*d="([^"]+)"/)[1]);

  const dotMax = Math.max(...dotXs), jMin = Math.min(...jXs), jMax = Math.max(...jXs);
  const xMin = Math.min(...xXs), xMax = Math.max(...xXs);
  const lMin = Math.min(...lXs), lMax = Math.max(...lXs);

  assert.ok(dotMax < jMin, `Dot (${dotMax}) must stand to the left of J (${jMin})`);
  assert.ok(jMax < xMin && xMax < lMin, 'J, X, L must stand left to right without overlap');
  assert.ok(Math.abs((xMin + xMax) / 2 - 512) < 0.05, `X midpoint must be dead centre at 512.0 (got ${(xMin + xMax) / 2})`);
  const lWidth = lMax - lMin, xWidth = xMax - xMin;
  assert.equal(Math.round(lWidth), 209, `L foot must be 31 px longer than original 178 px (expected 209, got ${lWidth})`);
  assert.ok(lWidth < xWidth, `L (${lWidth}) must remain narrower than X (${xWidth})`);

  const pngInfo = decodePngGlyphRuns(readRepoBytes('windows/converter/icon.png'));
  assert.equal(pngInfo.width, 1024);
  assert.equal(pngInfo.runs.length, 4, `Expected 4 horizontal glyph runs (dot, J, X, L), got ${JSON.stringify(pngInfo.runs)}`);
  const [rDot, rJ, rX, rL] = pngInfo.runs;
  assert.ok(rDot.end < rJ.start, 'PNG dot must sit to the left of J');
  assert.ok(Math.abs((rX.start + rX.end) / 2 - 511.5) <= 1, `PNG X must sit dead centre at 511.5 (got ${(rX.start + rX.end) / 2})`);
  assert.equal(rL.width, 209, `PNG L width must be 209 px (178 + 31), got ${rL.width}`);
  assert.ok(rL.width < rX.width, `PNG L (${rL.width}) must be narrower than X (${rX.width})`);

  const ico = readRepoBytes('windows/jpegxl.ico');
  const count = ico.readUInt16LE(4);
  assert.ok(count >= 1);
  const lastIdx = count - 1;
  const size = ico.readUInt32LE(6 + lastIdx * 16 + 8);
  const offset = ico.readUInt32LE(6 + lastIdx * 16 + 12);
  const ico256 = decodePngGlyphRuns(ico.subarray(offset, offset + size));
  assert.equal(ico256.width, 256);
  assert.equal(ico256.runs.length, 4);
  assert.ok(Math.abs((ico256.runs[2].start + ico256.runs[2].end) / 2 - 127.5) <= 1, 'ICO 256px X must sit dead centre');
  assert.ok(ico256.runs[3].width < ico256.runs[2].width, 'ICO 256px L must be narrower than X');
});

test('H8-B32: Large-photo popup (>5 MP) shows image size and recommended size, defaults Downsize large images to on, and shows slow note when toggled off while allowing full size', async () => {
  const env = await bootConverterView();
  try {
    const askPromise = env.window._rapierLargePhotoPart.ask([{width: 4000, height: 3000}]);
    const dialog = env.document.querySelector('dialog.link-dialog__overlay');
    assert.ok(dialog, '12 MP photo (> 5 MP threshold) must open Large image popup');
    assert.match(dialog.textContent, /Image size:\s*4,000 × 3,000 px/);
    assert.match(dialog.textContent, /Recommended size:\s*2,048 × 1,536 px/);

    const toggle = dialog.querySelector('input[role="switch"]');
    assert.ok(toggle, 'Popup must carry Downsize large images switch');
    assert.equal(toggle.checked, true, 'Downsize large images must be on by default');

    const slowNote = [...dialog.querySelectorAll('p')].find(p => /take about 50 seconds|take a while/i.test(p.textContent));
    assert.ok(slowNote, 'Popup must include small note about large image encoding time');
    assert.equal(slowNote.hidden, true, 'Slow note is hidden while downsize is on');

    toggle.checked = false;
    toggle.dispatchEvent(new env.window.Event('change'));
    assert.equal(slowNote.hidden, false, 'Turning off downsize reveals the slow-encode note');

    const continueBtn = [...dialog.querySelectorAll('button')].find(b => b.textContent === 'Continue');
    continueBtn.click();
    const res = await askPromise;
    assert.deepEqual({...res}, {downsize: false}, 'Full size remains allowed when Downsize large images is turned off');
  } finally {
    env.close();
  }

  const iosLarge = readRepo('ios-jpegxl/JPEGXL/UI/JXLLargePhotoSheet.swift');
  assert.match(iosLarge, /Downsize large images/);
});

test('H8-B36, B37, B39 & B40: Mobile/desktop pick words, minimal /jxl page text with rapier-jxl version and no preview, shared video-trim.mjs with powered by shrinker.video, and XR tab holding 3D scene', async () => {
  const desktopEnv = await bootConverterView({desktopPointer: true, androidBrowser: false, jxlVersion: '9.0.0'});
  try {
    desktopEnv.document.querySelector('[role="tab"][data-tab="animated"]').click();
    desktopEnv.document.querySelector('[role="tab"][data-tab="still"]').click();

    const stillPick = desktopEnv.document.querySelector('#rapier-jxl-panel-still .rapier-jxl-view__pick span');
    const animPick = desktopEnv.document.querySelector('#rapier-jxl-panel-animated .rapier-jxl-view__pick span');
    assert.equal(stillPick.textContent, 'Choose/drop files');
    assert.equal(animPick.textContent, 'Choose/drop files');

    desktopEnv.window.setPointerMode(false);
    assert.equal(stillPick.textContent, 'Choose files');
    assert.equal(animPick.textContent, 'Choose files');

    const stillPanel = desktopEnv.document.querySelector('#rapier-jxl-panel-still');
    const panelChildren = [...stillPanel.children];
    const localIdx = panelChildren.findIndex(el => /Runs locally on your device/.test(el.textContent));
    const exampleIdx = panelChildren.findIndex(el => el.querySelector('#rapier-jxl-example'));
    const linksIdx = panelChildren.findIndex(el => el.classList.contains('rapier-jxl-view__links'));
    const compareIdx = panelChildren.findIndex(el => el.querySelector('#rapier-jxl-compare'));
    assert.ok(localIdx >= 0 && exampleIdx > localIdx && linksIdx > exampleIdx && compareIdx > linksIdx,
      'Order must be: Runs locally on your device -> Animated JPEG XL example -> links -> What is rapier-jxl?');

    const linkTexts = [...stillPanel.querySelectorAll('.rapier-jxl-view__links a')].map(a => a.textContent);
    assert.equal(linkTexts[0], 'rapier-jxl 9.0.0', 'First link names the rapier-jxl version powering the page');
    assert.ok(linkTexts.includes('EmDash JPEG XL Image Optimizer plugin'));
    assert.equal(linkTexts.includes('Android app'), false, 'Android link must not show on non-Android browsers');
    assert.equal(stillPanel.querySelector('.rapier-jxl-live-preview'), null, 'Live preview policy remains removed');

    assert.equal(stillPanel.querySelector('#rapier-jxl-scene'), null, '3D scene must not sit on main still tab');
    const xrPanel = desktopEnv.document.querySelector('#rapier-jxl-panel-xr');
    assert.ok(xrPanel, 'XR tab panel must exist');
    assert.equal(xrPanel.querySelector('#rapier-jxl-scene')?.textContent, 'Save a 3D scene');
  } finally {
    desktopEnv.close();
  }

  const androidEnv = await bootConverterView({desktopPointer: false, androidBrowser: true, jxlVersion: '9.0.0'});
  try {
    const linkTexts = [...androidEnv.document.querySelectorAll('#rapier-jxl-panel-still .rapier-jxl-view__links a')].map(a => a.textContent);
    assert.equal(linkTexts.at(-1), 'Android app', 'Android app link stands last on Android browsers');
  } finally {
    androidEnv.close();
  }

  const videoTrimSrc = readRepo('family/video-trim.mjs');
  assert.match(videoTrimSrc, /export async function openVideoTrim/);
  assert.match(videoTrimSrc, /video-trim-credit/);
  assert.match(readRepo('tools/parts.mjs'), /family\/video-trim\.mjs/, '/jxl and Windows converter bundle shared family/video-trim.mjs');
  assert.match(readRepo('jxl/maker.js'), /prefix:\s*'powered by ',\s*label:\s*'shrinker\.video'/, '/jxl and Windows maker show powered by shrinker.video');
  assert.match(readRepo('ios-jpegxl/stage-jxl.mjs'), /family\/video-trim\.mjs/, 'iOS JPEG XL stages shared family/video-trim.mjs');
  assert.match(readRepo('ios-jpegxl/JPEGXL/EngineWeb/trim.mjs'), /powered by[\s\S]*shrinker\.video/, 'iOS JPEG XL video trim shows powered by shrinker.video');
  assert.match(readRepo('jxl-obsidian/src/main.ts'), /\.\.\/\.\.\/family\/video-trim\.mjs/, 'Obsidian JPEG XL imports shared family/video-trim.mjs');
  assert.match(readRepo('jxl-obsidian/src/main.ts'), /prefix:\s*'powered by ',\s*label:\s*'shrinker\.video'/, 'Obsidian JPEG XL shows powered by shrinker.video');
});
