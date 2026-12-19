#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import zlib from 'node:zlib'
import {spawn} from 'node:child_process'
import {pathToFileURL} from 'node:url'

const [baselineRepo, afterRepo, outJsonPath] = process.argv.slice(2)
if (!baselineRepo || !afterRepo) {
  console.error('Usage: node prove-compare-archive.mjs <baseline-repo> <after-repo> [out.json]')
  process.exit(1)
}

const WORK_SCRATCH = path.join(
  path.dirname(path.resolve(outJsonPath || path.join(afterRepo, 'proof.json'))),
  'chromium_scratch',
)
fs.mkdirSync(WORK_SCRATCH, {recursive: true})

function makePng(width, height, pixelFn) {
  const raw = Buffer.alloc(height * (1 + width * 4))
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 4)
    raw[row] = 0
    for (let x = 0; x < width; x++) {
      const [r, g, b, a] = pixelFn(x, y)
      const off = row + 1 + x * 4
      raw[off] = r
      raw[off + 1] = g
      raw[off + 2] = b
      raw[off + 3] = a
    }
  }
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    table[i] = c >>> 0
  }
  const crc32 = buf => {
    let c = 0xffffffff
    for (const byte of buf) c = table[(c ^ byte) & 0xff] ^ (c >>> 8)
    return (c ^ 0xffffffff) >>> 0
  }
  const chunk = (type, data) => {
    const out = Buffer.alloc(12 + data.length)
    out.writeUInt32BE(data.length, 0)
    out.write(type, 4, 4, 'ascii')
    data.copy(out, 8)
    out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
    return out
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const {zipStored} = await import(pathToFileURL(path.join(afterRepo, 'notes/zip-records.mjs')).href)
const {DOCX_FONTS} = await import(pathToFileURL(path.join(afterRepo, 'shell/fonts/docx-fonts.mjs')).href)
const {unpackFonts} = await import(pathToFileURL(path.join(afterRepo, 'draw/font-format.mjs')).href)
const {decode: decodeJxl, close: closeJxl} = await import(pathToFileURL(path.join(afterRepo, 'images/vendor/rapier-jxl/decode.mjs')).href)

const FIXED_TIME = new Date('2026-11-15T12:00:00Z')
const samplePngA = makePng(12, 12, (x, y) => [20 + x * 15, 60 + y * 12, 180, 255])
const samplePngB = makePng(16, 16, (x, y) => [(x + y) % 2 ? 220 : 35, 110, 40 + x * 8, 255])

const textpackBytes = zipStored([
  {
    name: 'bundle.textbundle/info.json',
    bytes: JSON.stringify({version: 2, type: 'net.daringfireball.markdown', transient: false}),
    modifiedAt: FIXED_TIME,
  },
  {
    name: 'bundle.textbundle/text.markdown',
    bytes: '# Field Bundle\n\nCollected notes with an embedded picture.\n\n![Sample tile](assets/tile.png)\n',
    modifiedAt: FIXED_TIME,
  },
  {name: 'bundle.textbundle/assets/tile.png', bytes: samplePngA, modifiedAt: FIXED_TIME},
])

const oraBytes = zipStored([
  {name: 'mimetype', bytes: 'image/openraster', modifiedAt: FIXED_TIME},
  {name: 'data/layer0.png', bytes: samplePngB, modifiedAt: FIXED_TIME},
  {
    name: 'stack.xml',
    bytes: '<?xml version="1.0" encoding="UTF-8"?>\n<image version="0.0.3" w="16" h="16"><stack><layer name="ink" src="data/layer0.png" x="0" y="0" opacity="1" visibility="visible" composite-op="svg:src-over"/></stack></image>\n',
    modifiedAt: FIXED_TIME,
  },
  {name: 'mergedimage.png', bytes: samplePngB, modifiedAt: FIXED_TIME},
  {name: 'Thumbnails/thumbnail.png', bytes: samplePngB, modifiedAt: FIXED_TIME},
])

const unpackedSfnt = (await unpackFonts(DOCX_FONTS[0].read()))[0]
const fontZipBytes = zipStored([
  {name: 'fonts/GeistSample.ttf', bytes: unpackedSfnt, modifiedAt: FIXED_TIME},
])

const HOST_IP = process.env.RAPIER_LOOPBACK || '127.0.0.2'

function serveRepo(repoDir) {
  const requests = []
  const mimeOf = file => file.endsWith('.html') ? 'text/html; charset=utf-8'
    : file.endsWith('.js') || file.endsWith('.mjs') ? 'text/javascript; charset=utf-8'
    : file.endsWith('.json') ? 'application/json; charset=utf-8'
    : file.endsWith('.png') ? 'image/png'
    : file.endsWith('.txt') ? 'text/plain; charset=utf-8'
    : 'application/octet-stream'
  const server = http.createServer((req, res) => {
    const urlPath = new URL(req.url, 'http://' + HOST_IP).pathname
    requests.push(urlPath)
    const rel = urlPath === '/' ? 'rapier.html' : urlPath.replace(/^\/+/, '')
    const full = path.resolve(repoDir, rel)
    if (!full.startsWith(path.resolve(repoDir)) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
      res.writeHead(404)
      res.end('Not found')
      return
    }
    res.writeHead(200, {'Content-Type': mimeOf(full), 'Cache-Control': 'no-cache'})
    res.end(fs.readFileSync(full))
  })
  return new Promise(resolve => {
    server.listen(0, HOST_IP, () => {
      resolve({
        server,
        origin: `http://${HOST_IP}:${server.address().port}`,
        requests,
        close: () => new Promise(r => {
          server.closeAllConnections?.()
          server.close(() => r())
        }),
      })
    })
  })
}

async function launchChromium() {
  const profileDir = fs.mkdtempSync(path.join(WORK_SCRATCH, 'prof-'))
  const proc = spawn('/usr/bin/chromium', [
    '--headless=new',
    '--no-sandbox',
    '--no-proxy-server',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    '--disable-background-networking',
    '--hide-scrollbars',
    '--window-size=1280,900',
    '--user-data-dir=' + profileDir,
    '--remote-debugging-port=0',
    'about:blank',
  ], {stdio: ['ignore', 'pipe', 'pipe']})

  const wsUrl = await new Promise((resolve, reject) => {
    let stderr = ''
    const timer = setTimeout(() => reject(new Error('Chromium launch timeout: ' + stderr)), 25000)
    proc.stderr.on('data', chunk => {
      stderr += chunk.toString()
      const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderr)
      if (m) {
        clearTimeout(timer)
        resolve(m[1])
      }
    })
    proc.on('exit', code => {
      clearTimeout(timer)
      reject(new Error('Chromium exited early: ' + code + ' ' + stderr))
    })
  })

  const httpBase = wsUrl.replace('ws://', 'http://').replace(/\/devtools\/browser\/.*/, '')
  let pageTarget = null
  for (let i = 0; i < 40 && !pageTarget; i++) {
    const targetsRes = await fetch(httpBase + '/json/list')
    const targets = await targetsRes.json()
    pageTarget = targets.find(t => t.type === 'page')
    if (!pageTarget) await new Promise(r => setTimeout(r, 50))
  }
  assert(pageTarget, 'No Chromium page target')
  const ws = new WebSocket(pageTarget.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = reject
  })

  let idSeq = 0
  const pending = new Map()
  ws.onmessage = event => {
    const msg = JSON.parse(event.data)
    if (msg.id && pending.has(msg.id)) {
      const {resolve, reject} = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    }
  }
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++idSeq
    const timer = setTimeout(() => {
      pending.delete(id)
      reject(new Error('CDP timeout after 120s on ' + method))
    }, 120000)
    pending.set(id, {
      resolve: val => { clearTimeout(timer); resolve(val) },
      reject: err => { clearTimeout(timer); reject(err) },
    })
    ws.send(JSON.stringify({id, method, params}))
  })

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Network.enable')
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: 'try { delete Window.prototype.showSaveFilePicker; delete window.showSaveFilePicker; } catch (_) {}',
  })

  const call = async (fn, arg = undefined) => {
    const expr = '(' + fn.toString() + ')(' + (arg === undefined ? '' : JSON.stringify(arg)) + ')'
    const res = await send('Runtime.evaluate', {expression: expr, awaitPromise: true, returnByValue: true})
    if (res.exceptionDetails) {
      throw new Error('Page eval exception: ' + (res.exceptionDetails.exception?.description || JSON.stringify(res.exceptionDetails)))
    }
    return res.result.value
  }

  const screenshotRgba = async () => {
    const {data} = await send('Page.captureScreenshot', {format: 'png'})
    return call(async pngB64 => {
      const bin = atob(pngB64)
      const bytes = Uint8Array.from(bin, c => c.charCodeAt(0))
      const bmp = await createImageBitmap(new Blob([bytes], {type: 'image/png'}))
      const canvas = document.createElement('canvas')
      canvas.width = bmp.width
      canvas.height = bmp.height
      const ctx = canvas.getContext('2d')
      ctx.drawImage(bmp, 0, 0)
      const rgba = ctx.getImageData(0, 0, bmp.width, bmp.height).data
      const hashBuf = await crypto.subtle.digest('SHA-256', rgba)
      const hex = Array.from(new Uint8Array(hashBuf), b => b.toString(16).padStart(2, '0')).join('')
      return {width: bmp.width, height: bmp.height, rgbaLength: rgba.byteLength, rgbaSha256: hex}
    }, data)
  }

  const close = async () => {
    try { await Promise.race([send('Browser.close'), new Promise(r => setTimeout(r, 500))]) } catch {}
    try { ws.close() } catch {}
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGTERM') } catch {}
      await Promise.race([
        new Promise(r => proc.once('exit', r)),
        new Promise(r => setTimeout(r, 1500)),
      ])
    }
    if (proc.exitCode === null && proc.signalCode === null) {
      try { proc.kill('SIGKILL') } catch {}
    }
    await new Promise(r => setTimeout(r, 150))
    try {
      fs.rmSync(profileDir, {recursive: true, force: true, maxRetries: 10, retryDelay: 100})
    } catch {}
  }

  return {send, call, screenshotRgba, close, profileDir}
}

