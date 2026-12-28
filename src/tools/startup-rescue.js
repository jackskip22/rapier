async function _rapierRescueStartup() {
  if (globalThis.RapierBenchRoute === true || globalThis.RapierBenchSession?.active === true) return;
  const panel = document.querySelector('.rapier-boot-failure');
  if (!panel || document.getElementById('rapier-startup-rescue')) return;
  panel.inert = false; panel.removeAttribute('aria-hidden');
  document.documentElement.classList.remove('rapier-engine-modal-locked');
  const section = document.createElement('section'), status = document.createElement('p'), files = document.createElement('div');
  const retry = document.createElement('button'), controls = document.createElement('style'), urls = new Set();
  controls.textContent = '#rapier-startup-rescue :is(a,button){box-sizing:border-box;width:100%;min-height:44px;padding:.65rem 0;border:0;background:none;color:inherit;font:inherit;overflow-wrap:anywhere;text-decoration:underline;text-underline-offset:.2em}'
    + '#rapier-startup-rescue :is(a,button):not([hidden]){display:block}'
    + '#rapier-startup-rescue :is(a,button):focus-visible{outline:none;text-decoration-thickness:3px}';
  const plain = _rapierPlainEditor(panel, controls);
  section.id = 'rapier-startup-rescue'; section.dataset.state = 'loading';
  section.style.marginTop = '1.5rem';
  panel.style.maxHeight = '100dvh'; panel.style.overflow = 'auto'; panel.style.boxSizing = 'border-box';
  retry.type = 'button'; retry.textContent = 'Read saved work again'; retry.hidden = true;
  section.append(controls, files, status, retry); panel.append(section);
  let result = null, generation = 0;
  const releaseUrls = () => { for (const url of urls) URL.revokeObjectURL(url); urls.clear(); };
  const renderStatus = () => {
    const errors = result?.errors || [], count = files.childElementCount;
    status.textContent = result?.kept || errors.join(' ') || (count ? 'Download your saved documents.'
      : result?.pending ? 'Finding saved documents…' : 'No saved documents found in this browser.');
    section.dataset.state = errors.length ? 'partial' : result?.pending ? 'loading' : 'ready'; retry.hidden = !errors.length;
  };
  const linkFor = (row, names, born) => {
    const link = document.createElement('a'); let busy = false, name = row.name, number = 2;
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : '';
    while (names.has(name.toLowerCase())) name = stem + '-' + number++ + extension;
    names.add(name.toLowerCase());
    link.href = '#'; link.download = name; link.textContent = name;
    link.addEventListener('click', async event => {
      if (link.getAttribute('href') !== '#') return;
      event.preventDefault(); if (busy) return; busy = true;
      try {
        const blob = row.blob || await row.read();
        if (born !== generation) return;
        const files = await _rapierAppFiles('exportArtifact');
        if (files) { await files.exportArtifact(blob, name); renderStatus(); return; }
        const url = URL.createObjectURL(blob); urls.add(url); link.href = url; link.click(); renderStatus();
        setTimeout(() => { URL.revokeObjectURL(url); urls.delete(url); if (link.href === url) link.href = '#'; }, 60000);
      } catch (error) {
        if (born !== generation) return;
        const message = 'This saved file could not be read: ' + String(error?.message || error);
        if (!result.errors.includes(message)) result.errors.push(message);
        renderStatus(); console.warn('[rapier] saved document could not be read', error);
      } finally { busy = false; }
    });
    return link;
  };
  const read = async () => {
    const born = ++generation; retry.disabled = true; status.textContent = 'Finding saved documents…'; section.dataset.state = 'loading';
    const names = new Set(), links = new WeakMap();
    releaseUrls(); files.replaceChildren();
    const render = next => {
      if (born !== generation) return;
      result = next; const fragment = document.createDocumentFragment();
      for (const row of [...result.drafts, ...result.notes, ...result.archives]) {
        if (!links.has(row)) links.set(row, linkFor(row, names, born));
        fragment.appendChild(links.get(row));
      }
      files.replaceChildren(fragment); renderStatus(); retry.disabled = false;
      plain?.offer(result.drafts[0]);
    };
    try {
      render(await globalThis.RapierBootRecovery.collect({onUpdate: render}));
    } catch (error) {
      section.dataset.state = 'partial'; retry.hidden = false;
      status.textContent = 'Saved work could not be read: ' + String(error?.message || error);
    } finally { if (born === generation) retry.disabled = false; }
  };
  if (globalThis.RAPIER_APPS_HOST === true && window.parent !== window) _rapierChatWords(row => { if (plain?.offer(row, true)) section.hidden = true; });
  retry.addEventListener('click', read); addEventListener('pagehide', releaseUrls, {once: true});
  await read();
}

