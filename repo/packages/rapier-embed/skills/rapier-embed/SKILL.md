---
name: rapier-embed
description: Embed the Rapier Markdown editor or read-only reader in any web app or HTML form with npx rapier-embed add. Saves to the host's own storage with revision checks, offline support and optional WebMCP agent tools. Node 22+.
---

# Embed Rapier

The npm package and command are `rapier-embed`. Mount the full Markdown editor or the lightweight read-only reader in an iframe while keeping documents, revisions and storage in your own app. The helper has no runtime dependencies and is MIT licensed. The framed editor and reader builds are AGPL-3.0-only with commercial and free verified non-profit or school licenses at <https://rapier.website/commercial>.

| Entry | Use |
| --- | --- |
| `Rapier.mount(el, options)` (`rapier-embed`) | Mount the full editor (`build: 'full'`, default) or read-only reader (`build: 'reader'`) in a container element or `<iframe>`. |
| `<rapier-editor>` + `defineRapierEditor()` (`rapier-embed`) | Form-associated custom element that submits exact Markdown (including pictures and line endings) as a `text/markdown` `File` in `multipart/form-data`. |
| `rapier-embed/contract` | Validate session `settings` (`normalizeSettings`, `snapshotSettings`), `LIMITS`, `FEATURES`, `ASSET_TYPES` and `pictureBase` without DOM mounting. |
| `rapier-embed/plugins.json` | Pinned SHA-384 manifest of optional math, diagram, PDF, Word, OCR and ornament plug-in files. |

```js
import {Rapier} from 'rapier-embed';

let revision = 1;
const editor = Rapier.mount(document.querySelector('#editor'), {
  load: {content: '# Notes\n', filename: 'notes.md', revision},
  async save({content, baseRevision}) {
    if (baseRevision !== revision) throw Rapier.conflict(revision);
    await myStore.put('notes.md', content);
    return {revision: ++revision};
  },
  theme: 'system',
});
await editor.ready;
// Call editor.disconnect() when unmounting the component or view.
```

Give the target container an explicit height (`height: 70vh` or `min-height: 28rem`). Omit `src` to frame the hosted build at `https://rapier.website/embed/rapier.html` (or `rapier-reader.html`), or self-host a downloaded copy on your own origin and pass `src: '/vendor/rapier/rapier.html'` with `plugins: '/vendor/rapier/plugins/'` for offline and strict-CSP operation.

For read-only rendering, pass `build: 'reader'` with `load` and optional `style: {css, fonts}`. The reader refuses `save`, `compare`, `onClose`, `agent`, `agentName` and `assets`. For an HTML form field, call `defineRapierEditor()` and wrap a fallback `<textarea name="body">` inside `<rapier-editor name="body"></rapier-editor>` on a `<form method="post" enctype="multipart/form-data">`.

## Mistakes

| Wrong | Right |
| --- | --- |
| Mounting into a `<div>` with no height | Set an explicit CSS height on the container (`min-height: 28rem` or `height: 70vh`) |
| Returning `{revision: baseRevision}` from `save` | Return a strictly advancing `{revision}` after durable write, or `throw Rapier.conflict(currentRevision)` |
| Calling `Rapier.mount` during SSR render | Mount inside a client hook (`useEffect`, `onMounted`, `onMount`) and call `editor.disconnect()` on cleanup |
| Framing on `file://` or plain LAN `http://` | Serve over `https://` or `http://localhost`, or pass a same-origin `blob:` copy as `src` |
| Passing a jsDelivr URL as `src` | Download the HTML file and serve it on your own origin (jsDelivr serves `text/plain` with `nosniff`), or omit `src` |
| Setting `plugins` on another origin than `src` | Serve `src` and `plugins` from the same origin, or pass `approvePlugins: true` without `plugins` |
| Calling `form.submit()` with `<rapier-editor>` | Call `form.requestSubmit()` so pending edits capture before validation and submission |

## CLI

```sh
npx rapier-embed add
npx rapier-embed add --json
npx rapier-embed remove --json
npx rapier-embed plugins public/vendor/rapier/plugins --build reader
npx rapier-embed plugins public/vendor/rapier/plugins --build full
```

`npx rapier-embed add` inspects the current folder (or `--path <dir>`), detects `next`, `astro`, `svelte`, `vue`, `react`, `npm` or plain `html` (or accepts an explicit target name or `agents`), installs `rapier-embed` (or copies the self-contained `rapier-embed.mjs` module for plain HTML), writes a ready-to-use component or module, and copies this skill to `.agents/skills/rapier-embed/SKILL.md`. `npx rapier-embed remove` removes unmodified generated files and preserves any file you edited. `plugins` fetches and SHA-384-verifies optional plug-in assets (`--check` verifies without fetching). With `--json`, `add` and `remove` emit one JSON record to stdout.

## Refusals

Every failure is an `Error` with `error.code`. Pre-flight and boot refusals on `editor.ready` include `host_scheme_unsupported`, `host_not_secure`, `host_cross_origin_isolated`, `host_sandboxed`, `offline`, `sandbox_token_missing`, `document_open_elsewhere`, `boot_failed`, `connect_timeout` and `load_timeout`. `editor.load()` can reject with `unsaved_changes`, `revision_stale`, `revision_conflict` or `invalid_base_url`. `editor.save()` can reject with `conflict`, `failed`, `document_too_large`, `save_payload_invalid`, `read_only` or `save_unavailable`. Invalid `mount` options throw a `TypeError` with `option_unknown`, `build_mismatch` or `settings_feature_unavailable`. CLI setup errors carry `EMBED_OPTIONS`, `EMBED_SETUP` or `EMBED_INSTALL` with `error.hint`.
