// SPDX-License-Identifier: AGPL-3.0-only
import {receiveFeedback} from './feedback-server.js';
import {serveJxlDocs} from './jxl-docs-server.js';
import {receivePro} from './pro-server.js';
import {receiveGitHubAuth} from './github-auth-server.mjs';
import {receiveCloudflareSetup} from './cloudflare-setup-server.mjs';
import {receiveSignatureLinks, pruneExpiredSignatureLinks} from './signature-links-server.mjs';
// Rapier's dedicated pages, answered with their own head, guide and negotiated Markdown.
//
// One HTML asset carries the application and its search guides. The build keeps the door guides in inert templates
// inside the body's search region. A door replaces the home guide with its own and names its own address in the head.
// The application bytes between and after those regions pass through unchanged; the page opens the view from the address.
//
// The build writes each finished door beside the canonical page (`door-notes.html` and the rest).
// `_redirects` serves each dedicated page straight from Static Assets at zero Worker request cost, while `wrangler.jsonc`
// routes only server-code paths through this worker first. If a door request reaches the worker directly, `Accept: text/markdown`
// negotiates clean Markdown with `Vary: Accept` and HTML serves the published door asset or streams a one-pass rewrite.
//
// Fail open: any doubt (the asset missing, encoded, without its markers or guide) serves the plain page. The worker never
// refuses a person and never stands between `/` and its page.
const ORIGIN = 'https://rapier.website';
const PAGE = '/index.html';
export function doorAssetPath(path) {
	return '/door-' + path.slice(1) + '.html';
}
// Rapier's content is open to search, to agents answering a person, and to training, as robots.txt allowed every crawler
// before this file wrote it. Not exported: a Worker's main module may
// export only handlers, functions and objects, and workerd refuses to start on a string export.
const CONTENT_SIGNALS = 'search=yes, ai-input=yes, ai-train=yes';
export const ROBOTS_POLICY = Object.freeze({
	contentSignals: CONTENT_SIGNALS,
	allow: Object.freeze(['OAI-SearchBot', 'ChatGPT-User', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'GPTBot', 'ClaudeBot', 'Google-Extended']),
	disallow: Object.freeze([]),
	privatePaths: Object.freeze(['/api/']),
	sitemap: ORIGIN + '/sitemap.xml',
});
const BEGIN = '<!-- RAPIER_SEO_BEGIN -->';
const END = '<!-- RAPIER_SEO_END -->';
const HEAD_WINDOW = 65536;
// Bound a malformed asset's buffered prefix; the rest of the application is streamed without decoding.
const WINDOW = 1024 * 1024;

