// SPDX-License-Identifier: AGPL-3.0-only
(function () {
  if (globalThis.RapierChanges && globalThis.RapierCommentsUI) return;

  let loading = null, timer = 0, heldPresence = null;

  const placeholderCommentsBtn = (() => {
    try {
      if (typeof document === 'undefined' || !document.createElement || document.getElementById?.('document-comments')) return null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = 'document-comments';
      btn.className = 'settings-action-btn';
      btn.textContent = 'Comments';
      btn.addEventListener('click', event => {
        void openComments(event).catch(() => {});
      });
      document.getElementById?.('navigator-actions')?.append(btn);
      return btn;
    } catch (_) {
      return null;
    }
  })();

  function isRealChanges() {
    return Boolean(globalThis.RapierChanges && globalThis.RapierChanges !== changesDoor);
  }

  function isRealComments() {
    return Boolean(globalThis.RapierCommentsUI && globalThis.RapierCommentsUI !== commentsDoor);
  }

  function otherHuman(actor) {
    if (actor?.kind !== 'human') return false;
    const live = typeof _rapierLive !== 'undefined' && Boolean(_rapierLive?.active?.());
    if (live) return actor.id !== _rapierLive.author?.()?.id;
    const myId = typeof _rapierLocalAuthor === 'function' ? _rapierLocalAuthor().id : 'local';
    return Boolean(typeof actor.id === 'string' && actor.id.startsWith('person:') && actor.id !== myId);
  }

  function needsReview() {
    try {
      if (typeof rapier === 'undefined' || !rapier.undo || !rapier.document) return false;
      const ledger = rapier.undo.ledger;
      if (Array.isArray(ledger) && ledger.some(record => {
        const actor = record?.transaction?.actor;
        return actor?.kind === 'agent' || otherHuman(actor);
      })) return true;
      if (rapier.document.source?.contains?.('<!-- rapier-word:v1\n') || rapier.document.source?.contains?.('md-comments:')) return true;
      if (rapier.review?.moved?.size > 0) return true;
      if (rapier.review?.seen && typeof _rapierReviewText === 'function' && typeof _rapierSourceText === 'function') {
        const localHumanOnly = !rapier.review.seen.restored && Array.isArray(ledger) && ledger.length > 0 &&
          (typeof _rapierHistoryIsComplete !== 'function' || _rapierHistoryIsComplete()) &&
          ledger.every(record => {
            const actor = record?.transaction?.actor;
            return actor?.kind === 'human' && !otherHuman(actor) && record?.transaction?.operation !== 'document.restore-change';
          });
        if (!localHumanOnly) {
          const before = _rapierReviewText(rapier.review.seen);
          if (before != null && before !== _rapierSourceText()) return true;
        }
      }
    } catch (_) {}
    return false;
  }

  function ensureLoaded(interactive = false, label = 'Change review') {
    if (isRealChanges()) return Promise.resolve(true);
    if (loading) return loading;
    if (typeof RapierParts === 'undefined' || !RapierParts.has('review')) return Promise.resolve(false);
    if (placeholderCommentsBtn?.isConnected) placeholderCommentsBtn.remove();
    const task = interactive && typeof _rapierPartReady === 'function'
      ? _rapierPartReady('review', label)
      : RapierParts.need('review').then(() => true);
    loading = task.then(ok => {
      loading = null;
      if (!ok || !isRealChanges()) {
        restorePlaceholderButton();
        return false;
      }
      if (heldPresence) globalThis.RapierChanges.presence(heldPresence);
      return true;
    }).catch(err => {
      loading = null;
      restorePlaceholderButton();
      if (!interactive) return false;
      throw err;
    });
    return loading;
  }

  function restorePlaceholderButton() {
    try {
      if (placeholderCommentsBtn && !document.getElementById('document-comments')) {
        document.getElementById('navigator-actions')?.append(placeholderCommentsBtn);
      }
    } catch (_) {}
  }

  function schedule() {
    if (isRealChanges()) { globalThis.RapierChanges.schedule(); return; }
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = 0;
      if (isRealChanges()) { globalThis.RapierChanges.schedule(); return; }
      if (typeof _rapierPendingSource === 'function') {
        const opening = _rapierPendingSource();
        if (opening && opening.store?.complete) {
          opening.store.complete.then(() => schedule(), () => {});
          return;
        }
      }
      if (needsReview()) void ensureLoaded(false);
    }, 180);
  }

  function reset() {
    if (isRealChanges()) { globalThis.RapierChanges.reset(); return; }
    heldPresence = null;
    if (timer) { clearTimeout(timer); timer = 0; }
    schedule();
  }

  function close() {
    if (isRealChanges()) globalThis.RapierChanges.close();
  }

  function locate() {
    if (isRealChanges()) globalThis.RapierChanges.locate();
  }

  function presence(value) {
    if (isRealChanges()) { globalThis.RapierChanges.presence(value); return; }
    heldPresence = value;
    if (value?.active) void ensureLoaded(false);
  }

  async function current() {
    const ok = await ensureLoaded(false);
    if (ok && isRealChanges()) return globalThis.RapierChanges.current();
    return {
      ok: true,
      documentId: typeof rapier !== 'undefined' ? String(rapier.identity?.authority || '') : '',
      revision: typeof rapier !== 'undefined' ? (rapier.revision?.settled ?? -1) : -1,
      places: [],
      activeKey: null,
    };
  }

  async function show(key, options) {
    const ok = await ensureLoaded(true, 'Change review');
    return ok && isRealChanges() ? globalThis.RapierChanges.show(key, options) : { ok: false, reason: 'part_unavailable' };
  }

  async function next(options) {
    const ok = await ensureLoaded(true, 'Change review');
    return ok && isRealChanges() ? globalThis.RapierChanges.next(options) : { ok: false, reason: 'part_unavailable' };
  }

  function done() {
    if (isRealChanges()) { globalThis.RapierChanges.done(); return; }
    void ensureLoaded(true, 'Change review').then(ok => {
      if (ok && isRealChanges()) globalThis.RapierChanges.done();
    });
  }

  async function undo(key) {
    const ok = await ensureLoaded(true, 'Change review');
    return ok && isRealChanges() ? globalThis.RapierChanges.undo(key) : { ok: false, reason: 'part_unavailable' };
  }

  function projectComments(rows) {
    if (isRealComments()) { globalThis.RapierCommentsUI.project(rows); return; }
    if (!Array.isArray(rows) || !rows.length) return;
    void ensureLoaded(false, 'Comments').then(ok => {
      if (ok && isRealComments()) globalThis.RapierCommentsUI.project(rows);
    });
  }

  async function openComments(event) {
    if (isRealComments()) return globalThis.RapierCommentsUI.open(event);
    const ok = await ensureLoaded(true, 'Comments');
    if (ok && isRealComments()) return globalThis.RapierCommentsUI.open(event);
    return false;
  }

  function keepDraft() {
    return isRealComments() ? globalThis.RapierCommentsUI.keepDraft() : true;
  }

  const changesDoor = Object.freeze({ current, show, next, done, undo, close, schedule, reset, presence, locate });
  const commentsDoor = Object.freeze({ project: projectComments, open: openComments, keepDraft, mountNavigator: restorePlaceholderButton });

  Object.defineProperty(globalThis, 'RapierChanges', {
    configurable: true,
    writable: true,
    value: changesDoor,
  });
  Object.defineProperty(globalThis, 'RapierCommentsUI', {
    configurable: true,
    writable: true,
    value: commentsDoor,
  });
  reset();
})();

