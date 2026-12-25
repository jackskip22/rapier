# Rapier Markdown profile

[The standard](markdown-standard.md) builds on CommonMark with inline HTML typography, optional comments and ordinary references. This profile lists each syntax and its actual fallback. Readers choose which HTML, styles, extensions and resources they support. Markdown syntax alone does not guarantee identical output.

Rapier parses and renders every syntax below. Exact round-trip means an unrelated edit leaves it exactly as written.

**Status** is one of five kinds:

- **authored convention**: a convention this project specifies and writes.
- **established extension**: another Markdown app or dialect's own syntax, adopted as-is.
- **reappropriated extension**: an established syntax Rapier reads and writes with a meaning of its own.
- **read syntax**: read for compatibility and preserved. Rapier never introduces it.
- **export-only rewrite**: generated only into copied text, on request. The file is untouched.

| Syntax | Status | Authored via | Exact round-trip | Save emits | Degrades to |
| --- | --- | --- | --- | --- | --- |
| Task lists `- [ ]`/`- [x]` | established extension (GFM) | Checklist command, tap to toggle | yes | yes | literal `[ ]`/`[x]` text |
| Pipe tables | established extension (GFM) | Insert Table, cell editing | yes | yes | pipes/dashes as plain text |
| Strikethrough `~~x~~`, `~x~` | established extension (GFM: a matching pair of one or two tildes) | Toolbar S (writes `~~`) | yes | yes | literal tildes |
| Extended autolinks: `https://…`, `www.…`, email, `mailto:` and `xmpp:` | established extension (GFM). Bare domains and FTP are also read | Typed address | yes | verbatim | plain text in core CommonMark |
| Opening `---` front matter | established extension (Pandoc/Quarto and note formats) | Document settings and note metadata | yes | verbatim | thematic breaks and ordinary Markdown in a reader without front matter |
| Underline `<u>x</u>` | CommonMark inline HTML | Toolbar U | yes | yes | underlined text in readers that show HTML. Plain words where HTML is stripped |
| Underline `++x++` | read syntax (markdown-it-ins) | never authored. Imported notes keep it | yes | verbatim | literal `++` in GitHub, Obsidian, VS Code and Pandoc |
| Footnotes `[^1]` | established extension (PHP Markdown Extra) | Insert Footnote | yes | yes | literal `[^1]`, list as plain text |
| Highlight `==x==` | established extension (Obsidian, Bear, Typora, iA Writer, Pandoc `+mark`) | Highlight picker, default | yes, exactly | yes | literal `==` |
| Colored highlight `<mark style="background-color:#35c57a">x</mark>` | CommonMark inline HTML. The picker's five colors (green `#35c57a`, red `#f05a62`, blue `#4f91f7`, yellow `#e6b91e`, purple `#9b6dea`) read as theme-aware swatches | Highlight picker (5 colors) | yes | yes | a colored highlight in readers that show HTML styles. A plain highlight where styles are stripped |
| Bear's colored highlight `==🟢x==` | read syntax (Bear) | never authored. Imported notes keep it | yes | verbatim | literal `==` and the circle emoji (Obsidian and Pandoc `+mark` show a highlight with the emoji) |
| Superscript `^x^` | read syntax (MultiMarkdown/Pandoc) | never authored | yes | verbatim | literal `^` around text |
| Raw `<sup>x</sup>` and `<sub>x</sub>` | established HTML | Superscript/Subscript commands. Ctrl/Cmd + period/comma | yes | ordinary HTML tags | raised/lowered text in readers that allow these HTML tags |
| Bear underline `~x~` | read syntax (Bear). GFM reads `~x~` as strikethrough | never authored | yes. Bytes kept, never rewritten | verbatim | Bear shows underline. Rapier and GitHub show strikethrough |
| Emoji `:smile:` | established extension (GitHub/Slack) | Typed shortcode | yes (kept as a source token) | yes | literal `:smile:` |
| Abbreviations `*[HTML]: …` | established extension (PHP Markdown Extra) | Typed definition line | yes | yes | plain paragraph, no hover title |
| Definition lists | established extension (PHP Markdown Extra/MultiMarkdown) | Typed `Term` / `: definition` | yes | yes | `: …` reads as an ordinary paragraph |
| Math `$…$`, `$$…$$` | established extension (Pandoc/MultiMarkdown) | Typed delimiters | yes (source token) | yes | literal `$…$` |
| Callouts `> [!NOTE]` | established extension (GitHub Alerts/Obsidian) | Insert ▸ Note/Tip/Important/Warning/Caution | yes | yes | ordinary blockquote, `[!TYPE]` visible on its first line |
| Inline typography `<span style="font-size:13.5pt;color:#175dc4;font-family:serif">…</span>` | ordinary HTML/CSS with a narrow authored profile (`spec/md-marks.mjs`) | Fonts sheet's Selected text / Document scopes and precise size control. Text-color picker | yes. Original units and wrappers survive unrelated edits | new edits use the canonical span | underlying words, emphasis, links and heading levels with HTML enabled. GitHub strips styles. HTML-disabled readers may show tags |
| Page break `<!--md-break:v1 page-->` | authored convention (`spec/md-marks.mjs`) | Insert ▸ Line ▸ Page break | yes | yes | invisible comment, two ordinary paragraphs |
| Table captions `Table: …` | established convention (Pandoc's caption line) | Typed as an ordinary paragraph after a table | yes, bytes never change | yes, unchanged | plain paragraph under the table |
| Will markers `<!-- will/1 … -->` | authored convention ([Will/1](will.md)) | Will menu | yes, exactly, enforced | yes | invisible comments. Governed content reads as ordinary text |
| Layout comments `<!--md-layout:v1 …-->` | authored convention ([layout grammar](markdown-standard.md)) | Drag/resize/align, image tools | yes. Insignificant zeros normalized only on an intentional edit | yes | invisible comment. Natural flow and alignment |
| Obsidian width `![alt\|320](…)` | read syntax (Obsidian) | never introduced. A resize updates the pipe number in place | yes. A resize changes only the number | verbatim, with the number Rapier last set | Obsidian keeps showing its own width. Rapier reads an unescaped final `\|N` with N from 10 to 9999, drops it from the shown description, and shows the picture N px wide within 32 to 2400 px. A layout `width` wins. |
| Images as reference definitions with data URLs | CommonMark | Insert picture, paste, Draw | yes | yes | a CommonMark reader that allows `data:` picture sources shows the picture (GitHub's renderer drops them). JPEG XL needs a reader that decodes it |
| Pandoc/Quarto export forms | export-only rewrite | Copy sheet's "export for pandoc/quarto" toggle, off by default | n/a. The file is never touched | never, copy-only | not applicable. Pandoc and Quarto read their own forms natively |

Pandoc/Quarto export forms are explicit copied-source projections: Rapier does not read their attributes as typography.
Combined size/color/family becomes one bracketed span. Pandoc HTML retains those CSS attributes, while native DOCX
and ordinary LaTeX require an explicit target mapping. **Copy markdown without typography** removes recognized
wrappers while preserving Markdown semantics and literal examples. Neither choice changes the working document.

## What a document's own HTML may do

A document's raw HTML renders as HTML and presses nothing of Rapier's. The renderer admits complete tags through CommonMark's inline HTML grammar, removes editor-control attributes, then sanitizes the complete document without independently closing each raw fragment. An unrecognized or unfinished tag opener stays literal. This safety policy also applies inside raw HTML blocks: it prevents HTML error recovery from turning malformed source into editor controls. The parser still retains CommonMark's original raw-block tokens and the file keeps every byte. Three kinds of attributes are refused:

- any `data-*` attribute (Rapier's handlers read `data-action`, `data-plugin`, `data-notes-act` and `data-rapier-remote-allow` as their own controls).
- `for` on a label.
- Any `id` the shell's own markup owns.

GFM's [disallowed raw HTML rule](https://github.github.com/gfm/#disallowed-raw-html-extension-) escapes the opening angle bracket of `title`, `textarea`, `style`, `xmp`, `iframe`, `noembed`, `noframes`, `script` and `plaintext` tags, including closing tags, without changing their source. These tag spellings remain visible text and cannot absorb the rest of the document as raw text. Code examples remain code. Rapier uses CommonMark 0.31.2's HTML-comment grammar, which differs from the older grammar in GFM 0.29.

Rapier's own rendering keeps its `data-*` (a picture's layout, a page break, the remote-picture placeholder with its "Load all remote content" button), and a document's `<a id="anchor">` keeps its anchor. Forms, `<style>`, `<dialog>`, `<template>` and `<iframe>` never become active document elements (`RAPIER_SANITIZE_FORBID_TAGS`). Canonical typography and raw span styles admit only validated size, color and family. Expressions, URLs, unknown properties and authored data hooks grant no typography authority. Other raw-HTML styles keep their existing remote-content gate. A heading's own id yields to any id already in the page (`_rapierAssignHeadingSlugs`).

## What other renderers show (checked 13 September 2026)

Claims cite published statements or reproduced public reports. Re-check after relevant product changes.

| Product | Engine | `data:` picture (`![](data:image/png;base64,…)`) | JPEG XL picture |
| --- | --- | --- | --- |
| GitHub (README, issues, files) | its own HTML pipeline + Camo proxy | **Stripped.** The sanitizer allows `img src` only over http(s), rewrites every `src` through the Camo proxy and drops `data:` sources ([github/markup #270](https://github.com/github/markup/issues/270), [about anonymized URLs](https://docs.github.com/en/enterprise-cloud@latest/authentication/keeping-your-account-and-data-secure/about-anonymized-urls), [a public write-up of the failure](https://www.tutorialpedia.org/blog/insert-inline-images-in-readme-md/)). | Never shown as a `data:` picture. A `.jxl` file in the repository renders only if the reader's browser decodes it. |
| Obsidian | Electron (Chromium) | **Rendered.** Community plugins write `data:` pictures into notes because Obsidian renders them natively ([Image Inline](https://www.obsidianstats.com/plugins/image-inline), [obsidian-image-paste-base64](https://github.com/fheldtm/obsidian-image-paste-base64), [forum: converting base64 pictures back to files](https://forum.obsidian.md/t/does-anyone-know-how-to-convert-base64-encoded-images-in-markdown-files-to-local-images-files-in-vault/41434)). | **Decoded** once its Electron carries Chromium 155: Chrome 155 (October 2026) decodes JPEG XL by default with the Rust `jxl-rs` decoder, which Chrome 145 (February 2026) shipped behind a flag. Electron follows Chromium ([Phoronix, Chrome 145](https://www.phoronix.com/news/Chrome-145-Released), [Chrome 155](https://xenospectrum.com/en/chrome-155-jpeg-xl-rust/), [jpegxl.info](https://jpegxl.info/resources/software-support.html)). |
| Bear | WebKit | **Rendered.** Bear exports Markdown with base64 pictures and reopens them ([Bear community: base64 export newline bug, renders once fixed](https://community.bear.app/t/unexpected-newline-when-export-to-markdown-with-base64-encoding-image/18187), [Bear export FAQ](https://bear.app/faq/export-your-notes/)). | **Decoded** on iOS 17 / macOS Sonoma and later: WebKit decodes JPEG XL through the OS image framework since Safari 17 (September 2023), no animation, no progressive ([WebKit: Safari 17.0 features](https://webkit.org/blog/14445/webkit-features-in-safari-17-0/)). |
| Joplin | Electron (Chromium), markdown-it | **Rendered.** The renderer supports base64 inline pictures ([Joplin forum: import Markdown with inline images](https://discourse.joplinapp.org/t/import-markdown-with-inline-images/13568), [issue #3719](https://github.com/laurent22/joplin/issues/3719)). | Decoded with Chromium 155 (as Obsidian). |
| Typora | Electron (Chromium) | **Rendered.** Typora displays base64 pictures. It lacks a UI to create them ([typora-issues #1116](https://github.com/typora/typora-issues/issues/1116), [#6046](https://github.com/typora/typora-issues/issues/6046)). | Decoded with Chromium 155 (as Obsidian). |
| Logseq | Electron (Chromium) | Not stated in the public record. Logseq renders standard `![](…)` images and inline `<img>` HTML ([Logseq docs, Markdown](https://github.com/logseq/docs/blob/master/pages/Markdown.md)), and a Chromium renderer shows a `data:` `img` unless the app strips it. **Unverified.** | Decoded with Chromium 155 (as Obsidian). |
| iA Writer | WebKit preview | Not stated in the public record. The preview parses inline HTML ([Peer Reviewed: inline HTML in iA Writer](https://www.peerreviewed.io/blog/using-in-line-html-to-preview-images-in-ia-writer)). **Unverified.** | Decoded on Apple platforms (WebKit, as Bear). |
| Firefox (any web renderer in it) | Gecko | Rendered (a plain `img`). | **Decoded by default since Firefox 158** (October 2026), with the `jxl-rs` decoder ([Phoronix, Firefox 158](https://www.phoronix.com/news/Firefox-158-Released), [developer update, 3 September 2026](https://www.mail-archive.com/dev-platform@mozilla.org/msg01884.html), checked 16 October 2026). |

**Rapier acts as if JPEG XL is supported everywhere now.** There is no document-level "make every picture portable" command, only the per-picture format change. Every current browser engine decodes JPEG XL by default: Chrome 155 and Firefox 158 (October 2026), Safari since 17. GitHub reads URL pictures only.

## CommonMark oracle

The release run checks Rapier’s differences from CommonMark against this profile: small documents are parsed with Rapier (markdown-it, `applyMarkdownSpec` and math) and with vendored [micromark](https://github.com/micromark/micromark) 4.0.2 plus `micromark-extension-gfm` 3.0.0 (tables, task lists, strikethrough, autolink literals, footnotes, tagfilter), and compared by block fingerprint (normalized type and start line, not HTML). Every disagreement must be a profile row that is not core CommonMark. Blocks that overlap CommonMark must agree, and with GFM loaded the GFM rows (pipe tables, task lists, strikethrough, GitHub footnotes) agree. The remaining disagreements are Rapier's non-GFM extensions (definition lists). Rapier conventions that change block type (an ink opener against an HTML block, the page-break marker against `html_block`) are classified from the same table. micromark is a Node-only check tool, not bundled into `rapier.html`.

## DOCX export (`interchange/docx.mjs` `writeDocx`)

A JPEG XL picture arrives as the portable picture the export already made of it (PNG, or JPEG for an opaque photograph when smaller). A WebP picture is written as PNG. An SVG picture or drawing is written as an SVG picture (`asvg:svgBlip`) with a PNG preview, not EMF. Math is written as native Word equations (`m:oMath`), and Rapier re-import recovers the TeX. Export `.docx` uses `writeDocx` through `_rapierConvertPortableHtmlToDocx`. No plug-in.

Headings 1–6, bold, italic, underline, strikethrough, links, sized/colored/font-family runs, highlights, nested ordered and bullet lists, task lists (`[ ]`/`[x]` prefixes), tables with `Table:` captions, page breaks (`w:br w:type="page"`) and math TeX source round-trip through `writeDocx` and `readDocx`. Exceptions:

| Syntax | Status | Authored via | Exact round-trip | Save emits | Degrades to |
| --- | --- | --- | --- | --- | --- |
| Callouts `> [!NOTE]` … `[!INFO]` | established extension (GitHub Alerts/Obsidian) | Insert ▸ Note/Tip/Important/Warning/Caution | yes, kind and words | n/a, export | a one-cell Word table with a colored rule and the bold label. Re-import is the same callout |
| Definition lists `Term` / `: Definition` | established extension (PHP Markdown Extra) | typing | yes, one paragraph per definition | n/a, export | a term paragraph and indented definition paragraphs in the styles *Rapier Definition Term* and *Rapier Definition*. A definition of several paragraphs re-imports as one definition per paragraph, separated by a blank line |
| Disclosures `<details>` | HTML block | typing | yes | n/a, export | the summary as a bold paragraph and the body after it, always open, inside a bookmark range. Re-import is the `<details>` again |
| Nested quotes `> >` | CommonMark | typing | no, one level | n/a, export | every level is a Word *Quote* paragraph with the same rule. Re-import is one-level quotes, one per paragraph |
| Internal links `[text](#heading)` | CommonMark | Insert link | no, through DOCX | n/a, export | a Word bookmark link. Re-import is the link text, with the warning "Internal document links became plain text." |
| Drawings (SVG recipe) | CommonMark SVG image | Draw | no, through DOCX | n/a, export | SVG picture with a PNG preview (`DOCX_EXPORT.drawingCodec = svg`) |
| JPEG XL picture bytes | CommonMark data URL | Insert picture | no, codec bytes | n/a, export | PNG, or JPEG for an opaque photograph when smaller. Re-import re-encodes JPEG XL |
| Footnote labels `[^1]` | established extension (PHP Markdown Extra) | Insert Footnote | no, labels only | n/a, export | note text kept. Import assigns `docx-fn-N` labels |
| Image `wrap`/`x`/`y` | authored convention (`spec/md-layout.mjs`) | Drag/resize | yes, to the hundredth of the column | n/a, export | floating DrawingML (`wp:anchor`). Re-import reads `wrapSquare` (`wrapText="largest"` is `beside`, any other square is `box`), `wrapTight` and `wrapThrough` (`around`) and `wrapNone` (`behind` or `front`) back into `wrap`, `x` and `y`. Another anchor is a normal-flow picture, with the warning "Floating pictures became normal-flow images in source order." |
| `caps=small` | authored convention (`spec/md-layout.mjs`) | Typography | no | n/a, export | small-caps runs on the paragraph's opening line. Re-import drops `caps=small` |
| Abbreviations `*[HTML]:`, link and picture titles, `<small>` | established extension / CommonMark | typing | no | n/a, export | the words without the title or the smaller size |

Comments keep their ranges in Word: the export anchors each comment on the words the Word text kept, also when callouts,
definition lists, disclosures or diagrams change the text around them. Every link scheme the editor keeps (`http`,
`https`, `ftp`, `ftps`, `mailto`, `tel`, `callto`, `sms`, `xmpp`, `matrix`) survives Word in both directions.

Typography is native run data: size uses `w:sz` and `w:szCs`, color uses RGB, family uses the existing font table.
The nearest half-point is used, with positive ties rounded upward and results outside 1–3276 half-points refused.
A small heading keeps its heading style and outline level. The unchanged DOCX source carrier preserves the exact
original size/unit and all Markdown. Native import reports the represented size in `pt`. The styled print/PDF path
uses authored run sizes at the default reference unit, independent of the editor's viewing step. These mappings do
not promise identical glyphs or line breaks across browser and Word applications.

The `docx-corpus` retained row also covers non-breaking and narrow non-breaking spaces, interior
BOM characters and native tabs. Repeated header rows, horizontal and vertical spans, multiple
paragraphs and nested tables. Rich footnote blocks and their own image/link relationships. Simple
headed tables use GFM. Tables that need spans, multiple blocks or no header use ordinary HTML,
with inline embedded picture URLs. Temporary import source tokens are verified and removed before
that HTML is saved. All sixteen Word highlight names survive as the five existing highlight
conventions or ordinary `<mark style="background-color:…">` HTML. Theme run colors are resolved to
explicit RGB, including tint/shade luminance adjustments. Theme identity itself is not retained.

Word's current text is a defined projection: inserted and moved-to text is retained. Deleted and
moved-from text, change authors/dates and comments are not imported. The warnings disclose those
omissions. Body text and referenced footnotes are checked separately in XML order. The original Word file is retained
as an attachment on the Notes import path.

Outside this profile: Word's review and comment workflows, named styles, themes and font schemes, custom tab
stops, section and page geometry, and conditional table styling.
Markdown has no shared model for them. Tab characters survive without their stops. Footnote labels may change
while content and paragraph boundaries stay intact.

Picture bytes are checked exact through the importer's callback and the writer, and converted bytes are checked
to reach ordinary HTML tables. That check does not prove the browser's codec conversion, Word's rendering or a
phone's display. The JPEG XL conversion policy is the codec-byte exception above.

## PDF import (`interchange/pdf-reader.mjs` `readPdf`)

A Rapier PDF carries its exact source as an attachment, and import restores it exactly. A PDF without a readable
attachment (another app's PDF, or a Rapier PDF a viewer has since saved, which appends an incremental update) is read
from its text layer and page geometry. Will markers in that text come back as exact Will markers. A marker inside a
table or note, or in a page-image import, is reported as WILL LOST. A PDF signed in Rapier holds its signed boxes in
its properties (`RapierSignatures`), and each comes back signed where it stands (`interchange/pdf.mjs`), so an agent cannot change the
words. Where another program dropped them, the marks in the page or the keywords still make the document signed: the box
stands above the paper's own "Signed by" line with the outline of its ink, as the page draws it. Where the page has no
such outline, the box stands without ink and the signing page offers no signature there. A program that draws the pages anew leaves
neither, and a page-image import has the ink in the picture only. What the text layer does not carry is not
recovered: ordered-list numbers and task boxes (drawn by the page, not written as text), equations' `$` delimiters,
blockquotes and callouts (plain paragraphs), internal links, and comments (never written to the PDF). Pictures come
back from the page drawing. A page's blank background raster is skipped.
