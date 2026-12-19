// SPDX-License-Identifier: AGPL-3.0-only
export const reviewedControlRoutes = new Map();
const add = (surface, names, route, detail, status = 'route') => {
  for (const control of names.trim().split(/\s+/)) {
    const key = surface + '\0' + control;
    if (reviewedControlRoutes.has(key)) throw new Error('Duplicate control review: ' + key);
    reviewedControlRoutes.set(key, {route, detail, status});
  }
};
const acts = (surface, prefix, names, route, detail, status) => add(surface,
  names.trim().split(/\s+/).map(name => prefix + ':' + name).join(' '), route, detail, status);
const editor = (names, route, detail, status) => acts('editor', 'action', names, route, detail, status);
const notes = (names, route, detail, status) => acts('notes', 'notes-act', names, route, detail, status);
const draw = (names, route, detail, status) => acts('draw', 'draw-act', names, route, detail, status);
const fields = (surface, names, route, detail, status) => add(surface,
  names.trim().split(/\s+/).map(name => 'field:' + name).join(' '), route, detail, status);
const source = ['edit', 'revision, changes'];
const drawing = 'Read the complete drawing fence, then edit its recipe through the Draw owner; keep untouched shapes/material and the returned act. _agent-controls.mjs and _agent-draw-operations.mjs exercise the authored domains.';
const local = 'Local navigation, selection or draft control; the tools do not drive this UI state. See CONTROL-PROPOSAL.md P1.';
const noRoute = (surface, prefix, names, detail, status = 'proposal') => acts(surface, prefix, names, null, detail, status);

editor('pick-color pick-divider pick-highlight pick-style', source,
  'Edit exact Markdown marks, divider syntax or Will regions through the source owner. Will refusal still applies; opening a picker is not an agent operation.');
editor('command', source,
  'Authored formatting commands use exact source edits; navigation, focus and device commands remain P1/P2. This dispatch is mixed, not a blanket command-execution grant.', 'proposal');
editor('excerpt', ['export', 'to:clipboard, text'], 'Read the exact passage first, then copy that passage; clipboard requires the connected editor.');
editor('export-choice', ['export', 'format'], 'The existing export format enum supplies the file formats; inspect delivery and paired-editor requirements.');
editor('default-document-font', ['show', 'target:preferences, preference:defaultDocumentFont, value'], 'Use the existing preference owner and its accepted values.');
editor('ink-colour', ['show', 'target:preferences, preference:inkColour, value'], 'Set the existing ink color preference.');
editor('ink-width', ['show', 'target:preferences, preference:inkWidth, value'], 'Set the existing ink width preference.');
editor('ink-stylus', ['show', 'target:preferences, preference:inkStylus, value'], 'Set the existing stylus preference.');
editor('open-draw ink-draw', source, drawing + ' This creates or changes authored drawing content; it does not open an empty local canvas.');
editor('compare-history-file', ['show', 'target:comparison, name, text'], 'Read an available version or supplied file, then present its exact alternative source without committing it.');
editor('compare-history-restore', source, 'After reading a version and the current source, replace with that exact version as a new act; unavailable local-file history remains P2.');
editor('notes-plus', ['open', 'note, text, title'], 'Create note:"new" with supplied text/title in the connected Notes store.');
editor('notes-remind', ['edit', 'revision, note, fields.reminder'], 'Android app only: read the whole note, then set its supported complete reminder or null. Notification permission/delivery remains with the person.');
editor('switch', ['show', 'target:preferences, preference, value'], 'Only PREFERENCE_DEFINITIONS entries with agent !== false; excluded values remain person-only. No generic UI switch operation.', 'proposal');
editor('letters-install', ['show', 'target:plugin, name'], 'Use one of the ten existing letters plug-in names from EDITOR_PLUGINS.');
editor('redo', ['undo', 'act'], 'Undo the returned inverse act to redo agent work, preserving later work; arbitrary local history traversal is P3.', 'proposal');
editor('share-choice', ['export', 'to:file, format'], 'File choices use existing exports; return links use show target:return. OS sharing, quote cards and Send back transmission are P2/P7.', 'proposal');
noRoute('editor', 'action', 'toggle-pandoc-dialect', 'Export option is not in the frozen six-tool schema. P7: propose an explicit supported export option, retaining exact source.');
noRoute('editor', 'action', 'drawing-install gallery-install jxl-complete-install notes-part-install', 'Lazy parts load through their existing authored operations; no public tool installs these named parts. P4: do not pretend they are EDITOR_PLUGINS.');
noRoute('editor', 'action', 'notes-sync-apple notes-sync-microsoft notes-sync-other restore-open-file open-recent', 'Device/folder picker or provider configuration is outside current tools. P2; show target:file can ask for a document picker but cannot choose these resources.');
noRoute('editor', 'action', 'restore-continue restore-delta restore-dismiss restore-resume restore-take embed-close-anyway embed-failure-keep embed-failure-retry', 'Recovery/host-save decision belongs to its existing owner. P3; no agent replacement for confirming custody or discarding held work.');
noRoute('editor', 'action', 'embed-failure-copy', 'Recovery copy/export of held data has no named six-tool route. P3; ordinary export is not proof that the held version was copied.');
noRoute('editor', 'action', 'icon-colour', 'Device application icon customization is outside agent preferences. P2; document accent is a different control.');
noRoute('editor', 'action', `close-export close-share code-toggle command-palette commercial-close compare-next compare-prev
 docx-warning-cancel docx-warning-continue embed-close embed-failure-dismiss fold information ink-done ink-eraser ink-palette ink-pen ink-scroll
 letters-dismiss licenses licenses-close licenses-source math-dismiss mermaid-dismiss navigator-close navigator-expand navigator-fold
 notes-beside notes-kebab ocr-dismiss open-docs open-export-menu open-share-menu open-sign plugin-delete-keep privacy privacy-close pro-close pro-open
 replace-toggle settings settings-close starters toggle-recent toolbar-expand welcome`, local, 'person only');

