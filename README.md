# Rapier - Markdown Editor & Art

Rapier is a minimalistic writing app designed to be fast and beautiful on any device, but the Android app provides the best experience. It also has a Draw mode with an SVG editor, freehand brushes, watercolors and typographic art. Supports Mermaid diagrams and flowcharts.

Everything is plain Markdown. Pictures, drawings and paintings are embedded inside the file. Documents in Rapier are single files you can open in other Markdown apps or any browser, now or in 20 years.

- **Write** Markdown, plain text and code, with tables, checklists, footnotes, LaTeX, Mermaid diagrams, comments,
  compare and read aloud. Switch to the Markdown source without losing your place.
- **Add pictures** that are saved inside the file as JPEG XL by [rapier-jxl 9.1](https://github.com/jackskip22/rapier-jxl),
  Rapier's own encoder, so files stay small and pictures stay sharp.
- **Draw** with a finger or a stylus. Boxes and arrows stay tidy, and drawings are SVGs you can edit later.
- **Paint** with watercolors that flow, mix and dry, or with oil, pencil and MyPaint brushes.
- **Keep notes** as cards with colors, pins, checklists, reminders and voice recordings. Rapier documents show in Notes
  as document cards. Import from Google Keep, Apple Notes, Evernote, Notion, Obsidian and Joplin.
- **Sync** notes, documents and settings as plain files you own. Sign in with Apple, Microsoft or Cloudflare (coming
  soon) for free storage in your own account, or use GitHub, any folder, WebDAV or S3-compatible storage.
- **Open and export** Word and PDF, and export an HTML page that opens offline in any browser.

## Get Rapier

- **Android:** [Google Play](https://play.google.com/store/apps/details?id=app.rapier&referrer=utm_source%3Drapier-readme). Under 5 MB, no internet permission,
  no tracking, no ads.
- **Windows:** [Microsoft Store](https://apps.microsoft.com/detail/9NMW4RS5L2PL).
- **VS Code:** [Marketplace](https://marketplace.visualstudio.com/items?itemName=rapier.rapier).
- **Web:** [rapier.website](https://rapier.website). Add it to your home screen and it works offline.
- **One HTML file:** [rapier.html](https://github.com/jackskip22/rapier/raw/main/rapier.html) is the whole editor, and
  [rapier-reader.html](https://github.com/jackskip22/rapier/raw/main/rapier-reader.html) just reads. Open either in a browser.
- **Linux (beta, x86_64):** [rapier-linux](https://github.com/jackskip22/rapier/raw/main/rapier-linux) (version 1.3.16). Run
  `chmod +x rapier-linux && ./rapier-linux --install` once. [Requirements](src/linux/README.md).

## More free apps

- **Watercolor:** [in your browser](https://rapier.website/watercolor), [for Windows](https://apps.microsoft.com/detail/9P0C7CK0G1CM)
  or for iPhone and iPad (coming soon). Real watercolor with simulated fluid and spectral color mixing.
- **JPEG XL Converter:** [for Windows](https://apps.microsoft.com/detail/9N1WNXSD3Z1H), [for Obsidian](https://obsidian.md/plugins?id=jpeg-xl), [for VS Code](https://marketplace.visualstudio.com/items?itemName=rapier.jxl) and at [rapier.website/jxl](https://rapier.website/jxl).
- **Video Shrinker:** [for Android](https://play.google.com/store/apps/details?id=app.videoshrinker), [for Windows](https://apps.microsoft.com/detail/9MZ2ZJMNSP93), [for Obsidian](https://obsidian.md/plugins?id=video-shrinker) and at [shrinker.video](https://shrinker.video).
  Shrink videos on your own device into AV1, H.265 and VP9.
- **Opus Converter:** [for Android](https://play.google.com/store/apps/details?id=app.opusconverter) and [for Windows](https://apps.microsoft.com/detail/9N5JWRJKDSCQ). Convert audio and video to small Opus files or Opus to MP3 on your own device.

## With AI agents

Claude, ChatGPT and any MCP client can work in a document with you. Connect to `https://mcp.rapier.website/door/mcp` and say
"open Rapier". You watch every change and can undo any of it. In ChatGPT, open the Rapier app.

```sh
claude plugin marketplace add jackskip22/rapier-plugins && claude plugin install rapier@rapier
npx rapier-html notes.md                          # the editor and the document in one offline HTML file
npx rapier-html revised.md --compare original.md  # an edit beside its original
```

- [rapier-embed](https://www.npmjs.com/package/rapier-embed) puts the editor in your own app.
- [rapier-markdown-kit](https://www.npmjs.com/package/rapier-markdown-kit) reads, writes and renders Rapier Markdown
  without the editor.
- [rapier-server](server/) hosts the connection yourself, from a folder or an S3-compatible bucket.

More in the [agent guide](docs/agents.md), [llms.txt](site/llms.txt), [AGENT-TOOLS.json](site/AGENT-TOOLS.json) and the
[skills](plugin/skills/).

## In your own app

```js
import {Rapier} from 'rapier-embed';
const editor = Rapier.mount(document.querySelector('#editor'), {
  sessionId, documentId,
  load: {content, filename: 'notes.md', revision},
  save: ({requestId, content, baseRevision}) => store.writeOnce({documentId, requestId, content, baseRevision}),
});
```

Your app keeps the document and its storage. `save` returns `{revision}` once it is stored, or throws
`Rapier.conflict(currentRevision)`. `build: 'reader'` mounts the reader. See the [embed skill](plugin/skills/embed-rapier/SKILL.md)
and the [embed contract](docs/embed-contract.md).

## Markdown

Rapier writes CommonMark that other Markdown apps read, with pictures inside the file:
[the standard](docs/markdown-standard.md), [how other apps show it](docs/markdown-profile.md),
[adopting it](docs/standard-adoption.md) and [examples](examples/).

## Build

- `(cd src && node tools/build.mjs)` builds `rapier.html` from `src/` ([build.json](docs/build.json)).
- `(cd src && RAPIER_PROFILE=reader node tools/build.mjs)` builds the reader.
- `npx wrangler deploy` serves it with the included configuration.

## License

AGPL-3.0-only with the [stated terms](LICENSE). The reusable modules are [MIT](docs/LICENSE-MIT). A commercial license is
available ([`LICENSING.md`](docs/LICENSING.md)). Contributions are welcome: see [`CONTRIBUTING.md`](.github/CONTRIBUTING.md) and [`SECURITY.md`](.github/SECURITY.md).

Feedback: https://rapier.website/feedback

Related: [rapier-jxl](https://github.com/jackskip22/rapier-jxl) and [will](https://github.com/jackskip22/will).