async function waitForBoot(browser) {
  await browser.call(async () => {
    for (let i = 0; i < 300; i++) {
      if (!window.__rapierStalePage &&
          document.getElementById('editor-blocks') &&
          document.getElementById('file-input') &&
          typeof _rapierSourceText === 'function') {
        await new Promise(r => setTimeout(r, 120))
        return true
      }
      await new Promise(r => setTimeout(r, 50))
    }
    throw new Error('Timed out waiting for Rapier UI boot at ' + location.href)
  })
}

async function reloadAndWait(browser, waitRescueOnly = false) {
  await browser.call(() => { window.__rapierStalePage = true })
  await browser.send('Page.reload', {})
  for (let i = 0; i < 300; i++) {
    try {
      const ready = await browser.call(rescueOnly => {
        if (window.__rapierStalePage) return false
        if (rescueOnly) return !!document.getElementById('rapier-boot-rescue') && document.readyState === 'complete'
        return !!document.getElementById('editor-blocks') && !!document.getElementById('file-input') && typeof _rapierSourceText === 'function'
      }, waitRescueOnly)
      if (ready) {
        await new Promise(r => setTimeout(r, 120))
        return
      }
    } catch (_) {
    }
    await new Promise(r => setTimeout(r, 60))
  }
  throw new Error('Timed out waiting for reload completion')
}


async function navigateStandaloneHtmlOffline(browser, htmlFilePath) {
  const nav = await browser.send('Page.navigate', {url: pathToFileURL(htmlFilePath).href})
  if (!nav.errorText) {
    await browser.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })
    await waitForBoot(browser)
    return
  }
  const htmlBytes = fs.readFileSync(htmlFilePath)
  const fileName = path.basename(htmlFilePath)
  const seen = []
  const oneShot = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://' + HOST_IP).pathname
    seen.push(p)
    if (p === '/' + fileName) {
      res.writeHead(200, {'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store'})
      res.end(htmlBytes)
      return
    }
    res.writeHead(404)
    res.end('Not found')
  })
  await new Promise(r => oneShot.listen(0, HOST_IP, r))
  const url = `http://${HOST_IP}:${oneShot.address().port}/${fileName}`
  try {
    await browser.send('Page.navigate', {url})
    await waitForBoot(browser)
    assert.deepEqual(seen.filter(u => u.startsWith('/parts/')), [], 'standalone HTML must never fetch /parts/')
  } finally {
    oneShot.closeAllConnections?.()
    await new Promise(r => oneShot.close(() => r()))
  }
  await browser.send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  })
}