// The words the engine shows while the sheet is open (`_rapierRenderDocumentHead` in editor/engine.js). The row
// runtime-pack-roundtrip reads the served head and the opened sheet's head and refuses a difference.
// A door that is a tool people search for (`h1`) says, in the words a crawler reads without running the page, what
// the searcher came to do: one heading, a short paragraph (`lead`), the steps (`howTo`), questions and answers (`faq`)
// and the pages next to it (`related`; `/` is the editor itself, the home page); `howTo` is one [heading, steps] or a list of them,
// and `features` the application's feature list, each shown in the guide. It is the free web application at its own address (WebApplication data).
// `view` names what the address opens (the engine, draw/door.js, notes/door.js).
const free = 'Yes. Free and open source. Works offline with no install. No account, no tracking, no ads.';
const offline = 'Yes, once the page has loaded. Add it to your home screen to open it like an app, or keep the whole editor as one HTML file.';
const local = 'No. Rapier works in your browser. Local editing uploads nothing.';
const saved = 'Yes. Press Done to download it as JPEG XL, PNG or layers (OpenRaster), or add it to your document';
export const DOORS = Object.freeze({
	'/privacy': Object.freeze({name: 'Privacy and terms', title: 'Rapier privacy and terms',
		description: 'Rapier privacy and terms: local editing, optional services, data storage and deletion.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo'}),
	'/commercial': Object.freeze({name: 'Commercial license', title: 'Rapier commercial license',
		description: 'Commercial licenses for embedding Rapier in proprietary products. The editor is free under AGPL-3.0-only.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo'}),
	// The editor views a search engine may show as sitelinks under the home result: each opens that view
	// (the engine reads the address), and each is a page of its own for a reader that runs nothing.
	// `image` is the card shown when the address is shared: a PNG at the site root, `imageSize` pixels wide and high.
	'/notes': Object.freeze({name: 'Notes', title: 'Private notes app, free and offline | Rapier Notes',
		description: 'Private Markdown notes with colors, pins, checklists, pictures, voice recordings and history. Import from Google Keep and 15+ apps. No account.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Private notes app', view: 'notes', related: ['/', '/draw'],
		lead: 'Rapier Notes keeps your notes on your device, as plain Markdown files shown as cards. Pin and color them, add checklists, pictures and voice notes, and go back to any earlier version. Import brings in Google Keep, Apple Notes, Evernote, Notion, Obsidian and more. There is no account. The Android app adds reminders and a home-screen widget.',
		faq: Object.freeze([
			Object.freeze(['Is it a Google Keep alternative?', 'Yes. Import your Google Keep notes from a Google Takeout export: text, checklists, pins and pictures become Markdown notes.']),
			Object.freeze(['Where are my notes kept?', 'On your device, in your browser or the Android app. Nothing is uploaded unless you turn on sync to storage you own.']),
			Object.freeze(['Is there an Android app?', 'Yes, Rapier on Google Play. It has no internet permission.']),
			Object.freeze(['Is it free?', free]),
		])}),
	'/draw': Object.freeze({name: 'Draw', title: 'Free drawing app online: draw on your phone | Rapier Draw',
		description: 'Draw freehand with a finger, mouse or pen, build diagrams with arrows that stay attached, and paint. Free in your browser, no download or account.',
		image: 'og-draw.png', imageSize: [1200, 630], imageAlt: 'Rapier Draw: draw and paint in Markdown',
		h1: 'Free drawing app online', view: 'draw', related: ['/paint', '/watercolor', '/gallery', '/diagrams'],
		lead: 'Rapier Draw opens a canvas in your browser. Draw with your finger on a phone, or with a mouse or a pen. Select a shape to move, resize, label or restyle it, or attach an arrow that moves with it. Drawings are SVG: sharp at any size and editable later.',
		faq: Object.freeze([
			Object.freeze(['Can I draw on my phone?', 'Yes. Rapier is made for phones first: draw with your finger, and pinch to zoom.']),
			Object.freeze(['Do I need to download anything?', 'No. Draw runs in your browser. There is also an Android app on Google Play.']),
			Object.freeze(['Where does my drawing go?', 'Press Done and it goes into your document as an editable SVG. Save the document as one Markdown file, pictures inside.']),
			Object.freeze(['Is it free?', free]),
		])}),
	// The Watercolor card is drawn from `picture` (tools/og-card.mjs). To show a new painting instead, save it as a PNG, change `image` and `imageSize`
	// here and allow the file in .assetsignore; tools/stage-site.mjs reads the image names here. A new file name makes social sites fetch the card again.
	'/watercolor': Object.freeze({name: 'Watercolor', title: 'Free realistic watercolor painting online | Rapier Watercolor',
		description: 'Paint real watercolor in your browser with simulated fluid and painting studio. Free, no account, no ads. Use real pigments and watercolor techniques with spectral color mixing. Choose your canvas texture and export paintings with transparent backgrounds in multiple formats.',
		image: 'og-watercolor.png', imageSize: [1200, 630], imageAlt: 'Blue, yellow and rose watercolor washes painted in Rapier',
		picture: 'watercolor-painting.png', pictureCaption: 'Overlapping watercolor washes painted in Rapier.',
		h1: 'Realistic watercolor painting online', view: 'watercolor', related: ['/paint', '/draw'],
		lead: 'This page opens a watercolor canvas. Wet color spreads across textured paper, pigments blend, and washes dry with darker edges. Paint with a finger, a mouse or a pen.',
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Does it work on a phone?', 'Yes. Paint with your finger or a stylus. Watercolor needs WebGPU. Without it, Rapier paints with Brushes.']),
			Object.freeze(['Can I save my painting?', saved + ' as an editable drawing.']),
		])}),
	// /paint answers "paint online" with Watercolor first: the page opens on Watercolor where the device runs it, on Brushes
	// where it cannot (draw/draw.js, Draw's door).
	'/signature': Object.freeze({name: 'Signature', title: 'Sign a PDF free online: private PDF and document signer | Rapier',
		description: 'Sign a PDF free online in your browser. Private, no account, nothing uploaded. Draw your signature with a finger, mouse or pen and save the PDF.',
		image: 'og-signature.png', imageSize: [1200, 630], imageAlt: 'Handwritten rapier on a signature line',
		h1: 'Sign a PDF free online', view: 'signature', related: ['/pdf-to-markdown', '/markdown-to-pdf', '/draw', '/agents'],
		lead: 'Open or drop a PDF or Markdown document, tap a signature box, and sign with your finger, mouse or pen. Private, free, and no account. Your file stays in your browser and nothing is uploaded.',
		howTo: Object.freeze(['How to sign a PDF free online', Object.freeze([
			'Open this page and choose or drop a PDF or Markdown file.',
			'Rapier highlights the signature boxes on the page. Tap a box and draw your signature.',
			'Press Done to save your signed PDF with your vector signature appended to the original file.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my PDF uploaded?', local]),
			Object.freeze(['Does the signed PDF keep my original file intact?', 'Yes. Rapier appends your vector signature as an incremental PDF update so the original bytes stay intact at the start of the file.']),
			Object.freeze(['Does it work on a phone?', 'Yes. Sign with your finger or a stylus on a phone, or a mouse or pen on a computer.']),
			Object.freeze(['Can an AI agent send a document link to sign?', 'Yes. An agent can add signature boxes through the Rapier Door, send you the link to sign, and read the signed revision back.']),
		])}),
	'/paint': Object.freeze({name: 'Paint', title: 'Paint online free: watercolor and brushes | Rapier Paint',
		description: 'Paint online with watercolor that flows: pigment spreads and dries on textured paper. Oil, pencil and pen too. Free on a phone or computer, no account.',
		image: 'og-paint.png', imageSize: [1200, 630], imageAlt: 'Rapier Paint: paint on your phone',
		h1: 'Paint online for free', view: 'paint', related: ['/watercolor', '/draw', '/jxl', '/notes'],
		lead: 'This page opens a watercolor canvas. Wet pigment flows across textured paper, blends and dries with darker edges. Paint with a finger on a phone, or a mouse or pen on a computer. Brushes adds oil, bristle, scumble, pencil and pen from MyPaint. Nothing to download or sign up for.',
		howTo: Object.freeze(['How to paint online with watercolor', Object.freeze([
			'Open this page. Watercolor is ready where your device has WebGPU. Without it, Brushes opens.',
			'Choose a pigment and a brush size, then paint. Add another color while the first is wet to blend them.',
			'For oil, pencil or pen, tap Watercolor at the top left, then Brushes.',
			'Press Done to download the painting or add it to your document.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Can I paint with watercolor online?', 'Yes. This page opens on Watercolor. It needs WebGPU. Without it, Rapier paints with Brushes.']),
			Object.freeze(['Does it work on a phone?', 'Yes. Paint with your finger or a stylus.']),
			Object.freeze(['Do I need to download an app?', 'No. It runs in your browser. On Android you can also install Rapier from Google Play.']),
			Object.freeze(['Can kids use it?', 'Yes. No account, no tracking, no ads.']),
			Object.freeze(['Can I save my painting?', saved + '.']),
		])}),
	// /jxl answers the JPEG XL searches: what goes in, what comes out, and the steps. Each claim is the
	// converter's (jxl/convert.mjs, jxl/frames.mjs, jxl/png.mjs); the sizes are its own results for the card's painting (og-card.mjs).
	'/jxl': Object.freeze({name: 'JPEG XL converter', title: 'Free JPEG XL Converter: PNG, JPG & Animated JXL | Rapier',
		description: 'Convert PNG, JPG, GIF and video to JPEG XL (JXL), make animated JXL, or open .jxl files as PNG and JPG. Free in your browser, offline, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Free JPEG XL converter', view: 'jxl', encoder: Object.freeze({name: 'rapier-jxl', repository: 'https://github.com/jackskip22/rapier-jxl', package: 'https://www.npmjs.com/package/jpegxl'}), related: ['/paint', '/draw', '/notes'],
		features: Object.freeze(['JPG, PNG, GIF, WebP, AVIF and APNG to JPEG XL', 'MP4, WebM and MOV to animated JPEG XL', 'Animated JPEG XL maker: GIFs, videos and pictures in one frame strip. Reorder, skip, copy, reverse, boomerang, delays and loops', 'High, Very high or Lossless quality', 'Exact JPEG recompression', 'Keeps transparency, 16-bit PNG, color profiles and HDR', 'Runs offline on your device', 'Many files at once, zip download']),
		lead: 'Convert PNG, JPG, GIF and video to JPEG XL (JXL), free. Files are made on your device, offline. Nothing is uploaded. Choose the quality: High, Very high or Lossless. Under Lossless a JPEG gets smaller and the original restores exactly.',
		howTo: Object.freeze([
			Object.freeze(['How to convert PNG or JPG to JPEG XL', Object.freeze(['Choose or drop pictures: JPG, PNG, WebP, AVIF or any picture your browser opens.', 'Choose the quality: High, Very high or Lossless. Effort keeps the picture: more effort makes a smaller file and takes longer. Under Lossless a JPEG converts exactly.', 'Download each .jxl file, or all of them as one zip.'])]),
			Object.freeze(['How to convert a video to animated JPEG XL', Object.freeze(['Choose or drop an MP4, WebM or MOV.', 'The first time, download JPEG XL complete: free, once, then offline.', 'Up to 30 frames a second, without sound. A long or large video is scaled down or cut, and its row says so.', 'Download the .jxl file.'])]),
			Object.freeze(['How to convert a GIF to animated JXL', Object.freeze(['Choose or drop an animated GIF, APNG or animated WebP.', 'The first time, download JPEG XL complete: free, once, then offline.', 'Choose the quality: High or Very high for a smaller file, or Lossless. Frame timing is kept.', 'Download the .jxl file.'])]),
			Object.freeze(['How to make an animated JPEG XL', Object.freeze(['Tap animated at the top.', 'Choose or drop a GIF, APNG, animated WebP, a video or several pictures (JPG, PNG, WebP, HEIC). For a video, set the start, the end, the frames a second and the size.', 'Drag frames to reorder them. Skip, copy or delete them. Set a delay for one, several or all, and the loops.', 'Tap Make JPEG XL, compare it with the original, then Download.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my picture uploaded?', 'No. Files are converted on your device.']),
			Object.freeze(['Does it work offline?', 'Yes. The encoder is inside Rapier. Videos and animations need JPEG XL complete, a one-time download. After that they convert offline too.']),
			Object.freeze(['Is JPEG XL lossless?', 'Lossless is. High and Very high are lossy and much smaller. A JPEG converted under Lossless restores exactly.']),
			Object.freeze(['How much smaller is JPEG XL?', 'An exact JPEG: usually 10 to 20% smaller. A 389 KB PNG painting: 185 KB lossless.']),
			Object.freeze(['What does it keep?', 'Transparency, 16-bit PNG (Lossless), color profiles such as Display P3 and Adobe RGB, and HDR PNGs (PQ or HLG). Video sound is dropped.']),
			Object.freeze(['How many pictures can I convert?', 'Any number. Rapier converts a few at a time. Cancel stops it. If the device runs out of memory, finished files are kept.']),
			Object.freeze(['Which browsers open JPEG XL?', 'Chrome 155, Firefox 158 and Safari 17 and later. Safari does not play animated JPEG XL. Any browser can make the files here.']),
			Object.freeze(['How do I make an animated JPEG XL?', 'Tap animated, then choose or drop a GIF, APNG, animated WebP, a video or several pictures. Order the frames, set their delays, then Make JPEG XL and download the .jxl file.']),
			Object.freeze(['Why does my viewer show a still picture?', 'Some viewers and image libraries decode only the first frame of a JPEG XL. Open the file in a browser that plays it, or in a viewer built on libjxl with animation turned on.']),
			Object.freeze(['Is animated JPEG XL smaller than a GIF?', 'Yes. Lossless keeps every frame of a GIF exactly and the file is smaller. High and Very high are smaller still.']),
		]),
		sections: Object.freeze([
			Object.freeze(['How it works', 'The JPEG XL encoder is part of Rapier, which is one offline HTML file. Your browser reads each picture, or plays each video frame by frame, and the encoder writes the JPEG XL file on your device. Nothing is uploaded. A JPEG is carried into JPEG XL without decoding it, then restored and checked against the original before you download.']),
			Object.freeze(['Why JPEG XL', 'In Lossless mode a JPEG converts to a smaller file and restores the exact original. Other pictures come out smaller at the same quality. JPEG XL also holds transparency, high dynamic range and animation.']),
			Object.freeze(['What is rapier-jxl?', 'This page turns your pictures, GIFs and videos into JPEG XL files that are smaller, and still look as good as a high-quality JPEG. It runs on your device. Nothing is uploaded. Lossless keeps every pixel. High and Very high make a smaller file, and Very high keeps fine detail when you zoom in. For a JPEG, Lossless can shrink the file and still restore the original exactly. Effort levels are tuned differently from other encoders. Higher efforts take longer and make much smaller files. Effort 10 makes smaller lossless photos than any other image format\'s top effort, about 15 times faster than libjxl\'s effort 11. The upload encoder is a little faster than libvips in the browser and uses less than half the memory for a 12-megapixel picture. Measured against wasm-vips 0.0.19.']),
			Object.freeze(['Save a 3D scene', 'A WebGL scene saved as JPEG XL while it keeps drawing, on this device: the view on screen or the whole world as a 4096 by 2048 panorama, exact, fast or smallest. Each file is opened again and compared with the scene. With a VR headset, the panorama surrounds you.']),
			Object.freeze(['Large pictures and panoramas', 'With the full encoder, firstRegion puts a chosen rectangle earlier in the file so it can appear sooner. Use it for the first view of a large picture or panorama. It does not track the viewer or stream separate tiles.']),
			Object.freeze(['Keep HDR image data', 'The full encoder accepts floating-point image data, keeping bright lighting values for later rendering instead of flattening them into an 8-bit screenshot. Describe the color space correctly. Showing HDR brightness still needs a compatible display and viewer.']),
			Object.freeze(['Save a GPU texture', 'Pass a supported WebGPU texture and its device to the full encoder. The texture needs COPY_SRC usage. This avoids an intermediate PNG or JPEG, not GPU readback. Keep the texture alive until encoding finishes. The upload module does not accept GPU textures.']),
			Object.freeze(['Use rapier-jxl in your site or app', 'rapier-jxl is the JPEG XL encoder inside Rapier: JavaScript and WebAssembly, WebGPU at high efforts, MIT licensed, no dependencies. It encodes lossless and lossy pictures and animations, carries a JPEG exactly, and keeps alpha and HDR. Its npm package is jpegxl. In Node it needs version 22.3 or later. Run npm install jpegxl, then import {encode} from jpegxl/upload. encode(file) returns a result, and result.bytes holds the JPEG XL file.', Object.freeze([Object.freeze(['rapier-jxl on GitHub', 'https://github.com/jackskip22/rapier-jxl']), Object.freeze(['jpegxl on npm', 'https://www.npmjs.com/package/jpegxl']), Object.freeze(['SnapDOM JPEG XL plugin', 'https://snapdom.dev/plugins/jxl/']), Object.freeze(['EmDash JPEG XL Image Optimizer plugin', 'https://plugins.emdashcms.com/plugins/@rapier.website/jxl'])])]),
		])}),
	// /diff answers the comparison searches (diff checker, compare text, compare two Word documents).
	// Its words say compare, never diff (many people do not know the word), but for the searched phrase "diff checker":
	// where Rapier wins first (nothing uploaded, Word and PDF read here, moves shown as moves), then the steps. Each claim is the page's
	// (editor/diff-view.js) and Compare's (agent/diff.mjs). /markdown-diff, the earlier Markdown-only page, answers with a 301 here (_redirects).
	'/diff': Object.freeze({name: 'Compare documents', title: 'Compare text, Word and PDF files online, free | Rapier',
		description: 'A free diff checker: compare two texts, Word documents or PDFs and see every change, word by word. Moved paragraphs show as moves. Nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Compare text and documents', view: 'diff', encoder: Object.freeze({name: 'rapier-diff', repository: 'https://github.com/jackskip22/rapier-diff', package: 'https://www.npmjs.com/package/rapier-diff'}), related: ['/word-to-markdown', '/pdf-to-markdown', '/'],
		features: Object.freeze(['Compare pasted text, Markdown, code, Word (.docx) and PDF', 'Word by word, not just line by line', 'A moved paragraph shows as a move', 'Word documents compared as formatted pages, pictures included', 'Documents side by side on a computer, one column on a phone', 'Runs offline on your device: nothing uploaded', 'Open either side in Rapier to edit it']),
		lead: 'Paste two texts, or choose two files, and see what changed, word by word. Word documents and PDFs are read on your device, not uploaded. A paragraph that moved shows as one move, with any words changed inside it, not as a deletion and an insertion. Free, with no account or limits.',
		howTo: Object.freeze([
			Object.freeze(['How to compare two texts', Object.freeze(['Paste the original text on the left, or the top on a phone.', 'Paste the changed text on the right.', 'Tap Compare. Step through the changes with the arrows at the top. Close the comparison to change either text.'])]),
			Object.freeze(['How to compare two Word documents', Object.freeze(['Choose or drop the original .docx on the first side.', 'Choose or drop the changed .docx on the second side.', 'Tap Compare. Each change shows on the page as the document draws it, old beside new, with the changed words marked.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Are my files uploaded?', 'No. Text, Word documents and PDFs are compared on your device. It works offline once the page has loaded.']),
			Object.freeze(['Can I compare Word documents?', 'Yes. Choose two .docx files. Each is read as its formatted text, pictures included, and the changes show on the page, old beside new.']),
			Object.freeze(['Can I compare PDF files?', 'Yes, PDFs with text. The first time, Rapier downloads its free PDF reader once. A scanned PDF has no text to compare.']),
			Object.freeze(['Does it show moved text?', 'Yes. A paragraph that moved shows as one move, with any words changed inside it.']),
			Object.freeze(['Does it compare code?', 'Yes. Paste code, or choose two code files, and the changed lines show with the changed words marked.']),
			Object.freeze(['Can I edit the result?', 'Yes. Open either side in Rapier, a free Markdown editor, and keep writing.']),
		]),
		sections: Object.freeze([
			Object.freeze(['How it works', 'Rapier compares words, not just lines, then groups the edits into changes a person reads: a replaced word, an added sentence, a moved paragraph. It runs inside Rapier, one offline HTML file. Your browser reads each file. Nothing is sent anywhere.']),
			Object.freeze(['Use rapier-diff in your site or app', 'rapier-diff is the comparison engine inside Rapier: plain JavaScript, MIT licensed, no dependencies. Run npm install rapier-diff, then import {diff} from rapier-diff: diff(before, after) returns the exact edits and the changes they make.', Object.freeze([Object.freeze(['rapier-diff on GitHub', 'https://github.com/jackskip22/rapier-diff']), Object.freeze(['rapier-diff on npm', 'https://www.npmjs.com/package/rapier-diff'])])]),
		])}),
	// The converter (interchange/convert-view.js) at its hub and its four pair addresses: one view, each address choosing what it makes
	// first. Each claim is the editor's own import (interchange/browser.js) or export (_rapierBuildEditorExport).
	'/convert': Object.freeze({name: 'Document converter', title: 'Convert PDF, Word and HTML to Markdown | Rapier',
		description: 'Convert PDF, Word and HTML to Markdown ready for AI, pictures kept, or Markdown to Word, PDF and HTML. Free, offline, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Markdown converter', view: 'convert',
		related: ['/word-to-markdown', '/pdf-to-markdown', '/markdown-to-word', '/markdown-to-pdf', '/jxl'],
		features: Object.freeze(['PDF to Markdown', 'Word (.docx) to Markdown', 'HTML to Markdown', 'Markdown to Word (.docx)', 'Markdown to PDF', 'Markdown to HTML', 'Pictures kept inside the Markdown file', 'Many files at once', 'Runs offline on your device']),
		lead: 'Turn PDF, Word and HTML files into Markdown ready for AI tools and LLMs, pictures kept inside the file, or turn Markdown into Word, PDF or a web page. Every file is converted on your device, offline: nothing is uploaded. Download the result, or edit it in Rapier first.',
		howTo: Object.freeze([
			Object.freeze(['How to convert a file to Markdown', Object.freeze(['Choose or drop PDF, Word or HTML files.', 'Leave Convert to on Markdown.', 'Download each .md file, or tap Edit to open it in Rapier.'])]),
			Object.freeze(['How to convert Markdown to Word, PDF or HTML', Object.freeze(['Choose or drop .md files.', 'Choose Word, PDF or HTML under Convert to.', 'Download each .docx, .pdf or .html file.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Are my files uploaded?', 'No. Files are converted on your device, so private documents never reach a server or an AI service.']),
			Object.freeze(['Can I give the Markdown to ChatGPT or Claude?', 'Yes. Markdown keeps headings, lists and tables as plain text, which AI tools and LLMs read well. Convert here, then paste or attach the .md file.']),
			Object.freeze(['Does it work offline?', 'Yes. Word, HTML and Markdown convert offline. PDF to Markdown needs the free PDF reader, downloaded once. Then it works offline too.']),
			Object.freeze(['What happens to pictures?', 'Pictures from Word and PDF go inside the Markdown file in their own format, so one .md carries them. Markdown to Word, PDF or HTML keeps them as they look on the page.']),
			Object.freeze(['Can I convert HTML to Markdown, or Markdown to HTML?', 'Yes. Drop an .html file and choose Markdown: headings, lists, tables, links and code become Markdown. Drop an .md file and choose HTML for a web page that opens offline.']),
		])}),
	// /math answers the LaTeX equation searches: type TeX, see it drawn, take it out. Each claim
	// is the view's (editor/math-view.js) or Rapier Math's (math/README.md).
	'/math': Object.freeze({name: 'LaTeX equation editor', title: 'LaTeX equation editor online: SVG, PNG and Word | Rapier',
		description: 'Type LaTeX and see the equation as you type. Copy it into Word or Google Docs, or save it as SVG or PNG. Free, offline, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'LaTeX equation editor', view: 'math', encoder: Object.freeze({name: 'rapier-math', repository: 'https://github.com/jackskip22/rapier-math', package: 'https://www.npmjs.com/package/rapier-math'}), related: ['/diff', '/jxl', '/markdown-to-word', '/'],
		features: Object.freeze(['LaTeX drawn as you type', 'Copy into Word as an editable equation', 'Copy as a picture for Google Docs and Slides', 'SVG and PNG with a transparent background', 'MathML and Markdown', 'Math keys on a phone', 'Runs offline on your device']),
		lead: 'Type LaTeX and see the equation as you type. Copy it into Word as an editable equation, paste it into Google Docs as a picture, or save it as SVG or PNG. It is drawn on your device: nothing is uploaded, and it works offline.',
		howTo: Object.freeze([
			Object.freeze(['How to make a LaTeX equation image', Object.freeze(['Type or paste your LaTeX, without dollar signs. The equation is drawn as you type.', 'Tap Download SVG for a sharp picture at any size, or Download PNG for a transparent picture.'])]),
			Object.freeze(['How to put a LaTeX equation in Word', Object.freeze(['Type your LaTeX.', 'Tap Copy for Word.', 'Paste it into Word. It becomes an editable Word equation.'])]),
			Object.freeze(['How to put a LaTeX equation in Google Docs', Object.freeze(['Type your LaTeX.', 'Tap Copy picture.', 'Paste it into Google Docs or Slides.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my equation uploaded?', 'No. Rapier Math draws it in your browser.']),
			Object.freeze(['Does it work offline?', offline]),
			Object.freeze(['Which LaTeX does it know?', 'LaTeX math: fractions, roots, sums, integrals, matrices, cases, aligned equations, accents, Greek letters, blackboard bold and chemistry with \\ce.']),
			Object.freeze(['What if I mistype a command?', 'The equation editor says what is wrong, and for a misspelled command such as \\farc it offers the right one, \\frac.']),
			Object.freeze(['Can I write a whole document with equations?', 'Yes. Tap Open in Rapier: the equation opens in the editor, and the document exports to Word with editable equations, or to PDF.']),
		]),
		sections: Object.freeze([
			Object.freeze(['How it works', 'Rapier Math is part of Rapier, which is one offline HTML file. It turns LaTeX into SVG with the Latin Modern font inside, so the equation looks the same everywhere and stays sharp at any size. For Word it writes MathML, which Word turns into its own equation.']),
			Object.freeze(['Use rapier-math in your site or app', 'rapier-math is the math renderer inside Rapier: TeX to SVG, MIT licensed (its Latin Modern font under the GUST Font License), no dependencies. It draws offline and at once, writes MathML, and plugs into markdown-it and rehype. Run npm install rapier-math, then import {render} from rapier-math: render(tex).svg is the picture.', Object.freeze([Object.freeze(['rapier-math on GitHub', 'https://github.com/jackskip22/rapier-math']), Object.freeze(['rapier-math on npm', 'https://www.npmjs.com/package/rapier-math'])])]),
		])}),
	'/markdown-to-pdf': Object.freeze({name: 'Markdown to PDF', title: 'Markdown to PDF: free .md converter, no signup | Rapier',
		description: 'Convert Markdown (.md) to printable PDF with clickable links, page numbers, tables, code and math. Free in your browser, no signup, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Markdown to PDF', view: 'convert', related: ['/markdown-to-word', '/pdf-to-markdown', '/convert', '/'],
		features: Object.freeze(['Convert .md and Markdown files to printable PDF', 'Clickable web links, internal heading links and footnote links', 'Searchable, selectable text with embedded fonts', 'Page numbers in the footer, paper size (A4, Letter and more), margins and page breaks', 'Tables, syntax-colored code, LaTeX math, footnotes, Mermaid diagrams and pictures', 'Source Markdown embedded inside the PDF so Rapier reopens it', 'Free in your browser, offline, no signup and nothing uploaded']),
		lead: 'Drop .md files and download each one as a printable PDF, with no signup or account. Rapier writes the PDF on your device, offline: nothing is uploaded. Text stays searchable, web and internal links stay clickable, and the source Markdown travels inside the PDF so Rapier can open it again as the same file.',
		howTo: Object.freeze([
			Object.freeze(['How to convert Markdown to PDF', Object.freeze(['Choose or drop .md files. Convert to is on PDF.', 'Download each PDF, or tap Edit to preview and change the Markdown in Rapier first.', 'The PDF keeps searchable text, clickable links and the source Markdown inside it.'])]),
			Object.freeze(['How to add page numbers, margins and paper size', Object.freeze(['Tap Edit to open the file in Rapier, or edit the YAML front matter at the top of the .md file.', 'Add pagestyle: plain for centered page numbers in the footer, papersize: a4 or letter, and geometry: margin=1in.', 'Tap ••• at the top right, then .pdf under export to download the PDF.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Do I need to sign up or create an account?', 'No. Convert Markdown to PDF without signup, login or limits. Everything runs in your browser.']),
			Object.freeze(['Are links clickable in the PDF?', 'Yes. Web links, email links, internal heading jumps and footnote links are written as clickable PDF link annotations.']),
			Object.freeze(['Does it support headers, footers and page numbers?', 'Add pagestyle: plain in YAML front matter for centered page numbers in the footer, and set papersize and geometry for paper size and margins. Custom running header and footer text is not built into direct PDF export yet: for custom headers and footers, export to Word (.docx) from this same converter and add them there, or print from the browser.']),
			Object.freeze(['Can I preview my Markdown or add a page break before saving as PDF?', 'Yes. Tap Edit to preview the formatted document, add a page break with + on the bar under the text then Line, and export straight to PDF.']),
			Object.freeze(['Do tables, code, math, footnotes and diagrams come through?', 'Yes. GitHub Flavored Markdown tables, syntax-colored code, LaTeX math, footnotes, Mermaid diagrams, drawings and pictures come through as they look on the page.']),
			Object.freeze(['Is my file uploaded?', local]),
			Object.freeze(['Is it free?', free]),
		]),
		sections: Object.freeze([
			Object.freeze(['How it works', 'Rapier converts each .md file to PDF inside your browser with no server upload. It embeds fonts, keeps text searchable and selectable, writes PDF link annotations for external and internal links, tags headings, lists and tables for document structure, and attaches the original Markdown inside the PDF.']),
		])}),
	'/markdown-to-word': Object.freeze({name: 'Markdown to Word', title: 'Markdown to Word (.docx): free online converter | Rapier',
		description: 'Convert Markdown files to editable Word documents: headings, lists, tables, code and pictures. Free, in your browser, no upload or account.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Markdown to Word', view: 'convert', related: ['/word-to-markdown', '/markdown-to-pdf', '/convert'],
		features: Object.freeze(['Convert .md and Markdown files to editable Word (.docx)', 'Keeps headings, lists, tables, links, code, math and pictures', 'Round-trip Markdown recovery from Word files Rapier makes', 'Free in your browser, offline, no signup and nothing uploaded']),
		lead: 'Drop .md files and download each one as an editable Word document, with headings, lists, tables, code and pictures. Rapier writes the .docx on your device: nothing is uploaded.',
		howTo: Object.freeze(['How to convert Markdown to Word', Object.freeze(['Choose or drop .md files. Convert to is on Word.', 'Download each .docx file, or tap Edit to change the Markdown in Rapier first.', 'The .docx opens in Word as an editable document.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my file uploaded?', local]),
			Object.freeze(['Can I go back from Word to Markdown?', 'Yes. Drop the .docx and choose Markdown. A Word file Rapier made gives back the same Markdown.']),
		])}),
	'/word-to-markdown': Object.freeze({name: 'Word to Markdown', title: 'Word to Markdown: convert .docx to .md online | Rapier',
		description: 'Convert Word documents to Markdown, pictures included. Download the .md file. Free, in your browser, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Word to Markdown', view: 'convert', related: ['/markdown-to-word', '/pdf-to-markdown', '/convert', '/diff'],
		features: Object.freeze(['Convert Word (.docx) files to clean Markdown (.md)', 'Pictures embedded inside the Markdown file', 'Tables, headings, lists, links and footnotes preserved', 'Ready for AI tools and LLMs', 'Free in your browser, offline, nothing uploaded']),
		lead: 'Convert Word documents to Markdown ready for AI tools and LLMs: headings, lists, tables, links and pictures, the pictures inside the .md file. Rapier reads the Word document on your device, offline: nothing is uploaded.',
		howTo: Object.freeze(['How to convert Word to Markdown', Object.freeze(['Choose or drop .docx files. Convert to is on Markdown.', 'Download each .md file, with the pictures inside it.', 'Or tap Edit to open it in Rapier as an editable Markdown page.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my document uploaded?', local]),
			Object.freeze(['Does it keep tables and pictures?', 'Yes. Tables become Markdown tables, or HTML where cells are merged, and pictures go inside the .md file.']),
			Object.freeze(['Can I also convert a PDF?', 'Yes. Drop a PDF too. PDF reading is a free plug-in, downloaded once.']),
		])}),
	'/pdf-to-markdown': Object.freeze({name: 'PDF to Markdown', title: 'PDF to Markdown: convert PDF to .md online | Rapier',
		description: 'Convert PDF to Markdown for AI and LLMs, text and pictures included. Free, in your browser, offline. Nothing is uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'PDF to Markdown', view: 'convert', related: ['/word-to-markdown', '/markdown-to-pdf', '/convert', '/diff'],
		features: Object.freeze(['Convert PDF files to editable Markdown (.md)', 'Keeps text, headings and pictures inside the Markdown file', 'Ready for AI tools and LLMs', 'One-time free PDF reader download, then works offline', 'Runs on your device with nothing uploaded']),
		lead: 'Convert PDF files to Markdown ready for AI tools and LLMs, with their pictures. Rapier reads the PDF on your device, offline: nothing is uploaded, so a private PDF never reaches a server. Check the reading order, or tap Edit to fix it in Rapier.',
		howTo: Object.freeze(['How to convert PDF to Markdown', Object.freeze(['Choose or drop .pdf files. Convert to is on Markdown.', 'The first time, Rapier downloads its free PDF reader once.', 'Download each .md file, or tap Edit to check the reading order in Rapier.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my PDF uploaded?', 'No. The PDF reader runs in your browser.']),
			Object.freeze(['Does it keep the pictures?', 'Yes. Pictures go inside the Markdown file.']),
			Object.freeze(['Does a PDF made in Rapier come back exactly?', 'Yes. A PDF Rapier exports carries its Markdown, and converting it gives back the same file.']),
		])}),
	// /diagrams answers the Mermaid and diagram-maker searches. It opens the diagram maker
	// (diagrams/view.js) over the editor; /mermaid-editor answers 301 here.
	'/diagrams': Object.freeze({name: 'Diagrams', title: 'Mermaid live editor and free diagram maker online | Rapier',
		description: 'Write Mermaid and see it drawn: flowcharts, sequence, class, state, ER and Gantt diagrams. Export SVG or PNG. Free, offline, no sign-up, nothing uploaded.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Free diagram maker', view: 'diagrams', related: ['/draw', '/jxl', '/diff', '/'],
		features: Object.freeze(['Mermaid live editor: the diagram is drawn as you type', 'Flowchart, sequence, class, state, ER, Gantt, pie, mind map, timeline, journey, Git, quadrant, XY chart, Sankey and Kanban', 'Export SVG or PNG', 'Copy as a Markdown mermaid block, or open it in the editor', 'Draw diagrams by hand with arrows that stay attached', 'Runs offline on your device. Nothing uploaded, no sign-up']),
		lead: 'Write Mermaid and the diagram is drawn as you type: flowcharts, sequence, class, state and ER diagrams, Gantt charts, mind maps and more. Save it as SVG or PNG, copy it as Markdown, or open it in the editor and export the document as PDF or Word. Rather move boxes by hand? Draw makes diagrams with arrows that stay attached. It all runs on your device: nothing is uploaded, and there is no sign-up.',
		howTo: Object.freeze([
			Object.freeze(['How to make a diagram from Mermaid', Object.freeze(['Pick an example, such as Flowchart or Sequence, or paste your Mermaid.', 'Change the words and the drawing follows as you type.', 'Tap SVG or PNG to download it, or Copy Markdown for a mermaid block.'])]),
			Object.freeze(['How to convert Mermaid to SVG or PNG', Object.freeze(['Paste your Mermaid diagram.', 'Tap SVG for a picture that stays sharp at any size, or PNG for one at twice its size.', 'The file is made on your device.'])]),
			Object.freeze(['How to draw a flowchart by hand', Object.freeze(['Tap Draw by hand.', 'Draw boxes and join them with arrows. An arrow stays attached when you move a box.', 'Tap Done to put the drawing in your document, kept as editable SVG.'])]),
		]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my diagram uploaded?', 'No. Diagrams are drawn on your device. Nothing is sent anywhere, and there is no sign-up.']),
			Object.freeze(['Does it work offline?', 'Yes. Flowcharts draw at once. Other kinds use the free diagram plug-in, which downloads once and then works offline.']),
			Object.freeze(['Which diagrams can I make?', 'Flowcharts, sequence, class, state and ER diagrams, Gantt charts, pie charts, mind maps, timelines, user journeys, Git graphs, quadrant charts, XY charts, Sankey diagrams, Kanban boards and more: Mermaid syntax.']),
			Object.freeze(['Can I export Mermaid to SVG or PNG?', 'Yes. SVG keeps the diagram sharp at any size, with its fonts inside. PNG is twice the drawn size, on white.']),
			Object.freeze(['Can I use it on my phone?', 'Yes. It is made for phones first, and works the same on a computer.']),
		]),
		sections: Object.freeze([
			Object.freeze(['How it works', 'Rapier is one offline HTML file. Flowcharts are drawn by Rapier itself. The other kinds are drawn by Pele, an MIT Mermaid renderer, in Rapier\'s plug-in. Both run in your browser, so your diagram never leaves your device.']),
			Object.freeze(['Put diagrams in your site or app', 'rapier-embed puts the Rapier editor, diagrams included, in your web app. It runs from your own copy and saves to your storage.', Object.freeze([Object.freeze(['Rapier on GitHub', 'https://github.com/jackskip22/rapier']), Object.freeze(['rapier-embed on npm', 'https://www.npmjs.com/package/rapier-embed'])])]),
		]),
		}),
});

// The site's documents, each a page of its own: the page's guide is the document (tools/seo-page.mjs guideSection), and the
// editor opens the same document from the site's /docs/ (editor/engine.js _rapierGuideStarter). `file` is its name in docs/.
export const GUIDES = Object.freeze({
	'/agents': Object.freeze({name: 'Rapier for agents', file: 'agents.md', title: 'Rapier for AI agents: free Markdown editor and MCP server',
		description: 'Connect Claude, ChatGPT, Gemini or Cursor to Rapier over MCP. Edit Markdown documents, notes, drawings and watercolor live with a person. Free, no account.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo'}),
});
// Every page the site serves from a door file, with its head.
export const PAGES = Object.freeze({...DOORS, ...GUIDES});
// Pages of the site that are not the editor: the build writes each whole (`file`, tools/gallery-page.mjs) with the same head,
// data and links as the doors, and `_redirects` serves it.
export const STANDALONE = Object.freeze({
	'/gallery': Object.freeze({name: 'Gallery', file: 'gallery.html', title: 'Free vintage page templates and drop letters in SVG | Rapier',
		description: 'Thousands of free ornaments, page borders and decorative capital letters, traced from old books. Open any piece in Rapier or download it as SVG.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Gallery', lead: 'Borders, ornaments and decorative letters, free in Rapier: page borders, title frames, corners, dividers, flourishes, cartouches, rosettes, vignettes, and illuminated, Gothic, Renaissance, Baroque and Art Nouveau initials. Every piece is public domain SVG, traced from old books.'}),
	'/svg': Object.freeze({name: 'Image to SVG', file: 'svg.html', title: 'Image to SVG: PNG to SVG & JPG to SVG free | Rapier',
		description: 'Image to SVG converter: turn PNG to SVG, JPG to SVG, WebP, GIF, AVIF or JPEG XL in your browser. Convert to SVG free, no upload. Pick a style and save.',
		image: 'og.png', imageSize: [1200, 630], imageAlt: 'The Rapier logo',
		h1: 'Image to SVG', tool: true, related: ['/draw', '/gallery', '/jxl', '/'],
		features: Object.freeze(['Convert PNG to SVG, JPG to SVG, WebP, GIF, AVIF, BMP, ICO and JPEG XL', 'Auto, Photo, Logo and Text styles with Small, Balanced and Highest quality', 'Keeps transparency and gradients', 'Drop, paste from clipboard or choose a picture on a phone or computer', 'Runs locally in your browser with nothing uploaded']),
		lead: 'Choose or drop a picture, pick a style and a quality, and save the SVG. Rapier Tracer makes it in your browser, so the picture is never uploaded.',
		howTo: Object.freeze(['How to convert an image to SVG', Object.freeze(['Choose, drop or paste a picture: PNG, JPG, WebP, GIF, AVIF, ICO or JPEG XL.', 'Pick a style (Auto, Photo, Logo or Text) and a quality (Small, Balanced or Highest).', 'Preview the traced vector picture and press Save SVG to download the .svg file.'])]),
		faq: Object.freeze([
			Object.freeze(['Is it free?', free]),
			Object.freeze(['Is my picture uploaded?', 'No. Rapier Tracer runs in your browser, so your picture never leaves your device.']),
			Object.freeze(['Which image formats convert to SVG?', 'PNG, JPG, WebP, GIF, AVIF, BMP, ICO and JPEG XL, plus any picture format your browser opens, with transparency and gradients kept.']),
			Object.freeze(['Which style should I pick?', 'Auto reads the picture and picks for you. Photo fits photographs and shaded art, Logo fits logos, icons and flat art, and Text fits screenshots, line art and sketches.']),
		])}),
});
// Every page of the site but home, for the links and the site's data.
export const SITE_PAGES = Object.freeze({...PAGES, ...STANDALONE});

const HOME_TITLE = 'Rapier - Free Online Markdown Editor & Art';
const IDENTITY_TITLE = 'Rapier - Markdown Editor & Art';
const PLAY_URL = 'https://play.google.com/store/apps/details?id=app.rapier';
// llms.txt's own Play link: every Play link on a surface names that surface (`referrer=utm_source%3D<surface>`), so Play's
// acquisition report shows which surface sent an install. The page's Referrer-Policy
// header is a different thing and stays.
const LLMS_PLAY_URL = PLAY_URL + '&referrer=utm_source%3Dllms';
const MCP_URL = 'https://mcp.rapier.website/mcp';
const MCP_REGISTRY_URL = 'https://registry.modelcontextprotocol.io/v0.1/servers/website.rapier%2Fmarkdown-editor-draw-paint-jpeg-xl/versions/latest';
const GITHUB_REPO = 'https://github.com/jackskip22/rapier';

const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true});
const beginBytes = encoder.encode(BEGIN), endBytes = encoder.encode(END);
const attribute = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const text = value => String(value).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const jsonInScript = value => JSON.stringify(value).replace(/</g, '\\u003c');
const yamlString = value => '"' + String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';

function indexOf(bytes, needle, from = 0) {
	const width = needle.length;
	if (width === 0) return from <= bytes.length ? from : -1;
	const last = bytes.length - width;
	if (from > last) return -1;
	const first = needle[0];
	let at = from;
	while (at <= last) {
		const hit = bytes.indexOf(first, at);
		if (hit < 0 || hit > last) return -1;
		let i = 1;
		for (; i < width; i++) if (bytes[hit + i] !== needle[i]) break;
		if (i === width) return hit;
		at = hit + 1;
	}
	return -1;
}

// `fromRel` is the first start that may match, counted from the beginning of `carry` + `chunk`.
function findAcross(carry, chunk, needle, fromRel = 0) {
	const width = needle.length;
	const carryLength = carry.length;
	const total = carryLength + chunk.length;
	if (fromRel < 0) fromRel = 0;
	if (width === 0 || fromRel > total - width) return -1;
	const first = needle[0];
	const boundary = Math.min(carryLength, total - width + 1);
	for (let start = fromRel; start < boundary; start++) {
		let matched = true;
		for (let i = 0; i < width; i++) {
			const pos = start + i;
			const byte = pos < carryLength ? carry[pos] : chunk[pos - carryLength];
			if (byte !== needle[i]) { matched = false; break; }
		}
		if (matched) return start;
	}
	let at = Math.max(0, fromRel - carryLength);
	const last = chunk.length - width;
	while (at <= last) {
		const hit = chunk.indexOf(first, at);
		if (hit < 0 || hit > last) return -1;
		let i = 1;
		for (; i < width; i++) if (chunk[hit + i] !== needle[i]) break;
		if (i === width) return carryLength + hit;
		at = hit + 1;
	}
	return -1;
}

function overlapTail(carry, chunk, width) {
	if (width <= 0) return new Uint8Array(0);
	if (chunk.length >= width) return chunk.subarray(chunk.length - width);
	const length = Math.min(width, carry.length + chunk.length);
	const out = new Uint8Array(length);
	const take = length - chunk.length;
	if (take > 0) out.set(carry.subarray(carry.length - take), 0);
	out.set(chunk, take);
	return out;
}

// `head` is the page's text from its start through the closing marker. Returns it with the door's words, or null
// when the head is not the shape this rewrites (the caller then serves the page as it is).
const RE_READ_TITLE = /<title>([^<]*)<\/title>/;
const RE_READ_DESC = /<meta name="description" content="([^"]*)">/;
const RE_READ_CANON = /<link rel="canonical" href="([^"]*)">/;
const RE_READ_GRAPH = /<script type="application\/ld\+json">[\s\S]*?<\/script>/;
const RE_SET_DESC = /<meta name="description" content="[^"]*">/;
const RE_SET_CANON = /<link rel="canonical" href="[^"]*">/;
const RE_SET_OG_TITLE = /<meta property="og:title" content="[^"]*">/;
const RE_SET_OG_DESC = /<meta property="og:description" content="[^"]*">/;
const RE_SET_OG_URL = /<meta property="og:url" content="[^"]*">/;
const RE_SET_TW_TITLE = /<meta name="twitter:title" content="[^"]*">/;
const RE_SET_TW_DESC = /<meta name="twitter:description" content="[^"]*">/;
const RE_SET_OG_IMG = /<meta property="og:image" content="[^"]*">/;
const RE_SET_OG_ALT = /<meta property="og:image:alt" content="[^"]*">/;
const RE_SET_OG_W = /<meta property="og:image:width" content="[^"]*">/;
const RE_SET_OG_H = /<meta property="og:image:height" content="[^"]*">/;
const RE_SET_TW_IMG = /<meta name="twitter:image" content="[^"]*">/;

