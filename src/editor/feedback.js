(() => {
function _rapierMountFeedbackOverlay() {
  if (document.getElementById('feedback-overlay') || typeof document.body?.append !== 'function') return;
  const holder = document.createElement('template');
  holder.innerHTML = '<dialog class="settings-overlay restore-modal-overlay" id="feedback-overlay" inert aria-hidden="true"\n     aria-labelledby="feedback-title">\n  <div class="settings-panel export-choice-panel feedback-panel">\n    <div class="settings-panel__body">\n      <div class="navigator-title-row">\n        <h2 id="feedback-title" class="settings-section__title">feedback</h2>\n        <button type="button" class="navigator-close" id="feedback-close" aria-label="close feedback">\n          <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>\n        </button>\n      </div>\n      <div class="feedback-kinds" role="radiogroup" aria-label="feedback type">\n        <label><input type="radio" name="feedback-kind" value="bug" checked><span>bug</span></label>\n        <label><input type="radio" name="feedback-kind" value="idea"><span>idea</span></label>\n        <label><input type="radio" name="feedback-kind" value="other"><span>other</span></label>\n      </div>\n      <label class="feedback-label" for="feedback-message">Report a bug or request a feature</label>\n      <textarea id="feedback-message" rows="5" maxlength="1600"></textarea>\n      <p class="feedback-help" id="feedback-explain">No account needed. Send opens your browser. Your report is recorded to help improve Rapier. Please avoid sensitive information.</p>\n      <p class="feedback-help" id="feedback-android-support" hidden>support: hello@rapier.website</p>\n      <p class="feedback-help" id="feedback-android-reinstall" hidden>If you have issues with the app, please try uninstalling and reinstalling the app. Export a backup of any locally saved notes first.</p>\n      <p class="feedback-help" id="feedback-status" role="status" aria-live="polite"></p>\n      <div class="settings-action-row">\n        <button type="button" class="settings-action-btn" id="feedback-submit" disabled>send</button>\n      </div>\n      <p class="feedback-help" id="feedback-note">All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: <a href="https://github.com/jackskip22" target="_blank" rel="noopener noreferrer">github.com/jackskip22</a></p>\n    </div>\n  </div>\n</dialog>';
  document.body.append(holder.content);
}
  _rapierMountFeedbackOverlay();
  const overlay = document.getElementById('feedback-overlay');
  const opener = document.getElementById('feedback-report-open');
  const close = document.getElementById('feedback-close');
  const message = document.getElementById('feedback-message');
  const submit = document.getElementById('feedback-submit');
  const explain = document.getElementById('feedback-explain');
  const status = document.getElementById('feedback-status');
  const limit = 3000;
  let revision = 0;
  let pending = null;
  if (!overlay || !opener || !message || !submit) return;
  if (!document.getElementById('feedback-note')) {
    const noteEl = document.createElement('p'), linkEl = document.createElement('a');
    noteEl.className = 'feedback-help'; noteEl.id = 'feedback-note';
    noteEl.textContent = "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: ";
    linkEl.href = "https://github.com/jackskip22"; linkEl.target = '_blank'; linkEl.rel = 'noopener noreferrer';
    linkEl.textContent = "github.com/jackskip22";
    noteEl.append(linkEl);
    (submit.closest('.settings-action-row') || submit).after(noteEl);
  }
  document.querySelector('#feedback-note a')?.addEventListener('click', event => {
    if (document.documentElement.dataset.rapierExternalLinks === '1') return;
    const hostOpen = globalThis.RapierPlatform?.host?.externalOpen;
    if (typeof hostOpen === 'function') { event.preventDefault(); hostOpen("https://github.com/jackskip22"); }
  });
  const site = location.origin === 'https://rapier.website' &&
    globalThis.RapierPlatform?.environment?.id === 'web';
  if (site) explain.textContent = 'No account needed. Your report is recorded to help improve Rapier. Please avoid sensitive information.';
  const kind = () => overlay.querySelector('input[name="feedback-kind"]:checked')?.value || 'bug';
  const bytes = new TextEncoder();
  const where = () => {
    if (site) return 'website';
    const env = globalThis.RapierPlatform?.environment;
    const id = typeof globalThis.__RAPIER_ANDROID_UPDATED === 'boolean' ? 'android' :
      env?.id && env.id !== 'unknown' && env.id !== 'native' ? env.id : env?.id === 'native' ? 'app' : 'browser';
    const app = id === 'browser' || id === 'web' ? '' : env?.app || globalThis.__RAPIER_NATIVE_APP || 'rapier';
    return [id, app].filter(Boolean).join('-').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 32) || 'browser';
  };
  const report = () => ({
    kind: kind(), message: message.value.trim(),
    version: document.querySelector('meta[name="rapier-version"]')?.content || '',
    source: where()
  });
  const valid = () => {
    const text = message.value.trim();
    return text.length > 0 && text.length <= 1600 && bytes.encode(text).length <= limit;
  };
  const update = () => {
    submit.disabled = !valid() || submit.dataset.sending === 'true';
    if (bytes.encode(message.value.trim()).length > limit)
      status.textContent = 'This report is too long. Please shorten it.';
  };
  function encode(payload) {
    const utf8 = bytes.encode(JSON.stringify(payload));
    if (utf8.length > 3800) throw new Error('The report exceeds the browser handoff limit.');
    let bin = '';
    for (const value of utf8) bin += String.fromCharCode(value);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  const openFeedback = () => {
    const android = where().startsWith('android-');
    for (const id of ['feedback-android-support', 'feedback-android-reinstall']) {
      const line = document.getElementById(id);
      if (line) line.hidden = !android;
    }
    status.dataset.error = '';
    status.textContent = '';
    closeDialog(typeof _rapierUi !== 'undefined' ? _rapierUi.refs?.settingsOverlay : document.getElementById('settings-overlay'));
    openDialog(overlay, {panel: '.settings-panel', onEscape: () => closeDialog(overlay)});
    update();
  };
  opener.addEventListener('click', openFeedback);
  globalThis._rapierFeedbackOpen = openFeedback;
  close.addEventListener('click', () => closeDialog(overlay));
  overlay.addEventListener('click', event => {
    if (event.target === overlay) closeDialog(overlay);
  });
  overlay.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      event.preventDefault();
      closeDialog(overlay);
    }
  });
  message.addEventListener('input', () => {
    revision++; pending = null;
    status.dataset.error = '';
    status.textContent = '';
    update();
  });
  overlay.querySelectorAll('input[name="feedback-kind"]').forEach(input =>
    input.addEventListener('change', () => {
      revision++; pending = null;
      status.dataset.error = '';
      status.textContent = '';
      update();
    }));
  submit.addEventListener('click', async () => {
    if (!valid() || submit.dataset.sending === 'true') return;
    const attempt = pending?.revision === revision ? pending :
      {revision, body: {...report(), id: crypto.randomUUID()}};
    pending = attempt;
    submit.dataset.sending = 'true'; update();
    status.dataset.error = '';
    try {
      if (site) {
        const response = await fetch('/api/feedback', {
          method: 'POST', mode: 'same-origin', credentials: 'omit',
          headers: {'content-type': 'application/json'},
          body: JSON.stringify(attempt.body)
        });
        if (!response.ok) throw new Error(response.status === 429 ?
          'Too many reports. Please try again later.' : 'Could not send feedback. Please try again.');
        const receipt = await response.json();
        if (receipt.received !== true || receipt.id !== attempt.body.id)
          throw new Error('Feedback was not confirmed. Please retry.');
        if (revision === attempt.revision) {
          message.value = ''; pending = null; revision++;
          status.textContent = 'Feedback received. Thank you.';
        } else {
          status.textContent = 'Earlier feedback received. Your new draft is unchanged.';
        }
        update();
      } else {
        const url = 'https://rapier.website/feedback#r=' + encode(attempt.body);
        const hostOpen = globalThis.RapierPlatform?.host?.externalOpen;
        let opened = false;
        if (typeof hostOpen === 'function') opened = await hostOpen(url) !== false;
        else {
          const tab = window.open(url, '_blank');
          if (tab) { try { tab.opener = null; } catch (_) {} }
          opened = !!tab;
        }
        if (!opened) throw new Error('Could not open your browser. Your report is still here.');
        if (revision === attempt.revision)
          status.textContent = 'Browser opened. It will confirm when your report is received.';
      }
    } catch (error) {
      if (revision === attempt.revision) {
        status.dataset.error = 'true';
        status.textContent = error?.message || 'Could not send feedback. Please try again.';
      }
    } finally {
      delete submit.dataset.sending;
      update();
    }
  });
  update();
})();
