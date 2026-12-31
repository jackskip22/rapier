function _rapierOpenInfoSheet(kind) {
  const linux = globalThis.RapierPlatform?.environment.id === 'linux';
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
      'Website: the lifetime Pro purchase is ' + globalThis.RapierProducts.WEB_PRO_PRICE + ', paid once, and helps to support development of Rapier.',
      'It adds: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'RESTORE PURCHASE — Your email and the receipt number from your receipt, or your license key.']
    : window.RapierPlatform?.environment?.id === 'windows' ? ['pro',
      'Windows: the lifetime Pro purchase on rapier.website is paid once and helps to support development of the app.',
      'It adds: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'RESTORE PURCHASE — Request a second unlock code on rapier.website, or paste your code under I have a code.'] : ['pro',
      'Android: the lifetime Pro purchase on Google Play is paid once and helps to support development of the app.',
      'It adds: ' + _rapierProFeaturesHere().map(feature => feature.name).join(', ') + '.',
      'HOME-SCREEN WIDGET — Touch and hold your home screen, tap Widgets, then Rapier.',
      'APP ICON COLOR — Settings, under Pro.',
      'RESTORE PURCHASE — Use the Google Play account you bought with.'],
    layout: ['layout',
      'PLAIN — Pictures sit upright on separate lines.',
      'DOCX — Word\'s page and type. Page breaks are estimates.',
      'In Word, tight wrap becomes square and interactive parts become still pictures.',
      'Your saved sizes, positions and rotations stay unchanged.'],
    /* RAPIER_NOTES_BEGIN */
    'sync': ['sync', ...(globalThis.RapierPlatform?.environment.android ? [
      'RAPIER SYNC — Coming soon. Use BACKUP for now.'] : [
      ...(linux ? [] : ['APPLE — Your iCloud.']),
      'MICROSOFT — Your OneDrive.',
      'GITHUB — A repository you choose.',
      ...(linux ? [] : ['CLOUDFLARE — Your own Cloudflare account.']),
      'A FOLDER — A folder on this device.',
      'OTHER OPTIONS — WebDAV and S3.',
      'AGENT ACCESS — Lets your agent read and edit your notes.',
      'Syncs notes and settings in Rapier.'])],
    'notes-folder': ['folder',
      'Tidy history keeps only your latest version and permanently deletes anything older.'],
    /* RAPIER_NOTES_END */
  }[kind];
  if (!content) return;
  _rapierInfoSheetShow(content[0], content.slice(1));
}