export function doorHead(head, path) {
	const door = PAGES[path];
	if (!door) return null;
	const title = RE_READ_TITLE.exec(head);
	const description = RE_READ_DESC.exec(head);
	const canonical = RE_READ_CANON.exec(head);
	const graph = RE_READ_GRAPH.exec(head);
	if (!title || !description || !canonical || !graph || !head.includes(BEGIN) || !head.endsWith(END)) return null;
	const url = ORIGIN + path;
	const escTitle = attribute(door.title), escDesc = attribute(door.description);
	const set = (text, pattern, replacement) => {
		if (!pattern.test(text)) throw new Error('head tag missing: ' + pattern);
		return text.replace(pattern, () => replacement);
	};
	let out = head.replace(title[0], () => '<title>' + escTitle + '</title>');
	out = set(out, RE_SET_DESC, '<meta name="description" content="' + escDesc + '">');
	out = set(out, RE_SET_CANON, '<link rel="canonical" href="' + url + '">');
	out = set(out, RE_SET_OG_TITLE, '<meta property="og:title" content="' + escTitle + '">');
	out = set(out, RE_SET_OG_DESC, '<meta property="og:description" content="' + escDesc + '">');
	out = set(out, RE_SET_OG_URL, '<meta property="og:url" content="' + url + '">');
	out = set(out, RE_SET_TW_TITLE, '<meta name="twitter:title" content="' + escTitle + '">');
	out = set(out, RE_SET_TW_DESC, '<meta name="twitter:description" content="' + escDesc + '">');
	// A door with a card of its own (tools/og-card.mjs) shows it when its address is shared.
	if (door.image) {
		const imgUrl = ORIGIN + '/' + door.image;
		out = set(out, RE_SET_OG_IMG, '<meta property="og:image" content="' + imgUrl + '">');
		out = set(out, RE_SET_OG_ALT, '<meta property="og:image:alt" content="' + attribute(door.imageAlt) + '">');
		out = set(out, RE_SET_OG_W, '<meta property="og:image:width" content="' + door.imageSize[0] + '">');
		out = set(out, RE_SET_OG_H, '<meta property="og:image:height" content="' + door.imageSize[1] + '">');
		out = set(out, RE_SET_TW_IMG, '<meta name="twitter:image" content="' + imgUrl + '">');
	}
	out = out.replace(graph[0], () => '<script type="application/ld+json">' + jsonInScript(pageData(path)) + '</script>');
	// The page's own head, kept: the sheet's close puts these back (the engine reads this block when it is there).
	const home = {title: text(title[1]), description: text(description[1]), canonical: text(canonical[1])};
	return out.slice(0, out.length - END.length) + '<script type="application/json" id="rapier-home-head">' + jsonInScript(home) + '</script>\n' + END;
}