async function runSuiteInPage(browser, fixturesB64) {
  await waitForBoot(browser)

  const suiteResult = await browser.call(async fixtures => {
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    const b64ToBytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0))
    const sha256Hex = async data => {
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data
      const buf = await crypto.subtle.digest('SHA-256', bytes)
      return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
    }
    const imagePixelsSha256 = async src => {
      if (/^data:image\/jxl;base64,/i.test(src)) {
        return {jxlUrl: src}
      }
      const img = new Image()
      img.src = src
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth || 64
      c.height = img.naturalHeight || 64
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const rgba = ctx.getImageData(0, 0, c.width, c.height).data
      return {width: c.width, height: c.height, rgbaBytes: rgba.byteLength, rgbaSha256: await sha256Hex(rgba)}
    }
    const chooseFile = (inputId, file) => {
      const input = document.getElementById(inputId)
      const dt = new DataTransfer()
      dt.items.add(file)
      input.files = dt.files
      input.dispatchEvent(new Event('change', {bubbles: true}))
    }
    const openFileUntil = async (file, pred) => {
      await sleep(250)
      for (let attempt = 0; attempt < 2 && !pred(); attempt++) {
        chooseFile('file-input', file)
        for (let i = 0; i < 450 && !pred(); i++) await sleep(40)
      }
      if (!pred()) throw new Error('Failed to open ' + file.name + ', current source: ' + _rapierSourceText().slice(0, 200))
    }

    const downloads = []
    const blobByUrl = new Map()
    const origCreateObjectURL = URL.createObjectURL
    const origClick = HTMLAnchorElement.prototype.click

    URL.createObjectURL = blob => {
      const u = origCreateObjectURL.call(URL, blob)
      blobByUrl.set(u, blob)
      return u
    }
    HTMLAnchorElement.prototype.click = function() {
      const blob = blobByUrl.get(this.href)
      if (blob) downloads.push({filename: this.download || 'download', blob})
    }

    try {
      const docA = '# Orchard Ledger\n\nApples stored in crate one.\n\nPears checked on Tuesday.\n'
      const docB = '# Orchard Ledger\n\nApples stored in crate one.\n\nPears checked on Wednesday morning.\n'
      await openFileUntil(new File([docA], 'orchard.md', {type: 'text/markdown'}), () => _rapierSourceText() === docA)

      chooseFile('compare-file-input', new File([docB], 'orchard-revised.md', {type: 'text/markdown'}))
      for (let i = 0; i < 250; i++) {
        if (document.documentElement.dataset.compare === 'on' &&
            document.getElementById('compare-summary-counts')?.textContent &&
            document.querySelectorAll('#compare-controls button').length > 0) break
        await sleep(25)
      }
      const fileCompareSummary = document.getElementById('compare-summary-counts').textContent
      const fileCompareNames = document.getElementById('compare-summary-names').textContent
      const fileCompareBlocksHtml = document.getElementById('compare-content').innerHTML
      if (!fileCompareSummary) throw new Error('File comparison summary empty')

      downloads.length = 0
      const saveBtnBlock = [...document.querySelectorAll('#compare-controls button')].find(b => b.textContent === 'save page')
      saveBtnBlock.click()
      for (let i = 0; i < 60 && !downloads.length; i++) await sleep(25)
      const blockExportBytes = new Uint8Array(await downloads[0].blob.arrayBuffer())
      const exportedBlockComparison = {
        filename: downloads[0].filename,
        bytesLength: blockExportBytes.byteLength,
        sha256: await sha256Hex(blockExportBytes),
      }

      const sourceBtn = document.querySelector('#compare-controls [data-view="source"]')
      sourceBtn.click()
      await sleep(50)
      const fileCompareSourceHtml = document.getElementById('compare-content').innerHTML
      downloads.length = 0
      const saveBtnSource = [...document.querySelectorAll('#compare-controls button')].find(b => b.textContent === 'save page')
      saveBtnSource.click()
      for (let i = 0; i < 60 && !downloads.length; i++) await sleep(25)
      const sourceExportBytes = new Uint8Array(await downloads[0].blob.arrayBuffer())
      const exportedSourceComparison = {
        filename: downloads[0].filename,
        bytesLength: sourceExportBytes.byteLength,
        sha256: await sha256Hex(sourceExportBytes),
      }

      document.querySelector('[data-action="compare-close"]').click()
      for (let i = 0; i < 80 && document.documentElement.dataset.compare === 'on'; i++) await sleep(25)

      await sleep(150)
      const v0 = '# River Log\n\nFirst sounding at dawn.\n\nSecond sounding at noon.\n'
      const v1 = '# River Log\n\nFirst sounding at dawn (clear water).\n\nSecond sounding at noon.\n'
      const v2 = '# River Log\n\nFirst sounding at dawn (clear water).\n\nSecond sounding at dusk.\n'
      await openFileUntil(new File([v0], 'river.md', {type: 'text/markdown'}), () => _rapierSourceText() === v0)

      const openSettings = async () => {
        const ov = document.getElementById('settings-overlay')
        if (ov.inert || ov.getAttribute('aria-hidden') === 'true') {
          document.getElementById('btn-overflow').click()
          for (let i = 0; i < 60 && ov.inert; i++) await sleep(20)
        }
      }
      const closeSettings = async () => {
        const ov = document.getElementById('settings-overlay')
        if (!ov.inert && ov.getAttribute('aria-hidden') !== 'true') {
          document.querySelector('[data-action="settings-close"]').click()
          for (let i = 0; i < 60 && !ov.inert; i++) await sleep(20)
        }
      }
      const doReplaceAll = async (findStr, replaceStr, expectedText) => {
        if (!document.getElementById('find-bar').hidden) {
          document.getElementById('btn-find').click()
          for (let i = 0; i < 40 && !document.getElementById('find-bar').hidden; i++) await sleep(20)
        }
        await sleep(80)
        document.getElementById('btn-find').click()
        for (let i = 0; i < 40 && document.getElementById('find-bar').hidden; i++) await sleep(20)
        if (document.getElementById('replace-bar').hidden) {
          document.getElementById('btn-replace-toggle').click()
          for (let i = 0; i < 40 && document.getElementById('replace-bar').hidden; i++) await sleep(20)
        }
        const findIn = document.getElementById('find-input')
        const replIn = document.getElementById('replace-input')
        for (let attempt = 0; attempt < 6 && _rapierSourceText() !== expectedText; attempt++) {
          await sleep(100)
          findIn.value = findStr
          findIn.dispatchEvent(new Event('input', {bubbles: true}))
          for (let i = 0; i < 80 && document.querySelector('#find-count .find-count__tot')?.textContent !== '1'; i++) await sleep(20)
          await sleep(80)
          replIn.value = replaceStr
          document.querySelector('[data-action="replace-all"]').click()
          for (let i = 0; i < 60 && _rapierSourceText() !== expectedText; i++) await sleep(25)
        }
        if (_rapierSourceText() !== expectedText) {
          throw new Error('Replace All failed for ' + findStr + ': ' + _rapierSourceText())
        }
        await sleep(120)
        if (!document.getElementById('find-bar').hidden) {
          document.getElementById('btn-find').click()
          for (let i = 0; i < 40 && !document.getElementById('find-bar').hidden; i++) await sleep(20)
        }
      }
      await doReplaceAll('dawn.', 'dawn (clear water).', v1)
      await doReplaceAll('noon.', 'dusk.', v2)

      await openSettings()
      document.querySelector('[data-action="compare-document"]').click()
      for (let i = 0; i < 250; i++) {
        if (document.documentElement.dataset.compare === 'on' &&
            !document.getElementById('compare-history').hidden &&
            document.getElementById('compare-summary-counts')?.textContent) break
        await sleep(25)
      }
      const slider = document.getElementById('compare-history-input')
      slider.value = '0'
      slider.dispatchEvent(new Event('input', {bubbles: true}))
      await sleep(250)
      for (let i = 0; i < 200 && !document.getElementById('compare-summary-counts')?.textContent; i++) await sleep(25)
      const version0Summary = document.getElementById('compare-summary-counts').textContent
      const version0Names = document.getElementById('compare-summary-names').textContent
      const version0Html = document.getElementById('compare-content').innerHTML

      slider.value = '1'
      slider.dispatchEvent(new Event('input', {bubbles: true}))
      await sleep(250)
      for (let i = 0; i < 200 && document.getElementById('compare-history-restore').disabled; i++) await sleep(25)
      const version1Summary = document.getElementById('compare-summary-counts').textContent
      document.getElementById('compare-history-restore').click()
      for (let i = 0; i < 150 && document.documentElement.dataset.compare === 'on'; i++) await sleep(25)
      const restoredVersion1Text = _rapierSourceText()
      if (restoredVersion1Text !== v1) throw new Error('Expected restored v1, got: ' + restoredVersion1Text)

      const tpBytes = b64ToBytes(fixtures.textpack)
      await openFileUntil(new File([tpBytes], 'bundle.textpack', {type: 'application/octet-stream'}), () => _rapierSourceText().includes('# Field Bundle'))
      const textpackMarkdown = _rapierSourceText()
      const extractDataUrl = md => /\[[^\]]+\]:\s*(data:image\/[^\s"]+)/i.exec(md)?.[1]
      const tpAssetUrl = extractDataUrl(textpackMarkdown)
      if (!tpAssetUrl) throw new Error('Missing data:image reference in textpackMarkdown: ' + textpackMarkdown.slice(0, 300))
      const textpackPixels = await imagePixelsSha256(tpAssetUrl)

      const oraInBytes = b64ToBytes(fixtures.ora)
      await openFileUntil(new File([oraInBytes], 'painting.ora', {type: 'image/openraster'}), () => _rapierSourceText().includes('![painting]'))
      const oraMarkdown = _rapierSourceText()
      const oraAssetUrl = extractDataUrl(oraMarkdown)
      if (!oraAssetUrl) throw new Error('Missing data:image reference in oraMarkdown: ' + oraMarkdown.slice(0, 300))
      const oraPixels = await imagePixelsSha256(oraAssetUrl)

      const fontZipIn = b64ToBytes(fixtures.fontZip)
      const fontImportRes = await globalThis.RapierDrawFonts.importFonts([new File([fontZipIn], 'fonts.zip', {type: 'application/zip'})])
      if (fontImportRes.refused.length || fontImportRes.fonts.length !== 1) {
        throw new Error('Font ZIP import failed: ' + JSON.stringify(fontImportRes))
      }
      const importedFont = fontImportRes.fonts[0]
      const rawFontBytes = typeof globalThis.RapierDrawFonts.fontBytes === 'function'
        ? globalThis.RapierDrawFonts.fontBytes(importedFont)
        : new TextEncoder().encode(importedFont.id + ':' + importedFont.family)
      const fontFace = new FontFace('proof-zip-font', rawFontBytes)
      await fontFace.load()
      document.fonts.add(fontFace)
      const fc = document.createElement('canvas')
      fc.width = 160
      fc.height = 48
      const fctx = fc.getContext('2d')
      fctx.fillStyle = '#ffffff'
      fctx.fillRect(0, 0, 160, 48)
      fctx.fillStyle = '#111111'
      fctx.font = '24px "proof-zip-font"'
      fctx.fillText('Rapier ZIP 42', 8, 32)
      const fontGlyphRgba = fctx.getImageData(0, 0, 160, 48).data
      const fontPixels = {width: 160, height: 48, rgbaBytes: fontGlyphRgba.byteLength, rgbaSha256: await sha256Hex(fontGlyphRgba)}

      await openSettings()
      document.getElementById('settings-draw-btn').click()
      for (let i = 0; i < 200 && !document.querySelector('.rapier-draw-surface'); i++) await sleep(25)
      await sleep(80)
      const fixedStamp = 1763208000000
      const RealDate = Date
      const FixedDate = function(...args) {
        if (!new.target) return new RealDate(fixedStamp).toString()
        return args.length ? new RealDate(...args) : new RealDate(fixedStamp)
      }
      Object.setPrototypeOf(FixedDate, RealDate)
      FixedDate.prototype = RealDate.prototype
      FixedDate.now = () => fixedStamp
      FixedDate.parse = RealDate.parse
      FixedDate.UTC = RealDate.UTC
      globalThis.Date = FixedDate
      let oraExportedBytes
      let zipExportedBytes
      try {
        downloads.length = 0
        for (let i = 0; i < 150 && !document.querySelector('.rapier-draw-surface'); i++) await sleep(25)
        const doneBtn = document.querySelector('[data-act="done"], .rapier-draw-done, .rapier-draw-head button[data-act="done"]') ||
          [...document.querySelectorAll('.rapier-draw-surface button')].find(b => /done/i.test(b.textContent) || b.dataset.act === 'done')
        if (!doneBtn) {
          throw new Error('Draw Done button not found: ' + [...document.querySelectorAll('.rapier-draw-surface button')].map(b => b.outerHTML).join(' | '))
        }
        doneBtn.click()
        for (let i = 0; i < 150 && !document.querySelector('.rapier-draw-save button[data-download="ora"]'); i++) await sleep(25)
        const oraDlBtn = document.querySelector('.rapier-draw-save button[data-download="ora"]')
        if (!oraDlBtn) {
          throw new Error('Draw ORA button not found: ' + (document.querySelector('.rapier-draw-save')?.innerHTML || 'no save panel'))
        }
        oraDlBtn.click()
        for (let i = 0; i < 200 && !downloads.some(d => d.filename.endsWith('.ora')); i++) await sleep(30)
        const oraDl = downloads.find(d => d.filename.endsWith('.ora'))
        if (!oraDl) throw new Error('ORA download did not fire, got: ' + JSON.stringify(downloads.map(d => d.filename)))
        oraExportedBytes = new Uint8Array(await oraDl.blob.arrayBuffer())
        const exitBtn = document.querySelector('.rapier-draw-save button[data-act="exit"]')
        if (exitBtn) exitBtn.click()
        for (let i = 0; i < 100 && document.querySelector('.rapier-draw-save'); i++) await sleep(25)

        zipExportedBytes = globalThis.RapierZipRecords.zipStored([
          {name: 'notes/orchard.md', bytes: docA, modifiedAt: new RealDate(fixedStamp)},
          {name: 'notes/river.md', bytes: restoredVersion1Text, modifiedAt: new RealDate(fixedStamp)},
        ])
      } finally {
        globalThis.Date = RealDate
      }
      const reimportedOra = await globalThis.RapierImageArchive.readOpenRaster(new Blob([oraExportedBytes], {type: 'image/openraster'}))
      let binStr = ''
      for (const b of reimportedOra.bytes) binStr += String.fromCharCode(b)
      const exportedOraPixels = await imagePixelsSha256('data:' + reimportedOra.codec + ';base64,' + btoa(binStr))

      return {
        compareFiles: {
          names: fileCompareNames,
          summary: fileCompareSummary,
          blocksHtmlSha256: await sha256Hex(fileCompareBlocksHtml),
          sourceHtmlSha256: await sha256Hex(fileCompareSourceHtml),
          exportedBlockHtml: exportedBlockComparison,
          exportedSourceHtml: exportedSourceComparison,
        },
        compareVersions: {
          version0Names,
          version0Summary,
          version0HtmlSha256: await sha256Hex(version0Html),
          version1Summary,
          restoredTextBytes: new TextEncoder().encode(restoredVersion1Text).byteLength,
          restoredTextSha256: await sha256Hex(restoredVersion1Text),
        },
        imports: {
          textpack: {
            markdownBytes: new TextEncoder().encode(textpackMarkdown).byteLength,
            markdownSha256: await sha256Hex(textpackMarkdown),
            pixels: textpackPixels,
          },
          openraster: {
            markdownBytes: new TextEncoder().encode(oraMarkdown).byteLength,
            markdownSha256: await sha256Hex(oraMarkdown),
            pixels: oraPixels,
          },
          fontZip: {
            id: importedFont.id,
            family: importedFont.family,
            format: importedFont.format,
            dataSha256: await sha256Hex(rawFontBytes),
            pixels: fontPixels,
          },
        },
        exports: {
          oraBytes: oraExportedBytes.byteLength,
          oraSha256: await sha256Hex(oraExportedBytes),
          oraPixels: exportedOraPixels,
          zipBytes: zipExportedBytes.byteLength,
          zipSha256: await sha256Hex(zipExportedBytes),
        },
      }
    } finally {
      URL.createObjectURL = origCreateObjectURL
      HTMLAnchorElement.prototype.click = origClick

    }
  }, fixturesB64)

  await browser.call(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms))
    const style = document.createElement('style')
    style.id = 'proof-freeze'
    style.textContent = '*,*::before,*::after{transition:none!important;animation:none!important;caret-color:transparent!important}'
    document.head.appendChild(style)
    const chooseFile = (id, file) => {
      const input = document.getElementById(id)
      const dt = new DataTransfer()
      dt.items.add(file)
      input.files = dt.files
      input.dispatchEvent(new Event('change', {bubbles: true}))
    }
    chooseFile('file-input', new File(['# Alpha\n\nOne line.\n'], 'a.md', {type: 'text/markdown'}))
    for (let i = 0; i < 100 && _rapierSourceText() !== '# Alpha\n\nOne line.\n'; i++) await sleep(25)
    chooseFile('compare-file-input', new File(['# Alpha\n\nTwo lines.\n'], 'b.md', {type: 'text/markdown'}))
    for (let i = 0; i < 150 && (document.documentElement.dataset.compare !== 'on' || !document.getElementById('compare-summary-counts')?.textContent); i++) await sleep(25)
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
  })
  const compareViewportShot = await browser.screenshotRgba()
  await browser.call(async () => {
    document.getElementById('proof-freeze')?.remove()
    document.querySelector('[data-action="compare-close"]')?.click()
    await new Promise(r => setTimeout(r, 60))
  })

  return {...suiteResult, compareViewportShot}
}

