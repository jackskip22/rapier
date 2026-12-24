// SPDX-License-Identifier: AGPL-3.0-only
function _openFieldDialog(opts) {
	var title = opts.title, fields = opts.fields, okLabel = opts.okLabel,
			onOk = opts.onOk, onCancel = opts.onCancel,
			secondaryActions = Array.isArray(opts.secondaryActions) ? opts.secondaryActions : [];
	document.getElementById('rapier-field-dialog')?.remove();
	const serial = ++_rapierDialogRuntime.serial;
	const titleId = 'rapier-field-dialog-title-' + serial;
	const overlay = document.createElement('dialog');
	overlay.id = 'rapier-field-dialog';
	overlay.className = 'link-dialog__overlay';
	overlay.setAttribute?.('role', 'dialog');
	overlay.setAttribute?.(title ? 'aria-labelledby' : 'aria-label', title ? titleId : (opts.ariaLabel || 'edit'));

	const fieldsHtml = fields.map(function (field, index) {
		const fieldId = 'rapier-field-dialog-' + serial + '-field-' + index;

        if (field.type === 'toggle') {
            return '<label class="link-dialog__toggle" for="' + fieldId + '">' +
                '<input id="' + fieldId + '" type="checkbox" role="switch" data-field="' + index + '"' +
                (field.description ? ' aria-describedby="' + fieldId + '-description"' : '') +
                (field.value ? ' checked' : '') + '><span>' + _escHtml(field.label) + '</span></label>' +
                (field.description ? '<p id="' + fieldId + '-description" class="link-dialog__description">' + _escHtml(field.description) + '</p>' : '');
        }
		if (field.type === 'choice') {
			return '<fieldset class="link-dialog__choices" data-field="' + index + '"><legend class="link-dialog__label">' + _escHtml(field.label) + '</legend>' +
				field.options.map(option => '<label class="link-dialog__choice"><input type="radio" name="' + fieldId + '" value="' + _escAttr(option.value) + '"' +
					(option.value === field.value ? ' checked' : '') + '><span>' + _escHtml(option.label) +
					'<small data-choice-detail>' + _escHtml(option.detail || '') + '</small></span></label>').join('') +
				(field.description ? '<p class="link-dialog__description">' + _escHtml(field.description) + '</p>' : '') + '</fieldset>';
		}
		if (field.type === 'range') {
			const min = Number(field.min ?? 1), max = Number(field.max ?? 5), step = Number(field.step ?? 1), val = Number(field.value ?? max);
			const frac = max > min ? (val - min) / (max - min) : 0;
			return '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + ' <output for="' + fieldId + '" data-field-word="' + index + '">' + _escHtml(String(val)) + '</output></label>' +
				'<span class="ink-seek" style="--seek-frac:' + frac + '"><span class="ink-seek__track" aria-hidden="true"></span>' +
				'<svg class="ink-seek__head" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle></svg>' +
				'<input id="' + fieldId + '" type="range" min="' + _escAttr(String(min)) + '" max="' + _escAttr(String(max)) + '" step="' + _escAttr(String(step)) + '" value="' + _escAttr(String(val)) + '" data-field="' + index + '" /></span>';
		}
		if (field.type === 'select') {
			const options = field.options.map(function (option) {
				return '<option value="' + _escAttr(option.value) + '"' + (option.value === field.value ? ' selected' : '') + '>' + _escHtml(option.label) + '</option>';
			}).join('');
			return '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' +
						 '<select id="' + fieldId + '" class="link-dialog__input" data-field="' + index + '">' + options + '</select>';
		}
		if (field.type === 'multiline') {
			return (field.label ? '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' : '') +
				'<textarea id="' + fieldId + '" class="link-dialog__input link-dialog__input--multiline" data-field="' + index + '" spellcheck="false" ' +
				(field.label ? '' : 'aria-label="' + _escAttr(opts.title || '') + '" ') +
				'autocapitalize="off" autocorrect="off" rows="8" placeholder="' + _escAttr(field.placeholder || '') + '">' + _escHtml(field.value || '') + '</textarea>';
		}
		return '<label class="link-dialog__label" for="' + fieldId + '">' + _escHtml(field.label) + '</label>' +
					 '<input id="' + fieldId + '" type="text" class="link-dialog__input" data-field="' + index + '" spellcheck="false" ' +
					 'autocapitalize="off" autocorrect="off" placeholder="' + _escAttr(field.placeholder || '') + '" value="' + _escAttr(field.value || '') + '" />';
	});
	const advancedId = 'rapier-field-dialog-advanced-' + serial;
	const advancedHtml = fieldsHtml.filter((_, index) => fields[index].advanced).join('');

	overlay.innerHTML =
		'<div class="link-dialog">' +
			(title ? '<div class="link-dialog__title" id="' + titleId + '">' + _escHtml(title) + '</div>' : '') +
			(opts.description ? '<p class="link-dialog__description">' + _escHtml(opts.description) + '</p>' : '') +
			fieldsHtml.filter((_, index) => !fields[index].advanced).join('') +
			(advancedHtml ? '<div class="settings-disclosure-shell"><button type="button" class="settings-disclosure-title link-dialog__advanced-toggle" aria-expanded="false" aria-controls="' + advancedId + '">' +
				'<span>Advanced</span><span class="settings-disclosure-title__glyph" aria-hidden="true"></span></button>' +
				'<div id="' + advancedId + '" class="settings-disclosure" data-open="false" aria-hidden="true" inert><div class="settings-disclosure__inner"><div class="link-dialog__advanced-content">' +
				advancedHtml + '</div></div></div></div>' : '') +
			'<p class="link-dialog__status" role="status" hidden></p>' +
			'<div class="link-dialog__actions">' +
				secondaryActions.map(function (action, index) {
					return '<button type="button" class="link-dialog__btn" data-secondary="' + index + '">' +
						_escHtml(action.label || 'choose') + '</button>';
				}).join('') +
				'<span class="link-dialog__spacer"></span>' +
				'<button type="button" class="link-dialog__btn" data-act="cancel">cancel</button>' +
				'<button type="button" class="link-dialog__btn link-dialog__btn--primary" data-act="ok">' + _escHtml(okLabel || 'ok') + '</button>' +
			'</div>' +
		'</div>';

	let preparation = null;
	const progress = _rapierProgressOver(overlay);
	const lifetime = new AbortController();
	const state = _rapierBeginEngineDialog(overlay, () => {
		progress.release();
		preparation?.abort();
		lifetime.abort();
		if (typeof onCancel === 'function') onCancel();
		opts.onEnd?.();
	});

	const openedAt = Date.now();
	const inputs = fields.map((_, index) => overlay.querySelector('[data-field="' + index + '"]'));
	for (const input of inputs) {
		if (input?.type === 'range') {
			input.addEventListener('input', () => {
				const min = Number(input.min || 0), max = Number(input.max || 100), frac = max > min ? (Number(input.value) - min) / (max - min) : 0;
				input.closest('.ink-seek')?.style.setProperty('--seek-frac', String(frac));
				const out = overlay.querySelector('[data-field-word="' + input.dataset.field + '"]');
				if (out) out.textContent = input.value;
			});
		}
	}
	const ok = overlay.querySelector('[data-act="ok"]');
	const status = overlay.querySelector('.link-dialog__status');
	const advanced = overlay.querySelector('.link-dialog__advanced-toggle');
	const controls = [...inputs, ok, ...overlay.querySelectorAll('[data-secondary],.link-dialog__advanced-toggle')];
	advanced?.addEventListener('click', () => {
		const body = document.getElementById(advancedId), open = advanced.getAttribute('aria-expanded') !== 'true';
		advanced.setAttribute('aria-expanded', String(open));
		body.dataset.open = String(open); body.inert = !open; body.setAttribute('aria-hidden', String(!open));
	});
	const setStatus = (message, error = false) => {
		status.textContent = message; status.hidden = !message;
		status.toggleAttribute('data-error', error);
	};
	requestAnimationFrame(function () {
		if (_rapierDialogRuntime.active !== state) return;
		if (opts.initialFocus === 'submit' && !matchMedia('(pointer: fine)').matches) ok.focus();
		else {
			const first = inputs[0]?.tagName === 'FIELDSET' ? inputs[0].querySelector(':checked') || inputs[0].querySelector('input') : inputs[0];
			(first || ok).focus();
			if (first && typeof first.select === 'function') first.select();
		}
	});

	function values() { return inputs.map(input => input.tagName === 'FIELDSET' ? input.querySelector(':checked')?.value ?? '' : input.type === 'checkbox' ? input.checked : input.value); }
	async function submit() {
		if (preparation) return;
		const submitted = values();
		if (!_rapierEngineDialogSubmitAdmission(state)) return;
		let prepared;
		if (typeof opts.prepare === 'function') {
			const returnTo = document.activeElement;
			let failed = false;
			const controller = new AbortController(); preparation = controller;
			controls.forEach(control => { control.disabled = true; });
			overlay.querySelector('[data-act="cancel"]').focus({preventScroll: true});
			(overlay.querySelector('[role="dialog"]') || overlay).setAttribute?.('aria-busy', 'true');
			setStatus('');
			const popup = progress.open({label: opts.progress || 'Working', after: 0});
			await _rapierProgressPainted(); await _rapierProgressPainted();
			try {
				prepared = await opts.prepare(submitted, {signal: controller.signal, progress: fraction => {
					if (_rapierDialogRuntime.active === state && !controller.signal.aborted) popup.set(fraction);
				}});
				if (controller.signal.aborted || _rapierDialogRuntime.active !== state) return;
			} catch (error) {
				if (!controller.signal.aborted && _rapierDialogRuntime.active === state) {
					failed = true;
					setStatus(String(error.message || error), true);
				}
				return;
			} finally {
				popup.end();
				preparation = null;
				controls.forEach(control => { control.disabled = false; });
				(overlay.querySelector('[role="dialog"]') || overlay).removeAttribute?.('aria-busy');
				if (failed) (overlay.contains(returnTo) ? returnTo : ok).focus({preventScroll: true});
			}
			if (!_rapierEngineDialogSubmitAdmission(state)) return;
		}
		if (!state.close(opts.restoreFocus !== false)) return;
		progress.release();
		lifetime.abort();
		if (typeof onOk === 'function') {
			try { await onOk(submitted, prepared); }
			catch (error) { showToast('That didn’t work. Try again.', 'error', null, error); }
		}
		opts.onEnd?.();
	}
	overlay.addEventListener('keydown', function (event) {
		if (event.isComposing || event.keyCode === 229) return;
		if (event.key === 'Enter' && event.target.tagName === 'TEXTAREA' && !(event.ctrlKey || event.metaKey)) return;
		if (event.key === 'Enter' && !['SELECT', 'BUTTON'].includes(event.target.tagName) && !['checkbox', 'radio'].includes(event.target.type)) { event.preventDefault(); submit(); }
	});
	overlay.addEventListener('click', function (event) {
		if (event.target === overlay) { if (Date.now() - openedAt < 350) return; state.cancel(true); return; }
		const secondary = event.target.closest?.('[data-secondary]');
		if (secondary) {
			if (preparation) return;
			const index = Number(secondary.dataset.secondary);
			const action = secondaryActions[index];
			const submitted = values();
			if (!action || !_rapierEngineDialogSubmitAdmission(state) || !state.close(true)) return;
			progress.release();
			lifetime.abort();
			if (typeof action.onSelect === 'function') action.onSelect(submitted);
			return;
		}
		const act = event.target.closest?.('[data-act]')?.dataset.act;
		if (act === 'ok') submit();
		else if (act) state.cancel(true);
	});
	return {overlay, inputs, advanced, signal: lifetime.signal, progress: options => progress.open(options)};
}