fields('editor', 'data-cmd:color-picker data-cmd:highlight-picker data-cmd:hr-picker data-cmd:text-style id:color-picker-custom-input id:fmt-btn-color id:fmt-btn-divider id:fmt-btn-highlight id:fmt-btn-text-style id:font-picker-select id:frontmatter-open id:source-textarea', source,
  'Edit exact source marks, document font/front matter or text. Picker/panel visibility is local; custom fonts must already have portable data.');
fields('editor', 'data-break-act:delete data-image-act:delete data-image-act:edit data-image-act:element data-image-act:larger data-image-act:size data-image-act:smaller data-table-action:align data-table-align:cycle', source,
  'Edit the selected divider, image source/attributes or table alignment through the source owner, retaining unrelated image definitions and cells.');
fields('editor', 'data-image-act:draw', source, drawing);
fields('editor', 'data-image-act:view id:goto-line-input id:agent-row-jump id:scroll-fab', ['show', 'target:passage, text'],
  'Read the exact target, then request its presentation. Local scrolling controls and current viewport position are not writable.');
fields('editor', 'id:filename-ext-input id:filename-input', ['edit', 'revision, filename'], 'Rename through the existing filename admission; Notes filename changes remain subject to its owner.');
fields('editor', 'id:find-input id:navigator-outline-filter', ['read', 'query'], 'Literal document search; read as:outline supplies headings for a navigation request.');
fields('editor', 'id:replace-input', source, 'Read every intended match, then submit unique exact replacements with the observed revision.');
fields('editor', 'id:compare-file-input id:compare-history-input', ['show', 'target:comparison, name, text'], 'Present a supplied file/version as exact alternate source; local history/file selection itself remains P2/P3.', 'proposal');
fields('editor', 'id:file-input data-editor-file:go', ['show', 'target:file'], 'Ask the person to choose a device document. A host-supplied resource uses open {file}; the agent cannot choose a local path.');
fields('editor', 'data-ink-colour-input', ['show', 'target:preferences, preference:inkColour, value'], 'Existing ink preference.');
fields('editor', 'data-ink-width-input id:ink-width-input', ['show', 'target:preferences, preference:inkWidth, value'], 'Existing ink preference.');
fields('editor', 'id:agent-note-undo', ['undo', 'act'], 'Use the returned agent act or turn; this does not expose arbitrary human undo history.');
fields('editor', 'id:agent-note-go', ['show', 'target:passage, text'], 'Present an inspected passage; accepting the person’s invitation remains with the existing invitation owner.', 'proposal');
fields('editor', 'data-image-act:download data-image-act:save-element', null, 'P7: image/element file export is not a whole-document export format. Preserve native picture data; propose a scoped asset export.', 'proposal');
fields('editor', 'data-rapier-remote-allow id:agent-access-disconnect id:agent-access-share id:share-live-document', null, 'P5: a person controls remote resource consent, agent access and live sharing. No model authority to grant itself access.', 'person only');
fields('editor', `data-act:cancel data-act:clear data-act:ok data-act:remove data-break-act:close data-editor-file:close data-field
 data-icon-colour-close data-image-act:close data-info-close data-mark data-mark:anchor data-mark:coffee data-mark:compass data-mark:feather
 data-mark:moon data-mark:star data-mark:sun data-mark:zap data-secondary id:about-review id:about-review-code id:agent-note-open id:agent-note-paint
 id:agent-row-follow id:agent-row-note-input id:agent-row-send id:agent-row-who id:agent-self-name`, null,
  'P1/P5: local chooser/field hook or the person’s own agent identity, message and follow controls. Generic field hooks confer no operation.', 'person only');