async function runRecoveryOfflineNoParts(repoDir) {
  const srv = await serveRepo(repoDir)
  const browser = await launchChromium()
  try {
    await browser.send('Page.navigate', {url: srv.origin + '/rapier.html'})
    await waitForBoot(browser)
    await browser.call(async () => {
      if (!navigator.serviceWorker.controller) {
        await navigator.serviceWorker.register('./sw.js', {scope: './', updateViaCache: 'none'})
      }
      await navigator.serviceWorker.ready
      return true
    })
    await reloadAndWait(browser, false)
    const initialPartReqs = srv.requests.filter(u => u.includes('rapier-compare-') || u.includes('rapier-archive-') || u.includes('rapier-notes-'))
    assert.deepEqual(initialPartReqs, [], 'neither compare, archive nor notes fetched before offline cut')

    await browser.call(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const dt = new DataTransfer()
      dt.items.add(new File(['# Offline Rescue Draft\n\nInitial line.\n'], 'rescue-draft.md', {type: 'text/markdown'}))
      const fi = document.getElementById('file-input')
      fi.files = dt.files
      fi.dispatchEvent(new Event('change', {bubbles: true}))
      for (let i = 0; i < 120 && !_rapierSourceText().includes('# Offline Rescue Draft'); i++) await sleep(25)
      document.getElementById('btn-find').click()
      for (let i = 0; i < 40 && document.getElementById('find-bar').hidden; i++) await sleep(20)
      document.getElementById('btn-replace-toggle').click()
      for (let i = 0; i < 40 && document.getElementById('replace-bar').hidden; i++) await sleep(20)
      const findIn = document.getElementById('find-input')
      const replIn = document.getElementById('replace-input')
      findIn.value = 'Initial line.'
      findIn.dispatchEvent(new Event('input', {bubbles: true}))
      for (let i = 0; i < 100 && document.querySelector('#find-count .find-count__tot')?.textContent !== '1'; i++) await sleep(20)
      replIn.value = 'Saved with no network and neither part installed.'
      document.querySelector('[data-action="replace-all"]').click()
      await sleep(80)
      document.getElementById('btn-find').click()
      for (let i = 0; i < 150; i++) {
        if (Object.keys(localStorage).some(k => k.startsWith('rapier:recovery:snapshot:'))) break
        await sleep(30)
      }

      const root = await navigator.storage.getDirectory()
      const notesDir = await root.getDirectoryHandle('notes', {create: true})
      const writeOpfs = async (name, content) => {
        const fh = await notesDir.getFileHandle(name, {create: true})
        const w = await fh.createWritable()
        await w.write(new TextEncoder().encode(content))
        await w.close()
      }
      await writeOpfs('garden-note.md', '# Garden Note\n\nRecovered from OPFS into ZIP offline.\n')
      await writeOpfs('notes.json', JSON.stringify({
        version: 1,
        notes: {'garden-note.md': {title: 'Garden Note', updatedAt: 1763208000000}},
      }))
    })

    await srv.close()
    await browser.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })

    await reloadAndWait(browser, false)

    const partStates = await browser.call(async () => ({
      compare: typeof RapierParts !== 'undefined' && RapierParts.has('compare') ? (await RapierParts.check('compare'))?.status : 'core',
      archive: typeof RapierParts !== 'undefined' && RapierParts.has('archive') ? (await RapierParts.check('archive'))?.status : 'core',
      notes: typeof RapierParts !== 'undefined' && RapierParts.has('notes') ? (await RapierParts.check('notes'))?.status : 'core',
    }))

    const rescueFiles = await browser.call(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const sha256Hex = async bytes => {
        const buf = await crypto.subtle.digest('SHA-256', bytes)
        return Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, '0')).join('')
      }
      if (!document.querySelector('.rapier-boot-failure')) {
        const tpl = document.getElementById('rapier-boot-failure-later')
        if (tpl?.content) document.body.appendChild(tpl.content.cloneNode(true))
        else {
          const d = document.createElement('div')
          d.className = 'rapier-boot-failure'
          document.body.appendChild(d)
        }
      }
      const fixedStamp = 1763208000000
      const RealDate = Date
      globalThis.Date = class extends RealDate {
        constructor(...args) { super(...(args.length ? args : [fixedStamp])) }
        static now() { return fixedStamp }
      }
      const origLastModified = Object.getOwnPropertyDescriptor(File.prototype, 'lastModified')
      Object.defineProperty(File.prototype, 'lastModified', {configurable: true, get: () => fixedStamp})

      const captured = []
      const blobByUrl = new Map()
      const origCreateObjectURL = URL.createObjectURL
      URL.createObjectURL = blob => {
        const u = origCreateObjectURL.call(URL, blob)
        blobByUrl.set(u, blob)
        return u
      }
      const origClick = HTMLAnchorElement.prototype.click
      HTMLAnchorElement.prototype.click = function() {
        const blob = blobByUrl.get(this.href)
        if (blob) captured.push({filename: this.download || 'download', blob})
      }
      try {
        if (typeof globalThis._rapierRescueStartupImpl !== 'function') {
          const rescueScript = document.getElementById('rapier-boot-rescue')?.textContent
          if (!rescueScript) throw new Error('Missing #rapier-boot-rescue inline script')
          ;(0, eval)(rescueScript)
        }
        await globalThis._rapierRescueStartupImpl()
        for (let i = 0; i < 100; i++) {
          const st = document.getElementById('rapier-startup-rescue')?.dataset.state
          if (st && st !== 'loading') break
          await sleep(30)
        }
        const links = [...document.querySelectorAll('#rapier-startup-rescue a[download]')]
        for (const link of links) {
          const beforeLen = captured.length
          link.dispatchEvent(new MouseEvent('click', {bubbles: true, cancelable: true}))
          for (let w = 0; w < 100 && captured.length === beforeLen; w++) await sleep(25)
        }
        const out = []
        for (const item of captured) {
          const bytes = new Uint8Array(await item.blob.arrayBuffer())
          out.push({
            filename: item.filename,
            bytesLength: bytes.byteLength,
            sha256: await sha256Hex(bytes),
          })
        }
        return out
      } finally {
        globalThis.Date = RealDate
        if (origLastModified) Object.defineProperty(File.prototype, 'lastModified', origLastModified)
        URL.createObjectURL = origCreateObjectURL
        HTMLAnchorElement.prototype.click = origClick
      }
    })

    return {partStates, rescueFiles}
  } finally {
    await browser.close()
    try { await srv.close() } catch {}
  }
}

