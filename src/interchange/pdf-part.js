// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierEnsurePdfImportPlugin(run, tapped = false) {
  const plugin = globalThis.RapierPdfPlugin;
  if (!plugin) throw new Error('The PDF import plugin is unavailable.');
  const here = await plugin.checkInstalled(), waiting = plugin.state().update;
  if (here && tapped && waiting && !_rapierUiAndroid()) {
    _rapierImportProgress(run, 'Updating PDF reader');
    await plugin.install({signal: run.controller.signal, onProgress: fraction => _rapierImportProgress(run, 'Updating PDF reader', fraction)});
  } else if (!here && waiting?.required && !_rapierUiAndroid()) {
    if (!tapped && await rapierConfirm({title: 'Update PDF import?', message: 'Needed for this version \u00b7 ' + _rapierPluginSize(waiting.bytes), confirmLabel: 'Update', plain: true}) !== true) { showToast('PDF import needs the update', 'info'); return false; }
    _rapierImportProgress(run, 'Updating PDF reader');
    await plugin.install({signal: run.controller.signal, onProgress: fraction => _rapierImportProgress(run, 'Updating PDF reader', fraction)});
  } else if (!here) {
    const wished = typeof _rapierPersonal !== 'undefined' && _rapierPersonal?.pluginWished?.('pdf') === true;
    if (_rapierUiAndroid()) {
      const resources = globalThis.RapierPlatform?.resources;
      if (typeof resources?.ensure !== 'function') throw new Error('Google Play cannot bring the PDF reader on this device.');
      const sized = resources.installMessage?.('pdf', 'prompt') || "Google Play downloads Rapier's plug-ins pack once; they then all work offline.";
      if (!wished && !await rapierConfirm({title: 'Download PDF import?', message: sized + ' Your file stays here.', confirmLabel: 'Download'})) return false;
      _rapierImportProgress(run, 'Downloading PDF reader');
      await resources.ensure('rapier-pdf');
      if (!await plugin.checkInstalled()) throw new Error('PDF reader incomplete. Tap Retry.');
    } else {
    const accepted = wished || await rapierConfirm({title: 'Download PDF import?',
      message: '• ' + (plugin.downloadBytes / 1e6).toFixed(1) + ' MB PDF reader, once.\n• Works offline.\n• Your file stays here.',
      confirmLabel: 'Download'});
    if (!accepted) return false;
    _rapierImportProgress(run, 'Downloading PDF reader');
    await plugin.install({signal: run.controller.signal, onProgress: fraction => _rapierImportProgress(run, 'Downloading PDF reader', fraction)});
    }
  }
  if (run.controller.signal.aborted) throw new DOMException('Import canceled', 'AbortError');
  await plugin.ensureLoaded();
  _rapierPdfSettingsRefresh();
  return true;
}

async function _rapierInstallPdfImportPlugin() {
  if (typeof _rapierDocumentImport === 'undefined' && typeof RapierParts !== 'undefined' && RapierParts.has('convert')) await RapierParts.need('convert');
  if (_rapierDocumentImport.active) { showToast('Already importing.', 'info'); return false; }
  const run = {controller: new AbortController(), banner: null};
  _rapierDocumentImport.active = run;
  try {
    if (await _rapierEnsurePdfImportPlugin(run, true)) showToast(globalThis.RapierPdfPlugin.state().persistent
      ? 'PDF import installed' : 'PDF import ready until you close Rapier.', 'success');
  } catch (error) {
    if (error.name !== 'AbortError') showToast('Couldn’t install PDF import.', 'error', null, error);
  } finally {
    run.controller.abort(); run.banner?.end();
    if (_rapierDocumentImport.active === run) _rapierDocumentImport.active = null;
    _rapierPdfSettingsRefresh();
  }
}
