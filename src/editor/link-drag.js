// SPDX-License-Identifier: AGPL-3.0-only
window.addEventListener('mousedown', event => {
	const link = event.target?.closest?.('a[href]'), selection = window.getSelection();
	if (!link || event.button || event.detail > 1 || event.shiftKey || !_editorHostEl()?.contains(link) || link.querySelector('img') ||
		!selection || !selection.isCollapsed && selection.containsNode(link, true)) return;
	const {clientX: x, clientY: y} = event, href = link.getAttribute('href'), drag = link.getAttribute('draggable');
	const whole = link.closest('.block-edit') && link.closest('[contenteditable="false"]');
	const relink = () => { if (!link.hasAttribute('href')) link.setAttribute('href', href); };
	const slipped = to => Math.hypot(to.clientX - x, to.clientY - y) <= 5;
	const take = to => {
		if (!to.buttons) return release(to);
		const at = whole && !slipped(to) && _rapierCaretRangeFromPoint(to.clientX, to.clientY);
		if (!at || !whole.isConnected) return;
		const base = document.createRange(), back = at.comparePoint(whole, 0) > 0;
		base.selectNode(whole);
		base.collapse(!back);
		if (selection.anchorNode !== base.startContainer || selection.anchorOffset !== base.startOffset)
			selection.setBaseAndExtent(base.startContainer, base.startOffset, at.startContainer, at.startOffset);
	};
	const release = up => {
		window.removeEventListener('mouseup', release, true);
		relink();
		if (drag === null) link.removeAttribute('draggable'); else link.setAttribute('draggable', drag);
		window.removeEventListener('mousemove', take, true);
		const seat = whole ? [...whole.parentNode?.childNodes || []].indexOf(whole) : -1;
		if (seat >= 0 && !slipped(up) && whole.contains(selection.focusNode)) selection.setBaseAndExtent(whole.parentNode, seat, whole.parentNode, seat + 1);
		if (!whole && slipped(up) && !selection.isCollapsed) selection.collapseToStart();
	};
	link.draggable = false;
	if (!whole) { link.removeAttribute('href'); setTimeout(relink); }
	window.addEventListener('mousemove', take, true);
	window.addEventListener('mouseup', release, true);
}, true);
window.addEventListener('mouseup', () => {
	const selection = window.getSelection(), end = _nodeAsElement(selection?.focusNode)?.closest('.block-edit .footnote-ref');
	if (!end || selection.isCollapsed || end.contains(selection.anchorNode)) return;
	const side = document.createRange();
	side.selectNode(end);
	side.collapse(side.comparePoint(selection.anchorNode, selection.anchorOffset) < 0);
	selection.setBaseAndExtent(selection.anchorNode, selection.anchorOffset, side.startContainer, side.startOffset);
});