async function checkPortableDownloadBehavior(repoDir) {
  const srv = await serveRepo(repoDir)
  const browser = await launchChromium()
  try {
    await browser.send('Page.navigate', {url: srv.origin + '/rapier.html'})
    await waitForBoot(browser)
    const portableHtml = await browser.call(async () => {
      const sleep = ms => new Promise(r => setTimeout(r, ms))
      const dt = new DataTransfer()
      dt.items.add(new File(['# Portable Note\n\nPlain paragraph.\n'], 'portable-note.md', {type: 'text/markdown'}))
      const fi = document.getElementById('file-input')
      fi.files = dt.files
      fi.dispatchEvent(new Event('change', {bubbles: true}))
      for (let i = 0; i < 100 && !_rapierSourceText().includes('# Portable Note'); i++) await sleep(25)

      const blobs = []
      const blobByUrl = new Map()
      const origCreate = URL.createObjectURL
      const origClick = HTMLAnchorElement.prototype.click

      URL.createObjectURL = blob => {
        const u = origCreate.call(URL, blob)
        blobByUrl.set(u, blob)
        return u
      }
      HTMLAnchorElement.prototype.click = function() {
        const b = blobByUrl.get(this.href)
        if (b) blobs.push(b)
      }
      try {
        document.getElementById('btn-overflow').click()
        for (let i = 0; i < 60 && document.getElementById('settings-overlay').inert; i++) await sleep(20)
        document.getElementById('settings-export-btn').click()
        await sleep(60)
        const shareBtn = document.querySelector('[data-action="export-choice"][data-value="html-editor"]')
        shareBtn.click()
        const edOv = document.getElementById('editor-file-overlay')
        for (let i = 0; i < 300 && (edOv.inert || edOv.getAttribute('aria-hidden') === 'true' || !edOv.querySelector('[data-editor-file="go"] .export-choice__description')?.textContent); i++) await sleep(30)
        await sleep(50)
        edOv.querySelector('[data-editor-file="go"]').click()
        for (let i = 0; i < 300 && !blobs.length; i++) await sleep(30)
        if (!blobs.length) throw new Error('Portable editor download blob did not fire')
        return await blobs[0].text()
      } finally {
        URL.createObjectURL = origCreate
        HTMLAnchorElement.prototype.click = origClick

      }
    })
    const tmpPortable = path.join(WORK_SCRATCH, 'portable-' + Date.now() + '.rapier.html')
    fs.writeFileSync(tmpPortable, portableHtml)
    await srv.close()

    const offlineBrowser = await launchChromium()
    try {
      await navigateStandaloneHtmlOffline(offlineBrowser, tmpPortable)
      const info = await offlineBrowser.call(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms))
        const sealed = typeof RapierParts !== 'undefined' ? RapierParts.sealed() : false
        const inlineParts = [...document.querySelectorAll('script[id^="rapier-part-"]')].map(el => el.id)
        const dialogs = []

        const dt1 = new DataTransfer()
        dt1.items.add(new File(['# Second\n'], 'second.md', {type: 'text/markdown'}))
        const cfi = document.getElementById('compare-file-input')
        cfi.files = dt1.files
        cfi.dispatchEvent(new Event('change', {bubbles: true}))
        await sleep(250)
        const compareWorked = document.documentElement.dataset.compare === 'on' && !!document.getElementById('compare-summary-counts')?.textContent
        const confirmOverlay = document.getElementById('confirm-overlay')
        if (confirmOverlay && !confirmOverlay.hidden && confirmOverlay.getAttribute('aria-hidden') !== 'true') {
          dialogs.push(confirmOverlay.innerText.replace(/\s+/g, ' ').trim())
          confirmOverlay.querySelector('[data-action="confirm-cancel"], button')?.click()
          await sleep(60)
        }
        if (document.documentElement.dataset.compare === 'on') {
          document.querySelector('[data-action="compare-close"]')?.click()
          await sleep(60)
        }

        const dt2 = new DataTransfer()
        dt2.items.add(new File([new Uint8Array([80, 75, 3, 4])], 'tiny.ora', {type: 'image/openraster'}))
        const fi = document.getElementById('file-input')
        fi.files = dt2.files
        fi.dispatchEvent(new Event('change', {bubbles: true}))
        await sleep(250)
        if (confirmOverlay && !confirmOverlay.hidden && confirmOverlay.getAttribute('aria-hidden') !== 'true') {
          dialogs.push(confirmOverlay.innerText.replace(/\s+/g, ' ').trim())
          confirmOverlay.querySelector('[data-action="confirm-cancel"], button')?.click()
        }
        const fontRes = await globalThis.RapierDrawFonts.importFonts([
          new File([new Uint8Array([80, 75, 3, 4])], 'fonts.zip', {type: 'application/zip'}),
        ])
        return {sealed, inlineParts, compareWorked, dialogs, fontRefused: fontRes.refused}
      })
      return {bytes: Buffer.byteLength(portableHtml), ...info}
    } finally {
      await offlineBrowser.close()
      fs.rmSync(tmpPortable, {force: true})
    }
  } finally {
    await browser.close()
    try { await srv.close() } catch {}
  }
}

