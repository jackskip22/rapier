// SPDX-License-Identifier: AGPL-3.0-only
async function _rapierEnsurePdfImportPlugin(run) {
  const progress = (words, fraction) => { if (typeof _rapierImportProgress === 'function') _rapierImportProgress(run, words, fraction); };
  const plugin = globalThis.RapierPdfPlugin;
  if (!plugin) throw new Error('The PDF import plugin is unavailable.');
  if (!await plugin.checkInstalled()) {
    const wished = run.wished || typeof _rapierPersonal !== 'undefined' && _rapierPersonal?.pluginWished?.('pdf') === true;
    if (_rapierUiAndroid()) {
      const resources = globalThis.RapierPlatform?.resources;
      if (typeof resources?.ensure !== 'function') throw new Error('Google Play cannot bring the PDF reader on this device.');
      const sized = resources.installMessage?.('pdf', 'prompt') || "Google Play downloads Rapier's plug-ins pack once; they then all work offline.";
      if (!wished && !await rapierConfirm({title: 'Download PDF import?', message: sized + ' Your file stays here.', confirmLabel: 'Download'})) return false;
      progress('Downloading PDF reader');
      await resources.ensure('rapier-pdf');
      if (!await plugin.checkInstalled()) throw new Error('PDF reader incomplete. Tap Retry.');
    } else {
    const accepted = wished || await rapierConfirm({title: 'Download PDF import?',
      message: '• ' + (plugin.downloadBytes / 1e6).toFixed(1) + ' MB PDF reader, once.\n• Works offline.\n• Your file stays here.',
      confirmLabel: 'Download'});
    if (!accepted) return false;
    progress('Downloading PDF reader');
    await plugin.install({signal: run.controller.signal, onProgress: fraction => progress('Downloading PDF reader', fraction)});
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
    if (await _rapierEnsurePdfImportPlugin(run)) showToast(globalThis.RapierPdfPlugin.state().persistent
      ? 'PDF import installed' : 'PDF import ready until you close Rapier.', 'success');
  } catch (error) {
    if (error.name !== 'AbortError' && error?.code !== 'rapier_update_required') showToast('Couldn’t install PDF import.', 'error', null, error);
  } finally {
    run.controller.abort(); run.banner?.end();
    if (_rapierDocumentImport.active === run) _rapierDocumentImport.active = null;
    _rapierPdfSettingsRefresh();
  }
}