acts('notes', 'action', 'notes-open', ['show', 'target:view, view:notes'], 'Present the connected Notes view.');
acts('notes', 'action', 'notes-plus', ['open', 'note, text, title'], 'Create note:"new" in the connected store.');
acts('notes', 'action', 'notes-pin', ['edit', 'revision, note, fields.pinned'], 'Read the whole note first; use the exact revision and pinned boolean.');
acts('notes', 'action', 'notes-sync', ['export', 'to:sync'], 'Sync the already configured Notes store; inspect its result.');
acts('notes', 'action', 'notes-remind', ['edit', 'revision, note, fields.reminder'], 'Android app only: read the whole note, then set its supported complete reminder or null. Notification permission/delivery remains with the person.');
noRoute('notes', 'action', 'notes-backup notes-import notes-import-pick notes-sync-apple notes-sync-microsoft notes-sync-other', 'P2/P3: folder backup, bulk import and provider selection are not document import/export or a configured sync.', 'proposal');
noRoute('notes', 'action', 'information notes-beside notes-import-close notes-kebab', local, 'person only');
notes('open open-document remind-open', ['open', 'note'], 'Read/search yields the exact note reference; open that note through its invitation/admission owner.');
notes('add', ['open', 'note, text, title'], 'Text/checklist/drawing note creation can use note:"new" and authored source. Camera and folders remain P2.', 'proposal');
notes('add-kind audio-row', ['show', 'target:record'], 'show {target:record} asks the person to record into the open note: they confirm, then use the recorder. Local pictures and files: show {target:attachment} asks them to choose files for the open note.');
notes('pin', ['edit', 'revision, note, fields.pinned'], 'Read first; set the exact boolean for each note.');
notes('archive', ['edit', 'revision, note, fields.archived, fields.trashed'], 'Match the dispatcher: toggle archive and clear trash; a per-note exact revision is required.');
notes('trash', ['edit', 'revision, note, fields.trashed'], 'Move the read note to trash; permanent deletion is not this operation.');
notes('restore bin-restore', ['edit', 'revision, note, fields.trashed'], 'Clear trashed on an authorized note reference after a current whole-note read. If that store does not disclose trash, do not guess references.', 'proposal');
notes('colour colour-pick', ['edit', 'revision, note, fields.colour'], 'Use the existing noteFields colour enum; the face itself remains local.');
notes('section-pick', ['edit', 'revision, note, fields.section'], 'Assign a note to a named existing section; creating/reordering the section registry is P6.');
notes('tag-add tag-remove tags-face', ['edit', 'revision, note, fields.tags'], 'Read the current tags and replace that note’s exact tag list; UI face visibility is local.');
notes('remind-face remind-custom remind-pick remind-set remind-repeat remind-snooze-interval remind-remove', ['edit', 'revision, note, fields.reminder'],
  'Android app only: read current reminder, then set its complete supported {at,repeat,every,unit,snoozeMinutes} or null. Notification delivery/permission remains P2.');
notes('remind-done remind-snooze', ['edit', 'revision, note, fields.reminder'],
  'Explicit schedules are writable in the Android app. Recurring Done/Snooze must use the reminder owner’s next-occurrence calculation; that semantic operation is not named by the public tool. P6.', 'proposal');