const fixturesB64 = {
  textpack: Buffer.from(textpackBytes).toString('base64'),
  ora: Buffer.from(oraBytes).toString('base64'),
  fontZip: Buffer.from(fontZipBytes).toString('base64'),
}

async function resolveJxlPixels(metrics) {
  for (const key of ['textpack', 'openraster']) {
    const jxlSrc = metrics.imports[key]?.pixels?.jxlUrl
    if (!jxlSrc) continue
    const buf = Buffer.from(jxlSrc.replace(/^data:image\/jxl;base64,/i, ''), 'base64')
    const jxlBytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength)
    const decoded = await decodeJxl(jxlBytes)
    const rgba = decoded.data instanceof Uint8Array
      ? decoded.data
      : new Uint8Array(decoded.data.buffer, decoded.data.byteOffset, decoded.data.byteLength)
    const rgbaSha256 = crypto.createHash('sha256').update(rgba).digest('hex')
    metrics.imports[key].pixels = {
      width: decoded.width,
      height: decoded.height,
      rgbaBytes: rgba.byteLength,
      rgbaSha256,
    }
  }
  return metrics
}

async function runWebsite(repoDir, checkLazyParts) {
  const srv = await serveRepo(repoDir)
  const browser = await launchChromium()
  try {
    await browser.send('Page.navigate', {url: srv.origin + '/rapier.html'})
    await waitForBoot(browser)
    const beforeUsePartRequests = srv.requests.filter(u => u.startsWith('/parts/'))
    if (checkLazyParts) {
      assert.equal(beforeUsePartRequests.some(u => u.includes('rapier-compare-')), false, 'compare part must not fetch at startup')
      assert.equal(beforeUsePartRequests.some(u => u.includes('rapier-archive-')), false, 'archive part must not fetch at startup')
    }
    const results = await runSuiteInPage(browser, fixturesB64)
    const afterUsePartRequests = srv.requests.filter(u => u.startsWith('/parts/'))
    if (checkLazyParts) {
      assert.equal(afterUsePartRequests.some(u => u.includes('rapier-compare-')), true, 'compare part fetched on first use')
      assert.equal(afterUsePartRequests.some(u => u.includes('rapier-archive-')), true, 'archive part fetched on first use')
    }
    await resolveJxlPixels(results)
    return {beforeUsePartRequests, afterUsePartRequests, results}
  } finally {
    await browser.close()
    await srv.close()
  }
}