// A page's structured data: a page of the site, under the home page, not a second copy of the application's description.
// The Gallery is a collection of pictures (CollectionPage, a kind of WebPage). A standalone page marked `tool` (/svg) is a web page with its application.
// The engine a page names (`encoder`: the JPEG XL encoder, Rapier Diff): its repository and package are the same software as the page's application.
function encoderData(encoder, url) {
	return {'@type': 'SoftwareSourceCode', '@id': url + '#encoder', name: encoder.name, codeRepository: encoder.repository, url: encoder.package,
		programmingLanguage: 'JavaScript', license: 'https://opensource.org/license/mit'};
}
export function pageData(path) {
	const door = SITE_PAGES[path], url = ORIGIN + path;
	return {'@context': 'https://schema.org', '@graph': [
		{'@type': STANDALONE[path] && !STANDALONE[path].tool ? 'CollectionPage' : 'WebPage', '@id': url + '#webpage', url, name: door.title, description: door.description, inLanguage: 'en',
			isPartOf: {'@id': ORIGIN + '/#website'}, breadcrumb: {'@id': url + '#breadcrumb'},
			...(door.image ? {primaryImageOfPage: {'@id': url + '#image'}} : {})},
		...(GUIDES[path] ? [{'@type': 'TechArticle', '@id': url + '#article', headline: door.name, url, description: door.description, inLanguage: 'en',
			mainEntityOfPage: {'@id': url + '#webpage'}, publisher: {'@id': ORIGIN + '/#organization'}}] : []),
		{'@type': 'BreadcrumbList', '@id': url + '#breadcrumb', itemListElement: [
			{'@type': 'ListItem', position: 1, name: 'Rapier', item: ORIGIN + '/'},
			{'@type': 'ListItem', position: 2, name: door.name, item: url}]},
		...(door.image ? [{'@type': 'ImageObject', '@id': url + '#image', url: ORIGIN + '/' + (door.picture || door.image),
			caption: door.imageAlt}] : []),
		// A tool people search for is the free web application at this address. Its questions stay in the guide, with no
		// FAQPage data: Google stopped showing FAQ results on 7 May 2026, and the running page does not show the questions.
		...(DOORS[path]?.h1 || STANDALONE[path]?.tool ? [{'@type': 'WebApplication', '@id': url + '#application', name: door.h1, url, description: door.description,
			applicationCategory: /^\/(?:draw|paint|watercolor)$/.test(path) ? 'DesignApplication' : 'UtilitiesApplication',
			operatingSystem: 'Web', browserRequirements: 'Requires JavaScript', isAccessibleForFree: true,
			offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'}, isPartOf: {'@id': ORIGIN + '/#website'},
			...(door.features ? {featureList: door.features} : {}),
			...(door.encoder ? {isBasedOn: {'@id': url + '#encoder'}} : {})}] : []),
		...(door.encoder ? [encoderData(door.encoder, url)] : [])]};
}