notes('find-note', ['read', 'note, query'], 'Read/search within the authorized note; search with search lists Notes.');
notes('search', ['read', 'search'], 'Search the connected Notes index with the same query owner.');
notes('history-face', ['read', 'note, versions'], 'Read the note’s available history; use read {note,version} to inspect a version.');
notes('history-put history-restore', ['edit', 'revision, note, changes'], 'Read the requested version and current note, then replace exact source as a new act; preserve history and metadata.');
notes('copy', ['open', 'note, text, title'], 'Read whole source and create note:"new"; copy supported fields explicitly. Original media and unsupported metadata are not implicitly cloned.', 'proposal');
notes('boxes uncheck-all delete-checked', ['edit', 'revision, note, changes'], 'Read exact checklist source, change checkbox marks or remove only the named checked items; retain other list content.');
notes('editor ask-back', ['show', 'target:view, view:formatted'], 'Request the formatted view of the current document; do not discard an unsaved invitation.');
notes('layout', ['show', 'target:preferences, preference:notesLayout, value'], 'Existing Notes layout preference.');
notes('sort', ['show', 'target:preferences, preference:notesSort, value'], 'Existing Notes sort preference; manual reordering is P6.');
notes('colour-mode', ['show', 'target:preferences, preference:notesColour, value'], 'Existing page/bar color preference.');
notes('sync', ['export', 'to:sync'], 'Sync the configured Notes connection.');
notes('share', ['export', 'to:file, format'], 'Open the note and export it through existing formats; OS share targets are P2.', 'proposal');
notes('undo', ['undo', 'act'], 'Undo a known agent act/turn. Local snackbar, import-batch and arbitrary human history identities are not interchangeable.', 'proposal');
noRoute('notes', 'notes-act', 'backup-export backup-export-android connections menu-original-folder menu-saved-files open-locked role sync-apple sync-microsoft sync-other', 'P2/P5: device media, backup, original folders, credentials, locked-store access or role choice requires its owner. No existing public route.');
noRoute('notes', 'notes-act', 'backup-discard backup-discard-unfinished bin-empty bin-forever delete-forever imports-undo-confirm imports-undo-review menu-history-tidy lock-confirm lock-note', 'P3/P5: destructive custody, bulk import undo, Tidy and lock decisions have no six-tool operation; retain explicit human authority.');
noRoute('notes', 'notes-act', 'home-pin section-add section-add-menu section-delete section-new section-rename section-reorder reorder-done skill skills', 'P6: section registry/order, pinned home and skill designation/preferences are outside the public noteFields and preference domains.');
noRoute('notes', 'notes-act', 'adds backup-cancel bin-close bin-open bin-pick close fab imports-open imports-undo-cancel jump jump-close menu menu-backup menu-import menu-imports popup-close section section-face select-clear settings-close sheet-actions', local, 'person only');

draw('bigger smaller turn flip distribute copy delete clear unlockAll showAll edit', source,
  drawing + ' Use resize/rotate/flip/distribute/duplicate/delete/unlockAll operations over explicit IDs. Bigger/smaller scale by 1.2 or its inverse; clear names all shapes and does not imply deleting held history.');
draw('angle len', source, drawing + ' These toggle measurement labels, not geometric angle or length.');
draw('border brush colour dash label property style text-align text-toggle text-valign text-wrap toggle-label-in width', source,
  drawing + ' Match selected-shape fields and their existing domains: label, brush, color/border, width/dash, label alignment/wrap/style and labelIn. Preserve geometry.');
draw('toggle-ink', source, drawing + ' Match both clean/unclean geometry and the default ink/brush swap; preserving just one is not equivalent.');
draw('canvasAdaptive canvasCrop canvasResize canvasSwap resizeDone resizePreset', source, drawing + ' Read and edit paper/frame/crop/canvas; removing frame requests adaptive size, crop:false keeps the full canvas on Done, swap changes paper black/white.');
draw('canvasBackground', source, drawing + ' Background recipe fields are covered at each admitted bound and preset by _agent-controls. Panel visibility is local.');
draw('copyMachine refractedLight liquidLight', source, drawing + ' Use the existing copier/refraction/liquid effect recipe and material owner; preserve source and native layers.');
draw('textAlign textFont textSize textSpacing textStyle', source, drawing + ' Edit the text shape’s label/style/font/size/leading/tracking fields; embedded font data stays portable.');
draw('letters-install', ['show', 'target:plugin, name'], 'One of the existing ten letters plug-in IDs; use read-back to verify readiness.');
noRoute('draw', 'draw-act', 'undo redo done close', 'P3: in-canvas Undo/Redo and save/close own a local uncommitted drawing session. Document undo reverses committed acts and is not an equivalent canvas operation.');
noRoute('draw', 'draw-act', 'font-upload fontUpload image paintUpload paintExport gallery', 'P2/P7: local file/brush/font/gallery picking or brush export has no direct tool. Existing portable recipe assets can be edited only when their bytes are already known.');
noRoute('draw', 'draw-act', 'dip dropper eraseEdge ink nib paintBrushes paintSet paintTools penMode smooth tool waterTools', 'P8: local stroke defaults, material/picker state and gesture modes. Existing authored paint/Water strokes carry only their documented fields; report unsupported defaults rather than invent fields.');
noRoute('draw', 'draw-act', 'timelapse', 'P7/P8: native timelapse/video and Water Pro features have no existing agent path.');
noRoute('draw', 'draw-act', 'canvas center kinds letters-dismiss options pane proportions repeat settingsCollapse skip snap toolMenu wandMove', local, 'person only');

