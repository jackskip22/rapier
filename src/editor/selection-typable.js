// SPDX-License-Identifier: AGPL-3.0-only
function _rapierSelectionTypable(context) {
	if (_rapierSelectionActionable(context)) return true;
	const wrapper = context.wrappers[0], block = _rapierBoundBlock(wrapper);
	return !!block && wrapper.isConnected && wrapper.classList.contains('block-wrapper--interactive') &&
		!wrapper.querySelector('details') && !_blockUsesRawEditor(block.raw);
}