function doorGuide(body, path) {
	const name = 'RAPIER_DOOR_' + path.slice(1).toUpperCase();
	const begin = '<!-- ' + name + '_BEGIN -->', end = '<!-- ' + name + '_END -->';
	const start = body.indexOf(begin), close = body.indexOf(end, start + begin.length);
	if (start < 0 || close < 0 || body.indexOf(begin, start + begin.length) >= 0 || body.indexOf(end, close + end.length) >= 0) return null;
	const template = body.slice(start + begin.length, close).trim();
	return /^<template>\s*(<section id="rapier-seo">[\s\S]*<\/section>)\s*<\/template>$/.exec(template)?.[1] ?? null;
}

// Reads `<section id="rapier-seo">...</section>` from a published door HTML file's body search region.
export function publishedGuideHtml(bytes) {
	const end = indexOf(bytes, endBytes), cut = end + endBytes.length;
	if (end < 0 || cut > HEAD_WINDOW) return null;
	const bodyAt = indexOf(bytes, beginBytes, cut), bodyEnd = indexOf(bytes, endBytes, bodyAt + beginBytes.length);
	if (bodyAt < 0 || bodyEnd < 0 || bodyEnd + endBytes.length > WINDOW) return null;
	try {
		const inner = decoder.decode(bytes.subarray(bodyAt + beginBytes.length, bodyEnd)).trim();
		return /^<section id="rapier-seo">[\s\S]*<\/section>$/.test(inner) ? inner : null;
	} catch (_) { return null; }
}

// Extracts `<section id="rapier-seo">...</section>` for `path` from either a published door HTML file or `index.html`.
export function extractDoorGuideHtml(bytes, path) {
	const published = publishedGuideHtml(bytes);
	if (published) return published;
	const end = indexOf(bytes, endBytes), cut = end + endBytes.length;
	if (end < 0 || cut > HEAD_WINDOW) return null;
	const bodyAt = indexOf(bytes, beginBytes, cut), bodyEnd = indexOf(bytes, endBytes, bodyAt + beginBytes.length);
	if (bodyAt < 0 || bodyEnd < 0 || bodyEnd + endBytes.length > WINDOW) return null;
	try { return doorGuide(decoder.decode(bytes.subarray(bodyAt + beginBytes.length, bodyEnd)), path); }
	catch (_) { return null; }
}

function unescapeHtml(value) {
	return String(value)
		.replace(/&quot;/g, '"')
		.replace(/&#39;|&apos;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&nbsp;/g, ' ')
		.replace(/&amp;/g, '&');
}

function inlineHtmlToMarkdown(fragment) {
	let out = String(fragment).replace(/<!--[\s\S]*?-->/g, '');
	out = out.replace(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_, href, label) => {
		const cleanHref = unescapeHtml(href).trim();
		const target = cleanHref.startsWith('/') ? ORIGIN + cleanHref : cleanHref;
		return '[' + inlineHtmlToMarkdown(label).trim() + '](' + target + ')';
	});
	out = out.replace(/<(?:strong|b)(?:\s[^>]*)?>([\s\S]*?)<\/(?:strong|b)>/gi, (_, inner) => '**' + inlineHtmlToMarkdown(inner).trim() + '**');
	out = out.replace(/<(?:em|i)(?:\s[^>]*)?>([\s\S]*?)<\/(?:em|i)>/gi, (_, inner) => '*' + inlineHtmlToMarkdown(inner).trim() + '*');
	out = out.replace(/<(?:s|del)(?:\s[^>]*)?>([\s\S]*?)<\/(?:s|del)>/gi, (_, inner) => '~~' + inlineHtmlToMarkdown(inner).trim() + '~~');
	out = out.replace(/<code(?:\s[^>]*)?>([\s\S]*?)<\/code>/gi, (_, inner) => '`' + unescapeHtml(inner.replace(/<[^>]+>/g, '')) + '`');
	out = out.replace(/<[^>]+>/g, '');
	return unescapeHtml(out).replace(/[ \t\r\n]+/g, ' ').trim();
}

