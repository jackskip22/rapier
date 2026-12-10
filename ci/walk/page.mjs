// Reads and drives the app's page over DevTools on loopback (the port the app's own test hook opens, RAPIER_TEST_DEVTOOLS_PORT).
//   node page.mjs <port> read             the view's title, text, and every visible control (inside the app's own view only)
//   node page.mjs <port> scale <factor>   the page laid out as at that Windows display scale (device scale factor and the window's CSS size), 1 clears it
//   node page.mjs <port> where <regex>    where that control is: its centre in the page's CSS pixels and the page's width, to turn into screen pixels
//   node page.mjs <port> stroke           a real mouse drag across the biggest visible canvas (press, 25 moves, release), as a person paints
//   node page.mjs <port> arm              count pointer events reaching the page (then `diag` reads them with what the page can draw with)
//   node page.mjs <port> diag
//   node page.mjs <port> click <regex>    a real mouse press and release at the centre of the first visible control whose label matches
const [port = '9222', mode = 'read', rawPattern = ''] = process.argv.slice(2)
const pattern = rawPattern.replace(/^\(\?i\)/, '')   // PowerShell-style inline flag: the match is always case-insensitive here
const send = (ws, id, method, params = {}) => new Promise((resolve) => {
  const on = (m) => { const d = JSON.parse(m.data); if (d.id === id) { ws.removeEventListener('message', on); resolve(d.result) } }
  ws.addEventListener('message', on); ws.send(JSON.stringify({id, method, params}))
})
try {
  const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
  const page = pages.find((p) => p.type === 'page') || pages[0]
  if (!page) throw new Error('no page listed')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('devtools socket')) })
  if (mode === 'arm') {
    await send(ws, 20, 'Runtime.evaluate', {expression: `window.__walk = {pointerdown: 0, pointermove: 0, pointerup: 0, target: ''}; for (const t of ['pointerdown', 'pointermove', 'pointerup']) addEventListener(t, (e) => { __walk[t]++; __walk.target = (e.target.tagName + '.' + String(e.target.className)).slice(0, 80) }, true); 'armed'`})
    console.log(JSON.stringify({armed: true})); ws.close(); process.exit(0)
  }
  if (mode === 'diag') {
    const out = (await send(ws, 21, 'Runtime.evaluate', {expression: `(() => { const gl2 = (() => { try { return !!document.createElement('canvas').getContext('webgl2') } catch (e) { return String(e) } })(); const gl = (() => { try { return !!document.createElement('canvas').getContext('webgl') } catch (e) { return String(e) } })(); const c = [...document.querySelectorAll('canvas')].map((e) => { const r = e.getBoundingClientRect(); return {w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y), cls: String(e.className).slice(0, 40)} }); const mid = document.elementFromPoint(innerWidth / 2, innerHeight / 2); const root = document.querySelector('[aria-label^="Draw canvas"]'); const draw = root ? {tag: root.tagName, descendants: root.querySelectorAll('*').length, svgPaths: root.querySelectorAll('path').length, rect: (() => { const r = root.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)] })()} : null; const undo = [...document.querySelectorAll('button')].find((b) => /undo/i.test(b.getAttribute('aria-label') || b.innerText || '')); const svgs = document.querySelectorAll('svg').length, allPaths = document.querySelectorAll('svg path').length; return JSON.stringify({events: window.__walk || null, webgl2: gl2, webgl: gl, gpu: !!navigator.gpu, canvases: c, draw, undoDisabled: undo ? !!undo.disabled : null, svgs, allPaths, atCentre: mid ? (mid.tagName + '.' + String(mid.className)).slice(0, 80) : null, innerWidth, innerHeight}) })()`})).result.value
    console.log(out); ws.close(); process.exit(0)
  }
  if (mode === 'stroke') {
    const box = JSON.parse((await send(ws, 7, 'Runtime.evaluate', {expression: `(() => { const c = [...document.querySelectorAll('canvas,svg,[aria-label^="Draw canvas"]')].filter((e) => e.getBoundingClientRect().width > 200 && e.getBoundingClientRect().height > 200).sort((a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height - a.getBoundingClientRect().width * a.getBoundingClientRect().height)[0]; if (!c) return JSON.stringify({none: true}); const r = c.getBoundingClientRect(); return JSON.stringify({x: r.x, y: r.y, w: r.width, h: r.height}) })()`})).result.value)
    if (box.none) { console.log(JSON.stringify({stroked: false})); ws.close(); process.exit(0) }
    const at = (t) => ({x: box.x + box.w * (0.3 + 0.4 * t), y: box.y + box.h * (0.45 + 0.15 * Math.sin(t * Math.PI))})
    await send(ws, 8, 'Input.dispatchMouseEvent', {type: 'mouseMoved', ...at(0), button: 'none'})
    await send(ws, 9, 'Input.dispatchMouseEvent', {type: 'mousePressed', ...at(0), button: 'left', buttons: 1, clickCount: 1, pointerType: 'mouse'})
    for (let i = 1; i <= 25; i++) { await send(ws, 10 + i, 'Input.dispatchMouseEvent', {type: 'mouseMoved', ...at(i / 25), button: 'left', buttons: 1, pointerType: 'mouse'}); await new Promise((r) => setTimeout(r, 30)) }
    await send(ws, 50, 'Input.dispatchMouseEvent', {type: 'mouseReleased', ...at(1), button: 'left', clickCount: 1, pointerType: 'mouse'})
    console.log(JSON.stringify({stroked: true, canvas: box})); ws.close(); process.exit(0)
  }
  const expression = `(() => { const view = document.querySelector('.rapier-jxl-view') || document.body; const roots = [view, ...document.querySelectorAll('.pro-sheet-overlay.open, #rapier-converter-pro.open, dialog[open]')];
    const label = (e) => (e.innerText || e.value || e.getAttribute('aria-label') || e.title || '').trim().replace(/\\s+/g, ' ').slice(0, 80);
    const seen = roots.flatMap((root) => [...root.querySelectorAll('button,a,[role=button],[role=tab],input,select,label,[tabindex]')]).map((e) => { const r = e.getBoundingClientRect(); return {e, r, text: label(e)} }).filter((x) => x.r.width > 0 && x.r.height > 0 && !x.e.closest('[inert]'));
    if (${JSON.stringify(mode)} === 'where') { const rx = new RegExp(${JSON.stringify(pattern)}, 'i'); const hit = seen.find((x) => rx.test(x.text)); if (hit) { hit.e.scrollIntoView({block: 'center'}); hit.r = hit.e.getBoundingClientRect() } return JSON.stringify(hit ? {x: hit.r.x + hit.r.width / 2, y: hit.r.y + hit.r.height / 2, width: innerWidth, text: hit.text} : {none: true}) }
    if (${JSON.stringify(mode)} === 'click') { const rx = new RegExp(${JSON.stringify(pattern)}, 'i'); const hit = seen.find((x) => rx.test(x.text)); if (hit) { hit.e.scrollIntoView({block: 'center'}); hit.r = hit.e.getBoundingClientRect() } return JSON.stringify(hit ? {x: hit.r.x + hit.r.width / 2, y: hit.r.y + hit.r.height / 2, text: hit.text} : {none: true}) }
    return JSON.stringify({title: document.title, viewFound: !!document.querySelector('.rapier-jxl-view'), text: roots.map((r) => r.innerText).join('\n').slice(0, 3000), controls: seen.map((x) => ({tag: x.e.tagName, text: x.text, disabled: !!x.e.disabled}))}) })()`
  if (mode === 'scale') {
    const n = Number(pattern) || 1
    if (n === 1) await send(ws, 3, 'Emulation.clearDeviceMetricsOverride')
    else {
      const size = JSON.parse((await send(ws, 4, 'Runtime.evaluate', {expression: 'JSON.stringify({w: window.innerWidth, h: window.innerHeight})'})).result.value)
      await send(ws, 5, 'Emulation.setDeviceMetricsOverride', {width: Math.round(size.w / n), height: Math.round(size.h / n), deviceScaleFactor: n, mobile: false})
    }
    await new Promise((r) => setTimeout(r, 1500))
    console.log((await send(ws, 6, 'Runtime.evaluate', {expression: `JSON.stringify({scale: ${n}, dpr: devicePixelRatio, cssWidth: innerWidth, overflowX: document.scrollingElement.scrollWidth > innerWidth + 1, viewOverflowX: (document.querySelector('.rapier-jxl-view')?.scrollWidth || 0) > innerWidth + 1})`})).result.value)
    ws.close(); process.exit(0)
  }
  const found = JSON.parse((await send(ws, 1, 'Runtime.evaluate', {expression})).result.value)
  if (mode === 'click') {
    if (found.none) console.log(JSON.stringify({clicked: false}))
    else {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send(ws, 2, 'Input.dispatchMouseEvent', {type, x: found.x, y: found.y, button: 'left', clickCount: 1, buttons: type === 'mousePressed' ? 1 : 0})
      console.log(JSON.stringify({clicked: true, text: found.text}))
    }
  } else if (mode === 'where') console.log(JSON.stringify(found))
  else console.log(JSON.stringify(found))
  ws.close()
} catch (e) { console.log(JSON.stringify({error: String(e.message || e)})) }
process.exit(0)