fields('draw', `data-draw-bg-colour data-draw-bg-form data-draw-bg-glowmode data-draw-bg-kind data-draw-bg-pick data-draw-bg-preset
 data-draw-bg-remove-point data-draw-bg-shuffle data-draw-bg-style data-draw-bg-texture`, source,
  drawing + ' Background owner supplies kind-specific fields, stops, presets and seed. Use the complete normalized background; shuffle chooses a new seed.');
fields('draw', `data-draw-colour data-draw-colour-scope:border data-draw-colour-value data-draw-hex data-draw-property data-draw-property:textEffect
 data-draw-text-align data-draw-text-case data-draw-text-effect:garden data-draw-text-effect:pressed data-draw-text-figures data-draw-text-style
 data-text-align data-text-size id:rapier-draw-text-leading-input id:rapier-draw-text-size-input id:rapier-draw-text-tracking-input id:rapier-draw-text-words-input`, source,
  drawing + ' Selected-shape style/text fields only; consult the generated guide and owner domain. Button faces and local defaults are separate.');
fields('draw', 'data-draw-menu-act:property data-draw-menu-act:border data-draw-menu-act:colour', source,
  drawing + ' Edit the corresponding selected-shape property, border or color; does not open the local menu.');
fields('draw', 'data-draw-kind', source, drawing + ' Create the chosen admitted figure kind with explicit geometry and source identity.');
fields('draw', 'data-draw-clear', source, drawing + ' Clear the explicitly read shapes, keeping unrelated material and retained source definitions.');
fields('draw', 'data-draw-handle data-draw-value data-draw-menu-act', null, 'P1/P8: generic generated hook; geometry/property operations have routes, but this attribute alone does not identify a value domain. Review its generated payload.', 'proposal');
fields('draw', `data-draw-angle-mode:follow data-draw-angle-mode:held data-draw-angle-set data-draw-paint-brush data-draw-paint-head data-draw-paint-kind
 data-draw-paint-act:firmness data-draw-pen-mode data-paint-mix-use data-paint-mix:a data-paint-mix:amount data-paint-mix:b
 data-paint-sample id:rapier-draw-erase-edge-input id:rapier-draw-nib-input id:rapier-draw-smooth-input`, null,
  'P8: paint/pen setup is local state. Existing fenced strokes admit brush/color/size/points; extra stroke/material controls need an explicit reviewed operation.', 'proposal');
fields('draw', 'data-water-firmness data-water-mix data-water-pigment data-water-tip-input data-water-act:mix data-water-act:sample', source,
  'Write supported registry pigment, load, size and path/action values into rapier-water; retain ticks/pressure and native material. Pro pigments, papers and Trace remain unavailable. Local palette/mix UI itself is P8.', 'proposal');
fields('draw', 'data-draw-paint-act:export data-draw-paint-act:fit data-draw-paint-act:redip data-draw-paint-act:remove data-draw-paint-act:upload data-download', null,
  'P2/P7/P8: custom brush library/file and material setup operations are not document shape deletion or document export.', 'proposal');
fields('draw', `data-act:add data-act:exit data-draw-colour-copy data-draw-colour-scope data-draw-dropper:cancel data-draw-dropper:copy data-draw-dropper:done
 data-draw-replay:faster data-draw-replay:skip data-info data-pop-bottom data-text-cancel data-text-done data-water-act:find data-water-act:palettes`, null, local, 'person only');
fields('draw', 'data-water-', null,
  'Template prefix, not a complete control identifier. P8 records the generated Water control domain; the inventory must not treat this prefix as an operation.', 'person only');
editor('open-jxl', ['convert', 'files'], 'The image icon opens the converter for the person; an agent converts with convert, which needs no open page.');
editor('font-library', null, 'The person\'s font library (Pro): choosing fonts to keep on the device. Documents already name fonts through front matter (edit).', 'person only');
fields('editor', 'id:feedback-close id:feedback-message id:feedback-report-open id:feedback-submit', null, 'Feedback to Rapier is the person\'s own report; an agent does not send it.', 'person only');
fields('editor', 'id:navigator-reorder', source, 'Reorder headings by moving their sections in the source as one edit (the person drags them in the navigator).');