// Converts Rapier's own clean sheet or guide HTML (`#privacy-overlay`, `#commercial-overlay` or `<section id="rapier-seo">`)
// into deterministic Markdown without hand-copying sheet prose.
export function sheetHtmlToMarkdown(html, fallbackHeading = '') {
	const cleaned = String(html).replace(/<!--[\s\S]*?-->/g, '');
	const blocks = [];
	let hasH1 = false;
	const tokenPattern = /<pre(?:\s[^>]*)?>([\s\S]*?)<\/pre>|<(h[1-4])(?:\s[^>]*)?>([\s\S]*?)<\/\2>|<p(?:\s[^>]*)?>([\s\S]*?)<\/p>|<(ul|ol)(?:\s[^>]*)?>([\s\S]*?)<\/\5>|<dl(?:\s[^>]*)?>([\s\S]*?)<\/dl>|<div\s+class="[^"]*\blicenses-links\b[^"]*"[^>]*>([\s\S]*?)<\/div>|(<a\b[^>]*\bclass="[^"]*\blicenses-link\b[^"]*"[^>]*>[\s\S]*?<\/a>)/gi;
	for (const match of cleaned.matchAll(tokenPattern)) {
		if (match[1] !== undefined) {
			const codeMatch = /^<code(?:\s+class="language-([a-z0-9-]+)")?[^>]*>([\s\S]*?)<\/code>$/i.exec(match[1].trim());
			const lang = codeMatch?.[1] || '';
			const code = unescapeHtml((codeMatch ? codeMatch[2] : match[1]).replace(/<[^>]+>/g, '')).replace(/\n+$/, '');
			blocks.push('```' + lang + '\n' + code + '\n```');
		} else if (match[2]) {
			const level = Number(match[2][1]);
			if (level === 1) hasH1 = true;
			const heading = inlineHtmlToMarkdown(match[3]);
			if (heading) blocks.push('#'.repeat(level) + ' ' + heading);
		} else if (match[4] !== undefined) {
			const line = inlineHtmlToMarkdown(match[4]);
			if (line) blocks.push(line);
		} else if (match[5]) {
			const ordered = match[5].toLowerCase() === 'ol';
			const items = [...match[6].matchAll(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi)]
				.map((li, index) => (ordered ? (index + 1) + '. ' : '- ') + inlineHtmlToMarkdown(li[1]))
				.filter(line => !/^(?:- |\d+\. )$/.test(line));
			if (items.length) blocks.push(items.join('\n'));
		} else if (match[7] !== undefined) {
			for (const qa of match[7].matchAll(/<dt(?:\s[^>]*)?>([\s\S]*?)<\/dt>\s*<dd(?:\s[^>]*)?>([\s\S]*?)<\/dd>/gi)) {
				const q = inlineHtmlToMarkdown(qa[1]), a = inlineHtmlToMarkdown(qa[2]);
				if (q && a) blocks.push('### ' + q + '\n\n' + a);
			}
		} else if (match[8] !== undefined) {
			const links = [...match[8].matchAll(/<a\b[^>]*\bhref="[^"]+"[^>]*>[\s\S]*?<\/a>/gi)]
				.map(link => inlineHtmlToMarkdown(link[0]))
				.filter(Boolean);
			if (links.length) blocks.push(links.map(link => '- ' + link).join('\n'));
		} else if (match[9]) {
			const link = inlineHtmlToMarkdown(match[9]);
			if (link) blocks.push(link);
		}
	}
	if (!blocks.length) return null;
	if (!hasH1 && fallbackHeading) {
		if (blocks[0].startsWith('## ') && blocks[0].slice(3).toLowerCase() === fallbackHeading.toLowerCase())
			blocks[0] = '# ' + fallbackHeading;
		else blocks.unshift('# ' + fallbackHeading);
	}
	const hasH2 = blocks.some(block => block.startsWith('## '));
	if (!hasH2) {
		for (let i = 0; i < blocks.length; i++) {
			if (blocks[i].startsWith('### ')) blocks[i] = blocks[i].slice(1);
		}
	}
	return blocks.join('\n\n');
}

function doorFrontmatter(path, door) {
	const url = ORIGIN + path;
	const lines = [
		'---',
		'title: ' + yamlString(door.title),
		'description: ' + yamlString(door.description),
		'url: ' + url,
	];
	if (door.image) lines.push('image: ' + ORIGIN + '/' + door.image);
	lines.push('---');
	return lines.join('\n');
}

// Rewrites relative `.md` links in site guide documents using the same canonical mapping as `editor/engine.js`.
export function canonicalizeGuideMarkdown(markdown) {
	const guides = Object.fromEntries(Object.entries(GUIDES).map(([path, guide]) => [guide.file, ORIGIN + path]));
	return String(markdown).replace(/\]\(([a-z0-9-]+\.md)(#[^)\s]*)?\)/g,
		(_, name, fragment = '') => '](' + (guides[name] || GITHUB_REPO + '/blob/main/docs/' + name) + fragment + ')').trim();
}

// Builds the clean Markdown representation of any `SITE_PAGES` door from the single source of truth.
export function doorMarkdown(path, options = {}) {
	const door = SITE_PAGES[path];
	if (!door) return null;
	const frontmatter = doorFrontmatter(path, door);
	if (GUIDES[path]) {
		const body = typeof options.guideText === 'string' && options.guideText.trim()
			? canonicalizeGuideMarkdown(options.guideText)
			: options.sectionHtml ? sheetHtmlToMarkdown(options.sectionHtml, door.name) : null;
		return body ? frontmatter + '\n\n' + body + '\n' : null;
	}
	if (!door.h1) {
		if (!options.sectionHtml) return null;
		const body = sheetHtmlToMarkdown(options.sectionHtml, door.name);
		return body ? frontmatter + '\n\n' + body + '\n' : null;
	}
	const parts = [frontmatter, '# ' + door.h1];
	if (door.lead) parts.push(door.lead);
	if (door.picture) {
		parts.push('![' + door.imageAlt + '](' + ORIGIN + '/' + door.picture + ')' +
			(door.pictureCaption ? '\n\n' + door.pictureCaption : ''));
	}
	if (door.features?.length) {
		parts.push('## Features\n\n' + door.features.map(item => '- ' + item).join('\n'));
	}
	if (door.howTo?.length) {
		const groups = typeof door.howTo[0] === 'string' ? [door.howTo] : door.howTo;
		for (const [heading, steps] of groups) {
			parts.push('## ' + heading + '\n\n' + steps.map((step, index) => (index + 1) + '. ' + step).join('\n'));
		}
	}
	if (door.sections?.length) {
		for (const [heading, body, links] of door.sections) {
			const linkLines = links?.length
				? '\n\n' + links.map(([label, href]) => '- [' + label + '](' + href + ')').join('\n')
				: '';
			parts.push('## ' + heading + '\n\n' + body + linkLines);
		}
	}
	if (door.faq?.length) {
		parts.push('## Questions\n\n' + door.faq.map(([q, a]) => '### ' + q + '\n\n' + a).join('\n\n'));
	}
	if (door.related?.length) {
		parts.push('## Related\n\n' + door.related.map(rel => {
			const label = rel === '/' ? HOME_TITLE : SITE_PAGES[rel].name;
			return '- [' + label + '](' + ORIGIN + rel + ')';
		}).join('\n'));
	}
	return parts.join('\n\n') + '\n';
}

// Generates `robots.txt` from `ROBOTS_POLICY` and `CONTENT_SIGNALS`.
export function robotsTxt() {
	const groups = [
		[
			'User-agent: *',
			'Content-Signal: ' + ROBOTS_POLICY.contentSignals,
			'Allow: /',
			...ROBOTS_POLICY.privatePaths.map(path => 'Disallow: ' + path),
		].join('\n'),
		...ROBOTS_POLICY.allow.map(agent => [
			'User-agent: ' + agent,
			'Allow: /',
			...ROBOTS_POLICY.privatePaths.map(path => 'Disallow: ' + path),
		].join('\n')),
		...ROBOTS_POLICY.disallow.map(agent => [
			'User-agent: ' + agent,
			'Disallow: /',
		].join('\n')),
		'Sitemap: ' + ROBOTS_POLICY.sitemap,
	];
	return groups.join('\n\n') + '\n';
}

// Generates `llms.txt` from `SITE_PAGES` and canonical repository/package addresses.
export function llmsTxt() {
	const toolOrder = [
		'/notes', '/draw', '/watercolor', '/paint', '/jxl', '/diff',
		'/convert', '/markdown-to-pdf', '/markdown-to-word', '/word-to-markdown', '/pdf-to-markdown',
		'/math', '/diagrams', '/signature', '/gallery', '/svg',
	];
	const infoOrder = ['/privacy', '/commercial'];
	const encoders = [];
	const seenEncoders = new Set();
	for (const door of Object.values(DOORS)) {
		if (door.encoder && !seenEncoders.has(door.encoder.name)) {
			seenEncoders.add(door.encoder.name);
			encoders.push(door.encoder);
		}
	}
	const pageLine = path => {
		const door = SITE_PAGES[path];
		return '- [' + door.name + '](' + ORIGIN + path + '): ' + door.description;
	};
	const encoderLines = encoders.map(item =>
		'- [' + item.name + '](' + item.repository + '): MIT JavaScript library ([npm package](' + item.package + ')).');
	return [
		'# ' + IDENTITY_TITLE,
		'',
		'> Markdown editor for writing, notes, editable diagrams, drawing and painting with your AI assistant.',
		'',
		'For people, Rapier is a free online Markdown editor, viewer, notes app and painting studio on Android ([Google Play](' + LLMS_PLAY_URL + ')), on the web at ' + ORIGIN + '/, and on Windows. Write on the formatted page or in the Markdown source with no split preview. Free and open source. Works offline with no install. No account, no tracking, no ads.',
		'',
		'Connect an MCP client to `' + MCP_URL + '` (Streamable HTTP, with or without OAuth) and call `open`. No account needed. Read the `rapier://guide` resources if your host supports MCP resources. Otherwise use [' + GUIDES['/agents'].name + '](' + ORIGIN + '/agents) and the tool schemas. Every dedicated page on ' + ORIGIN + '/ also answers `Accept: text/markdown` on its canonical URL with `Vary: Accept`. Your host\'s own tool approval rules still apply.',
		'',
		'Official routes: the Rapier app in ChatGPT, the Rapier plugin in Codex and the Rapier editor extension for VS Code (`rapier.rapier`). Any other MCP client uses `' + MCP_URL + '`.',
		'',
		'Rapier is listed in the [MCP Registry](' + MCP_REGISTRY_URL + ') and the [GitHub MCP Registry](https://github.com/mcp) as `website.rapier/markdown-editor-draw-paint-jpeg-xl`.',
		'',
		'## What you can do',
		'',
		'- [1. Work with a person in one live document](' + ORIGIN + '/agents): connect to `' + MCP_URL + '`, then `open`. It returns the revision, the whole text or a document map, and `editor_url`. `read` exact text by heading, block id, lines or query. `edit` unique exact text as one undoable act and keep its `act` id. `undo` keeps later work. `show {target:"comparison"}` shows a comparison. The person\'s typing wins overlapping changes.',
		'- [2. Draw and paint](' + ORIGIN + '/draw): drawings, paintings and watercolors are fenced text with stable ids, edited with `edit`. Read `rapier://guide/draw`, `rapier://guide/water` and `rapier://guide/blocks` first. The person can move the shapes. Painting needs an open full editor, and watercolor needs WebGPU. A painting job that is pending is not done: check `read {state:true}`. Mermaid stays a fenced code block.',
		'- [3. Hand someone one offline HTML file](https://www.npmjs.com/package/rapier-html): `npx rapier-html notes.md` writes `notes.rapier.html`, the editor with the document inside. From code: `await writePage(text, \'notes.md\')`. `--compare original.md` opens it on the comparison. `--return <url> --return-expires-at <time>`, from `show {target:"return"}`, adds a one-use Send back. When you hand a person a draft, give them this file with Send back so their copy comes back to you once (`read {return_id}`).',
		'- [4. Put the editor or reader in your app](https://www.npmjs.com/package/rapier-embed): install `rapier-embed` and call `Rapier.mount`. Your app owns storage and revisions. `agent: true` gives your own agent the same tools over WebMCP. The reader has no agent tools.',
		'- [5. Keep pictures, drawings and layout in one Markdown file](https://www.npmjs.com/package/rapier-markdown-kit): `rapier-markdown-kit` reads, writes and renders Self-contained Markdown. Anything beyond CommonMark and GFM is an HTML comment or a reference definition that other apps ignore. In markdown-it, `md.use(rapierMarkdown)` from `rapier-markdown-kit/markdown-it` renders it. `openLedger`, `replaceLedgerText` and `merge` from `rapier-markdown-kit/rapier-ledger` keep its history with authorship.',
		'- [6. Respect Will/1](' + GITHUB_REPO + '/blob/main/docs/will.md): `<!-- will/1 keep -->` … `<!-- /will -->` marks text an agent must leave alone. `append` allows additions at its end. `edit` allows changes within the task. Rapier enforces it on every agent edit. Will can narrow your task, never widen it.',
		'- [7. Export a file](' + ORIGIN + '/convert): `export` writes `markdown` (exact source), `html` (the offline editor), `txt`, `page` (a web page), `docx` or `pdf` (with the source attached). `page`, `docx` and `pdf` need the person\'s open editor. A self-hosted `rapier-server` renders them with its own Chromium. Hosted exports are at most 16 MiB. Give the person the `resource_link.uri` download URL.',
		'- [8. Encode JPEG XL](' + DOORS['/jxl'].encoder.repository + '): `rapier-jxl` (`jpegxl` on npm) encodes pixels, photos and existing JPEGs, offline, anywhere JavaScript runs.',
		'- [9. Run the door on your own storage](' + GITHUB_REPO + '/tree/main/server): `rapier-server` serves the same tools over your own folder or S3-compatible bucket.',
		'',
		'## Choose a build',
		'',
		'- [rapier.html](' + GITHUB_REPO + '/raw/main/rapier.html): the complete app. On the website, Notes and Draw load beside the page. A self-contained copy carries them inline.',
		'- [rapier-reader.html](' + GITHUB_REPO + '/raw/main/rapier-reader.html): read only. Search, text in pictures, headings, reading settings, read aloud, copy, share and print. The link is the file to save, not a page to open: read in the browser at `https://rapier.website/embed/rapier-reader.html` (a copy you host opens a file on its own address with `#src=/path.md`).',
		'- [Embed without hosting anything](https://www.npmjs.com/package/rapier-embed): `Rapier.mount(element, {build: \'reader\', load: {content, filename: \'brief.md\', revision: 1}})` frames the hosted reader and its plug-ins, so the versions always agree. The frame fills `element`: give `element` a height.',
		'- [Host the files yourself](https://www.npmjs.com/package/rapier-embed): keep the helper, page and plug-in manifest on one version. Install `rapier-embed@<version>` (`npm view rapier-embed version`) and create the directory with `mkdir -p public/rapier`. Then (1) `curl --fail -L -o public/rapier/rapier-reader.html https://rapier.website/embed/rapier-reader.html` (the page, which the plug-in command does not fetch, always the newest version), (2) `npx rapier-embed@<version> plugins ./public/rapier --build reader`. Import `Rapier` from `rapier-embed` and mount with `Rapier.mount(element, {build: \'reader\', src: \'/rapier/rapier-reader.html\', plugins: \'/rapier/\', load: {content, filename: \'brief.md\', revision: 1}})`. Serve the files over HTTPS, or HTTP on localhost, and give `element` a height. Update all three pieces together.',
		'',
		'```js',
		"import {Rapier} from 'rapier-embed';",
		'// element needs a height, for example style="height: 70vh"',
		'let revision = 1;',
		'const editor = Rapier.mount(element, {',
		"  load: {content: '# Notes\\n', filename: 'notes.md', revision},",
		"  async save({content}) { await myStore.put('notes.md', content); return {revision: ++revision}; },",
		'});',
		"// Read only: Rapier.mount(element, {build: 'reader', load: {content, filename: 'brief.md', revision: 1}});",
		'```',
		'',
		'## Pages and tools',
		'',
		'- [' + HOME_TITLE + '](' + ORIGIN + '/): Free online Markdown editor and viewer. Write on the formatted page or in Markdown source, offline, with no account.',
		pageLine('/agents'),
		...toolOrder.map(pageLine),
		'',
		'## Docs and libraries',
		'',
		'- [Tool catalog](' + ORIGIN + '/AGENT-TOOLS.json): each tool\'s schema and effect. The connected server\'s `tools/list` is what your connection offers.',
		'- [Embedding](https://www.npmjs.com/package/rapier-embed): the editor and reader builds, `Rapier.mount`, styling and plug-ins. The [embed contract](' + GITHUB_REPO + '/blob/main/docs/embed-contract.md) is the wire protocol.',
		'- [Self-contained Markdown](' + GITHUB_REPO + '/blob/main/docs/markdown-standard.md): the file format.',
		'- [Will/1](' + GITHUB_REPO + '/blob/main/docs/will.md): the region standard, with a reference reader and a GitHub check.',
		'- [rapier-markdown-kit](https://www.npmjs.com/package/rapier-markdown-kit): the format without the editor (MIT).',
		...encoderLines,
		'- [Source](' + GITHUB_REPO + '): the builds and their source (AGPL-3.0-only).',
		'- [Everything in one file](' + ORIGIN + '/llms-full.txt): all public docs in full.',
		...infoOrder.map(pageLine),
		'',
		'## Example requests',
		'',
		'- "Write my blog post in Rapier with the images embedded so I can keep editing it, then export it as HTML."',
		'- "Make a Mermaid diagram of how the service data flows, put the report underneath to check, then give me a PDF to print for the meeting."',
		'- "Make my document more concise and better structured, and show me each change so I can compare it and undo any one of them."',
		'- "Draw a flowchart of the new plan with boxes I can move around."',
		'- "Paint the first layer of a watercolor garden, then take turns on the next washes."',
		'- "Turn this Markdown report into a Rapier HTML file my friend can read and edit offline, with no Markdown app installed."',
		'',
		'For a painting, the person needs a visible full editor with WebGPU. Open `editor_url` and pair the browser when it asks for a code.',
		'',
		'## Workspace retention',
		'',
		'- Hosted workspaces expire after 30 idle days. Export links last up to 24 hours, within the workspace\'s lifetime. OAuth links need the connected owner. Downloaded files are yours to keep.',
		'',
	].join('\n');
}

// RFC 9110 content negotiation (12.5.1): true only when the client explicitly lists a range that matches the Markdown answer
// with `q > 0` and prefers it over `text/html` (higher quality, higher specificity at equal quality, or listed earlier at a tie).
// The field is parsed whole: type "/" subtype tokens, parameters (token or quoted-string values), and a weight that is the last
// thing in its range with a qvalue of at most three decimals. One malformed element ignores the whole field, so a malformed
// field never opts a client into Markdown (Barry, 28 Nov). Empty list elements are allowed (5.6.1).
// A range matches an answer only when the answer carries each of its parameters (charset compared without case), so
// `text/markdown; charset=iso-8859-1` does not match the UTF-8 Markdown answer, and a more specific matching range decides.
const TCHAR = /[!#$%&'*+.^_`|~0-9A-Za-z-]/;
const QVALUE = /^(?:0(?:\.[0-9]{0,3})?|1(?:\.0{0,3})?)$/;
const MARKDOWN_ANSWER = Object.freeze({type: 'text', subtype: 'markdown', params: Object.freeze({charset: 'utf-8'})});
const HTML_ANSWER = Object.freeze({type: 'text', subtype: 'html', params: Object.freeze({charset: 'utf-8'})});
// The ranges of an Accept field in order, or null when any element is malformed.
export function parseAccept(field) {
	if (typeof field !== 'string') return null;
	const s = field, n = s.length, ranges = [];
	let i = 0;
	const ows = () => { while (i < n && (s[i] === ' ' || s[i] === '\t')) i++; };
	const token = () => { const from = i; while (i < n && TCHAR.test(s[i])) i++; return s.slice(from, i); };
	const quoted = () => {
		let value = '';
		for (i++; i < n; i++) {
			const c = s.charCodeAt(i);
			if (c === 0x22) { i++; return value; }
			if (c === 0x5c) { i++; if (i >= n) return null; }
			const d = s.charCodeAt(i);
			if ((d < 0x20 && d !== 0x09) || d === 0x7f) return null;
			value += s[i];
		}
		return null;
	};
	for (;;) {
		ows();
		if (i >= n) break;
		if (s[i] === ',') { i++; continue; }
		const type = token();
		if (!type || s[i] !== '/') return null;
		i++;
		const subtype = token();
		if (!subtype || (type === '*' && subtype !== '*')) return null;
		const params = new Map();
		let q = 1, weighted = false;
		for (;;) {
			ows();
			if (i >= n || s[i] === ',') break;
			if (s[i] !== ';' || weighted) return null;
			i++;
			ows();
			if (i >= n || s[i] === ',' || s[i] === ';') continue;
			const name = token().toLowerCase();
			if (!name || s[i] !== '=') return null;
			i++;
			if (name === 'q') {
				const value = token();
				if (!QVALUE.test(value)) return null;
				q = Number(value);
				weighted = true;
				continue;
			}
			const value = s[i] === '"' ? quoted() : token();
			if (value === null || (value === '' && s[i - 1] !== '"') || params.has(name)) return null;
			params.set(name, value);
		}
		ranges.push({type: type.toLowerCase(), subtype: subtype.toLowerCase(), params, q, index: ranges.length});
		if (i < n) i++;
	}
	return ranges;
}
function rangeMatches(range, answer) {
	if (range.type !== '*' && range.type !== answer.type) return false;
	if (range.subtype !== '*' && range.subtype !== answer.subtype) return false;
	for (const [name, value] of range.params) {
		const own = answer.params[name];
		if (own === undefined || own !== (name === 'charset' ? value.toLowerCase() : value)) return false;
	}
	return true;
}
const specificity = range => (range.type === '*' ? 0 : range.subtype === '*' ? 1 : 2) * 1000 + range.params.size;
// The range that decides the answer's quality: the most specific that matches, then the higher quality, then the earlier.
function decidingRange(ranges, answer) {
	let best = null;
	for (const range of ranges) {
		if (!rangeMatches(range, answer)) continue;
		const rank = specificity(range);
		if (!best || rank > best.rank || (rank === best.rank && range.q > best.q)) best = {...range, rank};
	}
	return best;
}
export function prefersMarkdown(accept) {
	if (!accept || typeof accept !== 'string') return false;
	const ranges = parseAccept(accept);
	if (!ranges) return false;
	if (!ranges.some(range => range.type === 'text' && range.subtype === 'markdown' && rangeMatches(range, MARKDOWN_ANSWER))) return false;
	const md = decidingRange(ranges, MARKDOWN_ANSWER);
	if (!md || md.q <= 0) return false;
	const html = decidingRange(ranges, HTML_ANSWER);
	if (!html || html.q <= 0) return true;
	if (md.q !== html.q) return md.q > html.q;
	if (md.rank !== html.rank) return md.rank > html.rank;
	return md.index < html.index;
}

// The whole page as bytes, for a host that has it whole. Decode only the head and search guide; every application byte stays exact.
// A guide page (GUIDES) is given its section; a door takes its section from the page's own template.
export function doorPage(bytes, path, section = null) {
	if (!(section === null ? DOORS[path] : GUIDES[path])) return bytes;
	const end = indexOf(bytes, endBytes), cut = end + endBytes.length;
	if (end < 0 || cut > HEAD_WINDOW) return bytes;
	const bodyAt = indexOf(bytes, beginBytes, cut), bodyEnd = indexOf(bytes, endBytes, bodyAt + beginBytes.length);
	const tailAt = bodyEnd + endBytes.length;
	if (bodyAt < 0 || bodyEnd < 0 || tailAt > WINDOW) return bytes;
	try {
		const head = doorHead(decoder.decode(bytes.subarray(0, cut)), path);
		const guide = section ?? doorGuide(decoder.decode(bytes.subarray(bodyAt + beginBytes.length, bodyEnd)), path);
		if (head === null || guide === null) return bytes;
		const next = encoder.encode(head), body = encoder.encode(BEGIN + '\n' + guide + '\n' + END);
		const middle = bytes.subarray(cut, bodyAt);
		const out = new Uint8Array(next.length + middle.length + body.length + bytes.length - tailAt);
		out.set(next); out.set(middle, next.length); out.set(body, next.length + middle.length);
		out.set(bytes.subarray(tailAt), next.length + middle.length + body.length);
		return out;
	} catch (_) { return bytes; }
}

// Buffer through the body's closing search marker so a missing guide cannot leave a rewritten head over the home body.
// Each chunk is kept once. The marker search covers that chunk and the unmatched overlap only.
// Once both replacements are known, the rest passes through as it arrives.
function doorStream(source, path) {
	const reader = source.getReader(), marker = endBytes, overlap = marker.length - 1;
	const chunks = [];
	let total = 0, carry = new Uint8Array(0), headAt = -1, bodyAt = -1, passing = false;
	const concat = () => {
		const out = new Uint8Array(total);
		let offset = 0;
		for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; }
		return out;
	};
	return new ReadableStream({
		async pull(controller) {
			try {
				if (passing) {
					const {value, done} = await reader.read();
					if (done) controller.close(); else controller.enqueue(value);
					return;
				}
				for (;;) {
					const read = await reader.read();
					const value = read.value, done = read.done;
					if (value && value.length) {
						const owned = new Uint8Array(value.byteLength);
						owned.set(value);
						const carryAt = total - carry.length;
						if (headAt < 0) {
							const rel = findAcross(carry, owned, marker, 0);
							if (rel >= 0) headAt = carryAt + rel;
						}
						if (headAt >= 0 && bodyAt < 0) {
							const rel = findAcross(carry, owned, marker, headAt + marker.length - carryAt);
							if (rel >= 0) bodyAt = carryAt + rel;
						}
						chunks.push(owned);
						total += owned.length;
						carry = overlapTail(carry, owned, overlap);
					}
					const headCut = headAt < 0 ? -1 : headAt + marker.length;
					const bodyCut = bodyAt < 0 ? -1 : bodyAt + marker.length;
					if (bodyAt >= 0 || done || total > WINDOW || (headAt >= 0 && headCut > HEAD_WINDOW) || (headAt < 0 && total > HEAD_WINDOW)) {
						passing = true;
						const held = total ? concat() : new Uint8Array(0);
						const changed = bodyAt >= 0 && bodyCut <= WINDOW ? doorPage(held, path) : held;
						if (changed.length) controller.enqueue(changed);
						chunks.length = 0;
						total = 0;
						if (done) controller.close();
						return;
					}
				}
			} catch (error) { controller.error(error); }
		},
		cancel(reason) { return reader.cancel(reason); },
	});
}

function contentEncoded(response) {
	const encoding = response.headers.get('content-encoding');
	return !!(encoding && encoding !== 'identity');
}
function htmlResponse(response) {
	return /^text\/html/i.test(response.headers.get('content-type') || '');
}
function markdownOrTextResponse(response) {
	return /^text\/(?:markdown|plain)\b/i.test(response.headers.get('content-type') || '');
}
async function release(response) {
	try { if (response && response.body) await response.body.cancel(); } catch (_) {}
}

function withVaryAccept(response) {
	const vary = response.headers.get('vary') || '';
	if (/(?:^|,)\s*accept\s*(?:,|$)/i.test(vary)) return response;
	try {
		response.headers.append('Vary', 'Accept');
		return response;
	} catch (_) {
		const headers = new Headers(response.headers);
		headers.append('Vary', 'Accept');
		return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
	}
}

// Reads a page's start only through its second `<!-- RAPIER_SEO_END -->` and cancels the rest. The first marker must end
// within HEAD_WINDOW and the second within WINDOW. Returns exactly the bytes through the second marker, or null, and the
// answer depends only on the bytes, never on how they arrive in chunks (Barry, 28 Nov). Each chunk is cut to the room left
// in WINDOW before it is copied, so at most WINDOW bytes are held whatever the chunk sizes.
export async function readSeoPrefix(response) {
	if (!response.body) return null;
	const reader = response.body.getReader(), marker = endBytes, overlap = marker.length - 1;
	const chunks = [];
	let total = 0, carry = new Uint8Array(0), headAt = -1, bodyAt = -1;
	try {
		for (;;) {
			const {value, done} = await reader.read();
			if (value && value.length) {
				const owned = value.slice(0, Math.min(value.length, WINDOW - total));
				const carryAt = total - carry.length;
				if (headAt < 0) {
					const rel = findAcross(carry, owned, marker, 0);
					if (rel >= 0) headAt = carryAt + rel;
				}
				if (headAt >= 0 && bodyAt < 0) {
					const rel = findAcross(carry, owned, marker, headAt + marker.length - carryAt);
					if (rel >= 0) bodyAt = carryAt + rel;
				}
				chunks.push(owned);
				total += owned.length;
				carry = overlapTail(carry, owned, overlap);
			}
			// Each stop is decided by the bytes already held: the first marker ends past HEAD_WINDOW (or cannot end within
			// it), the second is found, the window is full, or the page ended.
			if (headAt >= 0 && headAt + marker.length > HEAD_WINDOW) return null;
			if (headAt < 0 && total >= HEAD_WINDOW) return null;
			if (bodyAt >= 0 || done || total >= WINDOW) break;
		}
	} finally {
		try { await reader.cancel(); } catch (_) {}
	}
	if (headAt < 0 || bodyAt < 0) return null;
	const length = bodyAt + marker.length;
	const out = new Uint8Array(length);
	let offset = 0;
	for (const chunk of chunks) {
		if (offset >= length) break;
		const take = Math.min(chunk.length, length - offset);
		out.set(take === chunk.length ? chunk : chunk.subarray(0, take), offset);
		offset += take;
	}
	return out;
}

// A guide is a small Markdown file at a fixed ASSETS path: read it as UTF-8 up to GUIDE_LIMIT bytes, or null (the door then
// answers from its HTML guide). A wrong asset packaged at that path is never read whole.
const GUIDE_LIMIT = 256 * 1024;
const guideDecoder = new TextDecoder('utf-8', {fatal: true});
export async function readGuideText(response, limit = GUIDE_LIMIT) {
	if (!response.body) return null;
	const reader = response.body.getReader(), chunks = [];
	let total = 0;
	try {
		for (;;) {
			const {value, done} = await reader.read();
			if (value && value.length) {
				if (total + value.length > limit) return null;
				chunks.push(value.slice());
				total += value.length;
			}
			if (done) break;
		}
	} finally {
		try { await reader.cancel(); } catch (_) {}
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
	try { return guideDecoder.decode(bytes); } catch (_) { return null; }
}

const MARKDOWN_HEADERS = Object.freeze({
	'content-type': 'text/markdown; charset=utf-8',
	'vary': 'Accept',
	'content-signal': CONTENT_SIGNALS,
	'cache-control': 'no-cache',
	'x-content-type-options': 'nosniff',
	'referrer-policy': 'no-referrer',
});

async function answerDoorMarkdown(url, path, method, env) {
	const door = SITE_PAGES[path];
	if (!door) return null;
	if (GUIDES[path]) {
		const docAsset = await env.ASSETS.fetch(new Request(new URL('/docs/' + GUIDES[path].file, url), {method: 'GET'}));
		if (docAsset.ok && !contentEncoded(docAsset) && markdownOrTextResponse(docAsset)) {
			const raw = await readGuideText(docAsset);
			const md = raw === null ? null : doorMarkdown(path, {guideText: raw});
			if (md) return new Response(method === 'HEAD' ? null : md, {status: 200, headers: MARKDOWN_HEADERS});
		} else {
			await release(docAsset);
		}
		const htmlAsset = await env.ASSETS.fetch(new Request(new URL(doorAssetPath(path), url), {method: 'GET', headers: {accept: 'text/html'}}));
		if (htmlAsset.ok && !contentEncoded(htmlAsset) && htmlResponse(htmlAsset)) {
			const prefix = await readSeoPrefix(htmlAsset);
			const sectionHtml = prefix ? publishedGuideHtml(prefix) : null;
			const md = sectionHtml ? doorMarkdown(path, {sectionHtml}) : null;
			if (md) return new Response(method === 'HEAD' ? null : md, {status: 200, headers: MARKDOWN_HEADERS});
		} else {
			await release(htmlAsset);
		}
		return null;
	}
	if (!door.h1) {
		for (const candidate of [doorAssetPath(path), PAGE]) {
			const htmlAsset = await env.ASSETS.fetch(new Request(new URL(candidate, url), {method: 'GET', headers: {accept: 'text/html'}}));
			if (!htmlAsset.ok || contentEncoded(htmlAsset) || !htmlResponse(htmlAsset)) {
				await release(htmlAsset);
				continue;
			}
			const prefix = await readSeoPrefix(htmlAsset);
			const sectionHtml = prefix ? extractDoorGuideHtml(prefix, path) : null;
			const md = sectionHtml ? doorMarkdown(path, {sectionHtml}) : null;
			if (md) return new Response(method === 'HEAD' ? null : md, {status: 200, headers: MARKDOWN_HEADERS});
		}
		return null;
	}
	const md = doorMarkdown(path);
	return md ? new Response(method === 'HEAD' ? null : md, {status: 200, headers: MARKDOWN_HEADERS}) : null;
}

const limitEncoder = new TextEncoder();
const SYNC_LIMIT_WORDS = 'too many tries. wait a minute and try again. your notes are safe here.';
const LIMIT_HEADERS = Object.freeze({
	'Content-Type': 'application/json; charset=utf-8',
	'Cache-Control': 'no-store',
	'X-Content-Type-Options': 'nosniff',
	'Referrer-Policy': 'no-referrer',
	'Retry-After': '60',
});

async function rateLimitKey(request, scope) {
	const ip = (request.headers.get('CF-Connecting-IP') || '').trim() || 'unknown';
	const digest = await crypto.subtle.digest('SHA-256', limitEncoder.encode('rapier-site-limit-v1\0' + scope + '\0' + ip));
	return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function checkSiteRateLimit(request, pathname, env) {
	let binding, scope, deniedBody, extraHeaders;
	if (pathname === '/api/sync/cloudflare' || pathname.startsWith('/api/sync/cloudflare/')) {
		binding = env?.SYNC_SETUP_CALLS;
		scope = 'sync-cloudflare';
		deniedBody = {error: {code: 'setup_limit', message: SYNC_LIMIT_WORDS}};
	} else if (pathname === '/api/github/oauth' || pathname.startsWith('/api/github/oauth/')) {
		binding = env?.GITHUB_OAUTH_CALLS;
		scope = 'github-oauth';
		deniedBody = {error: 'setup_limit', message: SYNC_LIMIT_WORDS};
		extraHeaders = {Pragma: 'no-cache'};
	} else if (pathname === '/api/feedback') {
		binding = env?.FEEDBACK_CALLS;
		scope = 'feedback';
		deniedBody = {error: 'rate limited'};
		extraHeaders = {'Access-Control-Allow-Origin': ORIGIN};
	} else if (pathname === '/api/pro' || pathname.startsWith('/api/pro/')) {
		const trimmed = pathname.replace(/\/+$/, '');
		const webhook = trimmed === '/api/pro/webhook';
		binding = webhook ? env?.WEBHOOK_CALLS : env?.RESTORE_CALLS;
		scope = webhook ? 'pro-webhook' : 'pro';
		deniedBody = {error: 'limited'};
	} else {
		return null;
	}
	if (typeof binding?.limit !== 'function') return null;
	const key = await rateLimitKey(request, scope);
	const {success} = await binding.limit({key});
	if (success === true) return null;
	return new Response(JSON.stringify(deniedBody), {status: 429, headers: {...LIMIT_HEADERS, ...extraHeaders}});
}

export default {
	async fetch(request, env, ctx) {
		const url = new URL(request.url);
		if (env && env.DOOR_TRACE) console.log('door-worker ' + url.pathname);
		const limited = await checkSiteRateLimit(request, url.pathname, env);
		if (limited) return limited;
		const setupResponse = await receiveCloudflareSetup(request, env);
		if (setupResponse) return setupResponse;
		const githubResponse = await receiveGitHubAuth(request, env);
		if (githubResponse) return githubResponse;
		const plain = () => env.ASSETS.fetch(request);
		if (url.pathname === '/api/feedback') return receiveFeedback(request,env,ctx);
		if (url.pathname === '/jxl/docs' || url.pathname.startsWith('/jxl/docs/')) return serveJxlDocs(request, env, ctx);
		const proResponse = await receivePro(request, env, ctx);
		if (proResponse) return proResponse;
		const sigResponse = await receiveSignatureLinks(request, env, ctx);
		if (sigResponse) return sigResponse;
		try {
			const method = request.method.toUpperCase();
			if (method !== 'GET' && method !== 'HEAD') return plain();
			const path = url.pathname.replace(/\/+$/, '');
			// The converter's tabs have their own addresses: each goes to /jxl with the tab's fragment, which opens it (jxl/door.js).
			const tab = /^\/jxl\/(animated|xr|glitch)$/.exec(path);
			if (tab) return Response.redirect(url.origin + '/jxl' + url.search + '#' + tab[1], 302);
			if (!SITE_PAGES[path]) return plain();
			// The routes of `_redirects`, kept: a trailing slash goes to the address without it.
			if (url.pathname !== path) return Response.redirect(url.origin + path + url.search, 308);
			if (prefersMarkdown(request.headers.get('accept'))) {
				const mdResponse = await answerDoorMarkdown(url, path, method, env);
				if (mdResponse) return mdResponse;
			}
			const assetPath = STANDALONE[path] ? '/' + STANDALONE[path].file : doorAssetPath(path);
			const published = await env.ASSETS.fetch(new Request(new URL(assetPath, url), request));
			// The door file is served as the asset layer gives it, compressed or not: only the page below is rewritten.
			if (published.status === 304 || published.status === 206 || (published.ok && htmlResponse(published)))
				return withVaryAccept(published);
			await release(published);
			if (!DOORS[path]) return plain();
			const asset = await env.ASSETS.fetch(new Request(new URL(PAGE, url), {method: method === 'HEAD' ? 'HEAD' : 'GET', headers: {accept: 'text/html'}}));
			if (!asset.ok || (method !== 'HEAD' && !asset.body) || contentEncoded(asset) || !htmlResponse(asset)) {
				await release(asset);
				return plain();
			}
			const headers = new Headers(asset.headers);
			// The bytes are not the asset's: its length and validator no longer describe them.
			headers.delete('content-length'); headers.delete('etag');
			if (!/(?:^|,)\s*accept\s*(?:,|$)/i.test(headers.get('vary') || '')) headers.append('Vary', 'Accept');
			if (method === 'HEAD') {
				await release(asset);
				return new Response(null, {status: 200, headers});
			}
			return new Response(doorStream(asset.body, path), {status: 200, headers});
		} catch (_) { return plain(); }
	},
	async scheduled(_controller, env, ctx) {
		const task = pruneExpiredSignatureLinks(env);
		if (typeof ctx?.waitUntil === 'function') ctx.waitUntil(task);
		else await task;
	},
};