function _rapierChatWords(show) {
  const send = message => window.parent.postMessage({jsonrpc: '2.0', ...message}, '*');
  addEventListener('message', event => {
    const value = event.data;
    if (event.source !== window.parent || value?.jsonrpc !== '2.0') return;
    if (value.id === 'rapier-rescue' && value.result) {
      send({method: 'ui/notifications/initialized', params: {}});
      const height = Math.max(560, document.documentElement.scrollHeight);
      send({method: 'ui/notifications/size-changed', params: {height}});
      try { window.openai?.notifyIntrinsicHeight?.(height); } catch (_) {}
    }
    const given = value.method === 'ui/notifications/tool-result' && value.params?._meta?.rapier?.snapshot;
    if (typeof given?.text !== 'string') return;
    const row = (text, name) => ({text, name: name || given.filename || 'document.md', encoding: 'utf-8', bom: false});
    show(row(given.text));
    const open = indexedDB.open('rapier-paired-copy', 1);
    open.onupgradeneeded = () => open.transaction.abort();
    open.onsuccess = () => {
      const asked = open.result.transaction('copies').objectStore('copies').getAll();
      asked.onsuccess = () => {
        const later = asked.result.filter(each => each?.documentId === given.documentId && typeof each.text === 'string' && !each.aside
          && (each.acts ? each.acts.length : each.revision >= given.revision)).sort((a, b) => a.keptAt - b.keptAt).at(-1);
        if (later) show(row(later.text, later.filename));
        open.result.close();
      };
    };
  });
  send({id: 'rapier-rescue', method: 'ui/initialize', params: {appInfo: {name: 'Rapier', version: document.querySelector('meta[name="rapier-version"]').content},
    appCapabilities: {}, protocolVersion: '2026-01-26'}});
}

async function _rapierAppFiles(...names) {
  if (!globalThis.RapierHost) return null;
  const found = () => { const files = globalThis.RapierPlatform?.files;
    return names.every(name => typeof files?.[name] === 'function') ? files : null; };
  if (!found() && typeof globalThis.RapierPlatform?.environment?.ready === 'function')
    await Promise.race([Promise.resolve().then(() => globalThis.RapierPlatform.environment.ready()).catch(() => {}), new Promise(done => setTimeout(done, 16000))]);
  const files = found();
  if (!files) throw new Error('the app\'s Save did not start. Copy your text, then restart Rapier.');
  return files;
}