async function runOfflineInstalled(repoDir) {
  const srv = await serveRepo(repoDir)
  const browser = await launchChromium()
  try {
    await browser.send('Page.navigate', {url: srv.origin + '/rapier.html'})
    await waitForBoot(browser)
    await browser.call(async () => {
      if (!navigator.serviceWorker.controller) {
        await navigator.serviceWorker.register('./sw.js', {scope: './', updateViaCache: 'none'})
      }
      await navigator.serviceWorker.ready
    })
    await reloadAndWait(browser, false)
    await browser.call(async () => {
      if (typeof RapierParts !== 'undefined') {
        for (const id of ['compare', 'archive', 'drawing']) {
          if (RapierParts.has(id)) await RapierParts.need(id)
        }
        if (!RapierParts.has('archive') && RapierParts.has('notes')) {
          await RapierParts.need('notes')
        }
      }
    })
    await srv.close()
    await browser.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0,
    })
    await reloadAndWait(browser, false)
    const swResults = await runSuiteInPage(browser, fixturesB64)

    const savedCopyBrowser = await launchChromium()
    try {
      await navigateStandaloneHtmlOffline(savedCopyBrowser, path.join(repoDir, 'dist/chatgpt/rapier.html'))
      const savedCopyResults = await runSuiteInPage(savedCopyBrowser, fixturesB64)
      await resolveJxlPixels(swResults)
      await resolveJxlPixels(savedCopyResults)
      return {swResults, savedCopyResults}
    } finally {
      await savedCopyBrowser.close()
    }
  } finally {
    await browser.close()
    try { await srv.close() } catch {}
  }
}

