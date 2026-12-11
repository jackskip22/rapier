function _rapierOpenInfoSheet(kind) {
  if (kind === 'notes' && !_rapierNotesPart && _rapierPartAvailable('notes')) {
    void _rapierPartReady('notes').then(ready => { if (ready) _rapierOpenInfoSheet(kind); });
    return;
  }
  const content = {
    share: ['share',
      'SHARE DOCUMENT — Sends this document through your device’s share.',
      'COPY DOCUMENT — Copies it as it reads, with its headings, lists, links and tables.'],
    export: ['export',
      'Each export writes a new file. Save keeps your document’s own file.',
      'WORD, PDF, TEXT, MARKDOWN — For other apps, printing and plain text.',
      'HTML PAGE — Printable, and editable in Rapier. AUTHORS shares who wrote what, with their names. HISTORY shares every version, including deleted text. Both start off each time. IMAGE COMPATIBILITY MODE: pictures any browser can show. Much larger files.',
      'PUBLISHING HTML — Website content, without Rapier’s styling.',
      'PORTABLE EDITOR — Rapier with your document inside, in one file. Opens in any browser offline.',
      'QUOTE CARD — Turns selected text into a picture.',
      'COPY MARKDOWN — Original text and document details. PANDOC AND QUARTO adjusts it for these tools.',
      'COPY PLAIN TEXT — Just the words.',
      'YOUR AGENT — Hands the document to your AI assistant.'],
    code: ['code',
      'STANDARD / ACCENT — Usual or accent colors.',
      'CHECKERBOARD — Shades alternate lines. DIM / 100% changes shading.',
      'AUTO NUMBERS — All in code files; current in prose. Choose none, current or all.',
      'WRAPPING — Fits long lines onscreen.',
      'TRUNCATE / RESIZE — Cuts or shrinks long line numbers.',
      'Your file stays unchanged.'],
    pro: window.RapierPlatform?.environment?.id === 'web' ? ['pro',
      'Website: one lifetime purchase of ' + globalThis.RapierProducts.WEB_PRO_PRICE + '. No subscription.',
      'Pro includes: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'RESTORE PURCHASE — Your email and the receipt number from your receipt, or your license key.']
    : window.RapierPlatform?.environment?.id === 'windows' ? ['pro',
      'Windows: one lifetime Microsoft Store purchase; no subscription.',
      'Pro includes: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'RESTORE PURCHASE — Use the Microsoft account you bought with.'] : ['pro',
      'Android: one lifetime Google Play purchase; no subscription.',
      'Pro includes: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'HOME-SCREEN WIDGET — Touch and hold your home screen, tap Widgets, then Rapier.',
      'APP ICON COLOR — Settings, under Pro.',
      'RESTORE PURCHASE — Use the Google Play account you bought with.'],
    will: ['will', _RAPIER_WILL_INFO.lead,
      ..._RAPIER_WILL_INFO.laws.map(entry => _rapierProtectionWord(entry.law) + ' — ' + entry.line)],
    layout: ['layout',
      'PLAIN — Pictures sit upright on separate lines.',
      'DOCX — Word\'s page and type. Page breaks are estimates.',
      'In Word, tight wrap becomes square and interactive parts become still pictures.',
      'Your saved sizes, positions and rotations stay unchanged.'],
    /* RAPIER_NOTES_BEGIN */
    'notes-sort': ['sort by',
      'CUSTOM — Drag cards into order.',
      'CREATED / MODIFIED — Newest first.'],
    'notes-layout': ['layout',
      'HALF — Two cards per row.',
      'FULL — One wider card.'],
    'notes-sections': ['sections',
      'NEW — Add a section.',
      'SECTIONS — Reorder, rename or delete your sections.',
      'Deleted sections’ notes move to Other.',
      'Pinned stays first.'],
    'sync': ['sync', ...(globalThis.RapierPlatform?.environment.android ? [
      'RAPIER SYNC (COMING SOON) — A separate app that will connect your storage. Rapier itself never goes online.',
      'CLOUDFLARE, GOOGLE DRIVE, ONEDRIVE, DROPBOX, S3, WEBDAV — Chosen there.',
      'Until then, use BACKUP to keep copies.',
      'Your notes are plain Markdown files there. Anyone with access to that folder can read them.'] : [
      'CLOUDFLARE — An R2 bucket of your own, free. Recommended.',
      'GOOGLE DRIVE, ONEDRIVE, DROPBOX — For files you already keep there.',
      'S3, WEBDAV — With a storage key, under other sync options.',
      'Your notes are plain Markdown files there. Anyone with access to that folder can read them.'])],
    'notes-folder': ['folder',
      'Notes are Markdown files.',
      'IMPORT — Add notes or restore backups.',
      'BACKUP — Keep every part elsewhere.',
      'TIDY HISTORY — Permanently removes older versions; keeps your notes.'],
    notes: ['notes',
      ...(globalThis.RapierPlatform?.environment.android ? ['LOCK-SCREEN NOTES — Add Rapier to a lock screen shortcut in your phone\'s lock screen settings. Tapping it there starts a new note without unlocking; your other notes stay locked. If your phone has a default notes app setting, choose Rapier there too.'] : []),
      'SKILLS — Shows instruction notes, hidden by default. Connected agents can read notes.',
      'SYNC — Keeps your notes as Markdown files in your own storage.',
      (() => {
        const S = _rapierNotesPart?.syncSession, platform = globalThis.RapierPlatform?.environment.id;
        const where = {url: location.href, native: ['android', 'windows'].includes(platform), framed: window.top !== window};
        if (where.native) return platform === 'android' ? 'Rapier Sync for Android is coming soon; use BACKUP for now.' : 'Open rapier.website to sync.';
        if (!S) return 'Sync could not load. Reopen Rapier.';
        if (S.syncAvailability(where).ready) return 'Cloudflare sign-in: Settings.';
        return S.r2KeyAvailability(where).ready ? 'Cloudflare sign-in: coming soon. Advanced setup accepts storage keys.'
          : 'Open rapier.website to sync.';
      })(),
      'Cloudflare access covers your account’s storage.',
      'BACKUP — Keep every part elsewhere.',
      _rapierNotesPart?.storageSentence() ?? 'Storage is unconfirmed. Keep a backup elsewhere.'],
    /* RAPIER_NOTES_END */
  }[kind];
  if (!content) return;
  const list = _rapierInfoSheetShow(content[0], content.slice(1));
  if (kind === 'notes') {
    list.lastElementChild.id = 'notes-storage-note';
    void _rapierNotesPart?.storageAnswer(false);
  }
}
