// SPDX-License-Identifier: AGPL-3.0-only
const _rapierPressHeld = (() => {
	let down = false, lifted = 0;
	window.addEventListener('pointerdown', () => { down = true; }, {capture: true, passive: true});
	for (const type of ['pointerup', 'pointercancel']) window.addEventListener(type, () => { down = false; lifted = performance.now(); }, {capture: true, passive: true});
	const press = () => down || lifted && performance.now() - lifted < 100 || rapier.bindingTransition.busy || press.opening > 0;
	press.opening = 0;
	return press;
})();
function _rapierLetPressThrough(plugin) {
	const overlay = _rapierUi.refs[plugin.key + 'Overlay'];
	overlay._rapierOpenedAt = Date.now();
	if (overlay._rapierLetsThrough) return;
	overlay._rapierLetsThrough = true;
	let pressed = false;
	const behind = event => _rapierModalOwnsInput(overlay) && _rapierUiDialogIsOpen(overlay) && !(event.target !== overlay && overlay.contains(event.target));
	const land = event => {
		const answer = pressed && Date.now() - overlay._rapierOpenedAt >= 350;
		pressed = false;
		if (!behind(event)) return;
		event.stopImmediatePropagation();
		if (answer) plugin.dismiss(); else closeDialog(overlay);
		if (!_rapierCaretAtPoint(event.clientX, event.clientY) && !answer) plugin.request(true);
		else if (!answer) plugin.request();
	};
	window.addEventListener('pointerdown', event => { pressed = behind(event); }, true);
	window.addEventListener('pointerup', event => { if (!pressed) land(event); }, true);
	window.addEventListener('click', event => { if (pressed) land(event); }, true);
}
function _rapierCaretAtPoint(x, y) {
	const host = _editorHostEl();
	if (!host || rapier.access.readOnly || rapier.view.mode === 'source' || rapier.document.docKind !== 'markdown') return false;
	const under = document.elementFromPoint(x, y), wrapper = under && host.contains(under) ? under.closest('.block-wrapper') ||
		_rapierShownWrappers(host).filter(shown => shown.getBoundingClientRect().top <= y).at(-1) : null;
	const block = wrapper && _rapierBoundBlock(wrapper), readDiv = wrapper?.querySelector(':scope > .block-read');
	if (!block || !readDiv || _rapierLoneControlBlock(block) || _rapierWholeBlock(block) || _rapierIsRuleBlock(block)) return false;
	const rawEditor = _blockUsesRawEditor(block.raw), range = rawEditor ? null : _rapierCaretRangeFromPoint(x, y);
	return !!enterBlockEdit(block, wrapper, {
		liveRange: range && readDiv.contains(range.startContainer) ? range : null,
		tableCell: _rapierTableCellActivation(readDiv, under, x, y),
		charOffset: rawEditor ? _rapierRawOffsetFromRenderedPoint(readDiv, block.raw, x, y) : null,
		clientX: x, clientY: y, preserveScroll: true, scrollTop: host.scrollTop,
	});
}
