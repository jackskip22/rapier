document.addEventListener('click', event => {
	if (_rapierSheetsPart) return;
	const control = event.target instanceof Element ? event.target.closest('[data-action="plugin-delete"]') : null;
	if (!control) return;
	const key = control.dataset.plugin;
	void _rapierPartReady('sheets').then(ready => { if (ready) _rapierSheetsPart.pluginDelete(key); });
});

function _rapierPluginRequired(provider) { return provider && provider.status !== 'ready' && provider.update && provider.update.required ? provider.update : null; }
function _rapierPluginRequiredWords(noun, update, plural = false) { return noun + (plural ? ' need' : ' needs') + ' an update to work with this Rapier \u00b7 ' + _rapierPluginSize(update.bytes); }
function _rapierPluginSize(bytes) {
	if (bytes >= 1e6) {
		const mb = (bytes / 1e6).toFixed(1);
		return mb + ' MB';
	}
	const kb = Math.round(bytes / 1e3);
	return Math.max(1, kb) + ' KB';
}
const RAPIER_PLUGIN_TOLD = 'rapier:plugin:told';
addEventListener('rapier:plugin-update', event => {
	const {key, noun, plural, version, bytes} = event.detail || {};
	if (!key || !noun) return;
	let told = {};
	try { told = JSON.parse(localStorage.getItem(RAPIER_PLUGIN_TOLD) || '{}') || {}; } catch (_) {}
	if (told[key] === version) return;
	told[key] = version;
	try { localStorage.setItem(RAPIER_PLUGIN_TOLD, JSON.stringify(told)); } catch (_) {}
	const name = String(noun).charAt(0).toUpperCase() + String(noun).slice(1);
	showToast(name + (plural ? ' have' : ' has') + ' an update \u00b7 ' + _rapierPluginSize(bytes), 'info');
});
