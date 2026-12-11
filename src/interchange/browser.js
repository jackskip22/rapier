function _rapierImportKind(name, mime = '') {
  mime = String(mime).toLowerCase().split(';')[0].trim();
  if (/\.ora$/i.test(String(name)) || mime === 'image/openraster') return 'ora';
  if (/\.do[ct]x$/i.test(String(name)) || mime === RAPIER_DOCX_MIME || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.template') return 'docx';
  if (/\.pdf$/i.test(String(name)) || mime === 'application/pdf') return 'pdf';
  if (/\.(textpack|zip)$/i.test(String(name)) || ['application/zip', 'application/x-zip-compressed'].includes(mime)) return 'textpack';
  return null;
}

function _rapierPdfSettingsRefresh() {
  const button = document.getElementById('pdf-plugin-action');
  const status = document.getElementById('pdf-plugin-installed');
  if (!button || !status) return;
  const state = globalThis.RapierPdfPlugin?.state();
  const update = state?.update;
  button.hidden = !!state?.installed && !update;
  button.disabled = !!state?.downloading;
  button.textContent = state?.downloading ? 'DOWNLOADING PDF IMPORT…' : update ? 'UPDATE PDF IMPORT \u00b7 ' + _rapierPluginSize(update.bytes) : 'INSTALL PDF IMPORT';
  status.hidden = !state?.installed || !!update;
  (status.querySelector('span') || status).textContent = state?.persistent ? 'PDF IMPORT INSTALLED' : 'PDF IMPORT READY THIS SESSION';
}

async function _rapierPdfPart(said = '') {
  if (globalThis.RapierPdfPlugin || typeof RapierParts === 'undefined' || !RapierParts.has('pdf')) return !!globalThis.RapierPdfPlugin;
  if (said && typeof _rapierPartReady === 'function') return !!await _rapierPartReady('pdf', said) && !!globalThis.RapierPdfPlugin;
  await RapierParts.need('pdf');
  return !!globalThis.RapierPdfPlugin;
}

async function _rapierPdfOpenInstall() {
  if (!await _rapierPdfPart('PDF import')) return false;
  return _rapierInstallPdfImportPlugin();
}

async function _rapierPdfStored() {
  const resources = globalThis.RapierPlatform?.resources;
  const status = typeof resources?.status === 'function' ? await resources.status('rapier-pdf').catch(() => null) : null;
  if (status?.status === 'ready') return true;
  if (typeof RapierBundleIO !== 'object') return false;
  return (await RapierBundleIO.store('pdfjs').keys().catch(() => [])).some(name => String(name).startsWith('pdfjs-'));
}

function _rapierPdfPartLoaded() {
  return Promise.resolve(globalThis.RapierPdfPlugin?.checkInstalled()).then(_rapierPdfSettingsRefresh);
}

if (typeof _rapierBootFactsPublished === 'object' && typeof _rapierBootFactsPublished?.then === 'function') {
  _rapierBootFactsPublished.then(() => _rapierPdfStored()).then(stored => {
    if (stored && !globalThis.RapierPdfPlugin && typeof RapierParts !== 'undefined' && RapierParts.has('pdf')) return RapierParts.need('pdf').then(_rapierPdfPartLoaded);
  }).catch(() => {});
}
if (typeof addEventListener === 'function') addEventListener('rapier:platform-resources', event => {
  if (globalThis.RapierPdfPlugin || typeof RapierParts === 'undefined' || !RapierParts.has('pdf')) return;
  const plugins = event?.detail?.plugins;
  if (!Array.isArray(plugins) || plugins.includes('pdf')) void RapierParts.need('pdf').then(_rapierPdfPartLoaded).catch(() => {});
});