console.log('Running website proof on base and after...')
const webBase = await runWebsite(baselineRepo, false)
const webAfter = await runWebsite(afterRepo, true)
assert.deepEqual(webAfter.results, webBase.results, 'Website results must match base byte-for-byte and pixel-for-pixel')

console.log('Running offline installed + fresh offline saved-copy proof on base and after...')
const offlineBase = await runOfflineInstalled(baselineRepo)
const offlineAfter = await runOfflineInstalled(afterRepo)
assert.deepEqual(offlineAfter.swResults, offlineBase.swResults, 'Offline installed SW results must match base byte-for-byte and pixel-for-pixel')
assert.deepEqual(offlineAfter.savedCopyResults, offlineBase.savedCopyResults, 'Fresh offline saved copy results must match base byte-for-byte and pixel-for-pixel')

console.log('Running offline recovery download proof with neither part installed...')
const rescueBase = await runRecoveryOfflineNoParts(baselineRepo)
const rescueAfter = await runRecoveryOfflineNoParts(afterRepo)
assert.equal(rescueAfter.partStates.compare, 'absent', 'compare part is absent during offline recovery')
assert.equal(rescueAfter.partStates.archive, 'absent', 'archive part is absent during offline recovery')
assert.ok(rescueAfter.rescueFiles.some(f => f.filename.endsWith('.md')), 'recovery downloaded draft/note .md')
assert.ok(rescueAfter.rescueFiles.some(f => f.filename.endsWith('.zip')), 'recovery downloaded Notes .zip with no part and no network')
assert.deepEqual(rescueAfter.rescueFiles, rescueBase.rescueFiles, 'Offline recovery download bytes must match base byte-for-byte')

console.log('Checking Portable editor download (.rapier.html) side-by-side behavior...')
const portableBase = await checkPortableDownloadBehavior(baselineRepo)
const portableAfter = await checkPortableDownloadBehavior(afterRepo)

const summary = {
  website: {
    beforeUsePartRequests: webAfter.beforeUsePartRequests,
    afterUsePartRequests: webAfter.afterUsePartRequests,
    matchedBaseByteAndPixel: true,
    metrics: webAfter.results,
  },
  offlineInstalledSw: {
    matchedBaseByteAndPixel: true,
    metrics: offlineAfter.swResults,
  },
  offlineSavedCopy: {
    matchedBaseByteAndPixel: true,
    metrics: offlineAfter.savedCopyResults,
  },
  offlineRecoveryNoParts: {
    matchedBaseByteForByte: true,
    partStates: rescueAfter.partStates,
    files: rescueAfter.rescueFiles,
  },
  portableEditorDownload: {
    base: portableBase,
    after: portableAfter,
  },
}

fs.rmSync(WORK_SCRATCH, {recursive: true, force: true})
if (outJsonPath) fs.writeFileSync(outJsonPath, JSON.stringify(summary, null, 2) + '\n')
await closeJxl()
console.log('ALL CHROMIUM PROOFS PASSED!')