function _rapierPlainEditor(panel, controls) {
  if (document.getElementById('rapier-plain-editor')) return;
  const carried = document.getElementById('rapier-document');
  let text = '', name = 'untitled.md', encoding = 'utf-8', bom = false;
  if (carried) {
    text = carried.textContent.replace(/\\([\\/!r0])/g, (_, c) => c === '\\' ? '\\' : c === 'r' ? '\r' : c === '0' ? '\0' : c === '/' ? '</' : '<!');
    name = (carried.getAttribute('data-name') || 'document.md').replace(/[\\/\0]/g, '-') || 'document.md';
  }
  const title = panel.querySelector('.rapier-boot-failure__title, h1'), detail = document.getElementById('rapier-boot-failure-detail');
  const reason = detail ? (/Startup resource: (.*)$/s.exec(detail.textContent)?.[1] || '') : '';
  if (title) title.textContent = 'Rapier opened in plain text';
  const below = name => 'The full editor could not start. ' + name + ' is below exactly as saved: edit it, then Save. Reload to try the full editor again.';
  if (detail) detail.textContent = carried ? below(name)
    : 'The full editor could not start. Write below and Save, or download your saved documents. Reload to try the full editor again.';
  const editor = document.createElement('section'), area = document.createElement('textarea'), row = document.createElement('div');
  const save = document.createElement('button'), copy = document.createElement('button'), note = document.createElement('p');
  editor.id = 'rapier-plain-editor';
  editor.style.cssText = 'margin-top:1.25rem;text-align:left';
  panel.style.maxWidth = '48rem'; panel.style.width = '100%'; panel.style.boxSizing = 'border-box';
  area.value = text; area.spellcheck = true; area.setAttribute('aria-label', name);
  if (!carried) area.placeholder = 'Write here.';
  area.style.cssText = 'display:block;box-sizing:border-box;width:100%;min-height:55dvh;margin:0;padding:.85rem;border:0;border-radius:0;outline:none;resize:vertical;' +
    'background:rgba(127,127,127,.14);color:inherit;font:15px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;tab-size:4';
  row.style.cssText = 'display:flex;gap:1.5rem';
  for (const [button, label] of [[save, 'Save'], [copy, 'Copy']]) { button.type = 'button'; button.textContent = label; button.style.width = 'auto'; }
  note.style.cssText = 'min-height:1.55em';
  if (reason) { const why = document.createElement('p'); why.style.cssText = 'margin-top:.75rem;font-size:12px'; why.textContent = 'Startup resource: ' + reason; editor.append(why); }
  let edited = false, place = null, authority = '';
  const crlfOf = value => /\r\n/.test(value) && !/(?:^|[^\r])\n/.test(value);
  let crlf = crlfOf(text);
  const shown = () => text.replace(/\r\n?/g, '\n');
  area.addEventListener('input', () => { edited = area.value !== shown(); note.textContent = ''; });
  addEventListener('beforeunload', event => { if (edited) event.preventDefault(); });
  save.addEventListener('click', async () => {
    try {
      const written = await globalThis.RapierBootRecovery.saveFileBytes(crlf ? area.value.replace(/\n/g, '\r\n') : area.value, {encoding, bom, type: 'text/markdown'});
      const blob = written.blob;
      const files = await _rapierAppFiles('saveAs', 'saveInPlace');
      let saved = name;
      if (files) {
        authority ||= 'rescue:' + crypto.randomUUID();
        const options = {documentAuthority: authority, documentGeneration: 0, documentRevision: 0};
        const outcome = place ? await files.saveInPlace(blob, place.name, {...options, fileGeneration: place.generation})
          : await files.saveAs(blob, name, options);
        void outcome?.acknowledge?.(true);
        if (outcome?.status !== 'confirmed') {
          place = null;
          note.textContent = outcome?.status === 'cancelled' ? '' : 'Not saved: the app did not confirm the file. Save again.';
          return;
        }
        place = {name: outcome.destinationName || place?.name || name, generation: outcome.fileGeneration};
        saved = place.name;
      } else {
        const link = document.createElement('a'), url = URL.createObjectURL(blob);
        link.href = url; link.download = name; document.body.append(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      text = crlf ? area.value.replace(/\n/g, '\r\n') : area.value; encoding = written.encoding; bom = written.bom; edited = false;
      note.textContent = 'Saved as ' + saved + '.';
    } catch (error) {
      if (error?.nativeSaveTerminal) void error.acknowledge?.(true);
      place = null; note.textContent = 'Not saved: ' + String(error?.message || error);
    }
  });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(area.value); note.textContent = 'Copied.'; }
    catch (_) { area.focus(); area.select(); note.textContent = 'Select all is on: copy it with your keyboard or the menu.'; }
  });
  editor.prepend(area);
  row.append(save, copy);
  editor.insertBefore(row, editor.children[1] || null);
  editor.insertBefore(note, row.nextSibling);
  panel.append(editor);
  if (!controls.textContent.includes('#rapier-plain-editor'))
    controls.textContent += '#rapier-plain-editor button{box-sizing:border-box;min-height:44px;padding:.65rem 0;border:0;background:none;color:inherit;font:inherit;text-decoration:underline;text-underline-offset:.2em;cursor:pointer}'
      + '#rapier-plain-editor button:focus-visible{outline:none;text-decoration-thickness:3px}';
  if (!controls.isConnected) panel.append(controls);
  let offered = null;
  const offer = (row, saved) => {
    if (carried || !row || row === offered || edited || area.value !== shown()) return false;
    offered = row; text = row.text; crlf = crlfOf(text); name = row.name; encoding = row.encoding; bom = row.bom;
    area.value = shown(); area.setAttribute('aria-label', name); area.placeholder = '';
    if (detail) detail.textContent = saved ? below(name)
      : 'The full editor could not start. Your last draft, ' + name + ', is below: edit it, then Save. Reload to try the full editor again.';
    return true;
  };
  return {offer};
}
