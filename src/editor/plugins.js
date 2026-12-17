document.addEventListener('click', event => {
	if (_rapierSheetsPart) return;
	const control = event.target instanceof Element ? event.target.closest('[data-action="plugin-delete"]') : null;
	if (!control) return;
	const key = control.dataset.plugin;
	void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.pluginDelete(key); });
});

function _rapierPluginSize(bytes) {
	if (bytes >= 1e6) {
		const mb = (bytes / 1e6).toFixed(1);
		return mb + ' MB';
	}
	const kb = Math.round(bytes / 1e3);
	return Math.max(1, kb) + ' KB';
}