var _rapierSeenPart = null;
function _rapierSeenRecord(text, name, meta = null) {
	if (text && typeof text === 'object' && typeof text.read === 'function') return Object.freeze({ ..._rapierReviewRoot(name, meta), view: text });
	return Object.freeze({ ..._rapierReviewRoot(name, meta), text: String(text == null ? '' : text) });
}
function _rapierReviewText(root) {
	if (!root) return null;
	if (typeof root.text === 'string') return root.text;
	if (root.view) return root.view.read();
	if (root.stateId && root.stateId === _rapierHistoryStateId()) return _rapierSourceText();
	const reconstructed = _rapierJournalTextAt(root.revision);
	if (reconstructed != null) return reconstructed;
	if (root.integrity) {
		const current = _rapierSourceText();
		const actual = _rapierTextIntegrity(current);
		if (actual.chars === root.integrity.chars && actual.fnv === root.integrity.fnv &&
				actual.adler === root.integrity.adler) return current;
	}
	return null;
}
const _RAPIER_SEEN_LOST_LINE = 'changes since your last look could not be recovered';
function _rapierSeenRestoreNotice(notice, outcome, deltaAvailable, tier) {
	let value = notice || null;
	if (tier === 3) return value;
	if (deltaAvailable) {
		if (!value) value = { tier: 2, title: 'recovered document', subtitle: '' };
		value.delta = { available: true };
	}
	if (outcome && outcome.lost && tier !== 3) {
		if (value) value.baselineLost = true;
		else value = { tier: 2, title: _RAPIER_SEEN_LOST_LINE, subtitle: '' };
	}
	return value;
}
const _RAPIER_SEEN_LEDGER_LIMIT = 4096;
const _RAPIER_SEEN_UNNAMED = '';
function _rapierSeenDigest(text) { return _rapierSpliceHash(String(text == null ? '' : text)); }
function _rapierSeenBound(ledger) {
	while (ledger.size > _RAPIER_SEEN_LEDGER_LIMIT) ledger.delete(ledger.keys().next().value);
}
function _rapierSeenSpend() {
	rapier.review.moved.clear();
	rapier.review.shown.clear();
	rapier.review.decided = null;
}
function _rapierSeenAwaiting() {
	if (!rapier.review.moved.size) return false;
	return typeof _rapierSeenPart !== 'undefined' && _rapierSeenPart ? _rapierSeenPart.awaiting() : true;
}
function _rapierSinceOpenClose() { _rapierSeenPart?.close(); }
function _rapierSinceOpenRefresh() {
	if (_rapierSeenPart) { _rapierSeenPart.refresh(); return; }
	if (rapier.review?.moved?.size > 0 && typeof RapierParts !== 'undefined' && RapierParts.has('review')) {
		void RapierParts.need('review').catch(() => {});
	}
}
function _rapierSeenSweep() { _rapierSeenPart?.sweep(); }
function _rapierSeenViewMovedByAgent() { _rapierSeenPart?.viewMovedByAgent(); }
function _rapierSeenUndelivered(scope = null) {
	if (_rapierSeenPart) return _rapierSeenPart.undelivered(scope);
	if (rapier.document.docKind !== 'markdown' || rapier.view.mode === 'source' || rapier.compare?.active || !rapier.review?.seen) return null;
	if (!scope || rapier.review.seen.restored) return null;
	for (const owner of rapier.review.moved.values()) {
		if (owner?.actor && scope.kind === owner.actor.kind && scope.id === owner.actor.id &&
				scope.transport === (owner.transport === 'webmcp' ? 'webmcp' : 'platform')) return null;
	}
	return 0;
}
function _rapierSeenRecordTransaction(transaction) {
	if (_rapierSeenPart) { _rapierSeenPart.recordTransaction(transaction); return; }
	globalThis.RapierChanges?.schedule();
	const ids = (transaction.affectedBlockIds || []).map(String);
	const decided = rapier.review.decided;
	rapier.review.decided = null;
	if (transaction.actor.kind === 'human') return;
	const admitted = decided ? ids.filter(id => decided.includes(id)) : [];
	if (admitted.length) {
		for (const id of admitted) {
			rapier.review.moved.delete(id);
			rapier.review.shown.delete(id);
			rapier.review.shown.set(id, { digest: null, at: Date.now() });
		}
		_rapierSeenBound(rapier.review.shown);
		globalThis.RapierAgentBrowser?.contextChanged('review');
	}
	const owner = Object.freeze({
		actor: transaction.actor,
		transport: transaction.transport === 'webmcp' ? 'webmcp' : 'platform',
	});
	if (ids.length) {
		for (const id of ids) {
			if (admitted.includes(id)) continue;
			rapier.review.shown.delete(id);
			rapier.review.moved.delete(id);
			rapier.review.moved.set(id, owner);
		}
		_rapierSeenBound(rapier.review.moved);
	} else {
		rapier.review.moved.set(_RAPIER_SEEN_UNNAMED, owner);
	}
	if (transaction.actor.kind === 'agent') srAnnounce('Agent changed the document.');
	if (typeof RapierParts !== 'undefined' && RapierParts.has('review')) {
		void RapierParts.need('review').catch(() => {});
	}
}
