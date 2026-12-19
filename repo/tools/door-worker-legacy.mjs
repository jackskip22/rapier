// SPDX-License-Identifier: AGPL-3.0-only
const ORIGIN = 'https://rapier.website';
const PAGE = '/rapier.html';
const BEGIN = '<!-- RAPIER_SEO_BEGIN -->';
const END = '<!-- RAPIER_SEO_END -->';
const HEAD_WINDOW = 65536;
const WINDOW = 1024 * 1024;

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

const encoder = new TextEncoder(), decoder = new TextDecoder('utf-8', {fatal: true});
const beginBytes = encoder.encode(BEGIN), endBytes = encoder.encode(END);
const attribute = value => String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const text = value => String(value).replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const jsonInScript = value => JSON.stringify(value).replace(/</g, '\\u003c');

function indexOf(bytes, needle, from = 0) {
	outer: for (let at = from; at <= bytes.length - needle.length; at++) {
		for (let i = 0; i < needle.length; i++) if (bytes[at + i] !== needle[i]) continue outer;
		return at;
	}
	return -1;
}

export function doorHead(head, path) {
	const door = DOORS[path];
	if (!door) return null;
	const title = /<title>([^<]*)<\/title>/.exec(head);
	const description = /<meta name="description" content="([^"]*)">/.exec(head);
	const canonical = /<link rel="canonical" href="([^"]*)">/.exec(head);
	const graph = /<script type="application\/ld\+json">[\s\S]*?<\/script>/.exec(head);
	if (!title || !description || !canonical || !graph || !head.includes(BEGIN) || !head.endsWith(END)) return null;
	const url = ORIGIN + path;
	const set = (text, pattern, replacement) => {
		if (!pattern.test(text)) throw new Error('head tag missing: ' + pattern);
		return text.replace(pattern, () => replacement);
	};
	let out = head;
	out = set(out, /<title>[^<]*<\/title>/, '<title>' + attribute(door.title) + '</title>');
	out = set(out, /<meta name="description" content="[^"]*">/, '<meta name="description" content="' + attribute(door.description) + '">');
	out = set(out, /<link rel="canonical" href="[^"]*">/, '<link rel="canonical" href="' + url + '">');
	out = set(out, /<meta property="og:title" content="[^"]*">/, '<meta property="og:title" content="' + attribute(door.title) + '">');
	out = set(out, /<meta property="og:description" content="[^"]*">/, '<meta property="og:description" content="' + attribute(door.description) + '">');
	out = set(out, /<meta property="og:url" content="[^"]*">/, '<meta property="og:url" content="' + url + '">');
	out = set(out, /<meta name="twitter:title" content="[^"]*">/, '<meta name="twitter:title" content="' + attribute(door.title) + '">');
	out = set(out, /<meta name="twitter:description" content="[^"]*">/, '<meta name="twitter:description" content="' + attribute(door.description) + '">');
	if (door.image) {
		out = set(out, /<meta property="og:image" content="[^"]*">/, '<meta property="og:image" content="' + ORIGIN + '/' + door.image + '">');
		out = set(out, /<meta property="og:image:alt" content="[^"]*">/, '<meta property="og:image:alt" content="' + attribute(door.imageAlt) + '">');
		out = set(out, /<meta property="og:image:width" content="[^"]*">/, '<meta property="og:image:width" content="' + door.imageSize[0] + '">');
		out = set(out, /<meta property="og:image:height" content="[^"]*">/, '<meta property="og:image:height" content="' + door.imageSize[1] + '">');
		out = set(out, /<meta name="twitter:image" content="[^"]*">/, '<meta name="twitter:image" content="' + ORIGIN + '/' + door.image + '">');
	}
	const data = {'@context': 'https://schema.org', '@graph': [
		{'@type': 'WebPage', '@id': url + '#webpage', url, name: door.title, description: door.description, inLanguage: 'en',
			isPartOf: {'@id': ORIGIN + '/#website'}, breadcrumb: {'@id': url + '#breadcrumb'},
			...(door.image ? {primaryImageOfPage: {'@id': url + '#image'}} : {})},
		{'@type': 'BreadcrumbList', '@id': url + '#breadcrumb', itemListElement: [
			{'@type': 'ListItem', position: 1, name: 'Rapier', item: ORIGIN + '/'},
			{'@type': 'ListItem', position: 2, name: door.name, item: url}]},
		...(door.image ? [{'@type': 'ImageObject', '@id': url + '#image', url: ORIGIN + '/' + (door.picture || door.image),
			caption: door.picture ? door.pictureCaption : door.imageAlt}] : []),
		...(door.h1 ? [{'@type': 'WebApplication', '@id': url + '#application', name: door.h1, url, description: door.description,
			applicationCategory: /^\/(?:draw|paint|watercolor)$/.test(path) ? 'DesignApplication' : 'UtilitiesApplication',
			operatingSystem: 'Web', browserRequirements: 'Requires JavaScript', isAccessibleForFree: true,
			offers: {'@type': 'Offer', price: '0', priceCurrency: 'USD'}, isPartOf: {'@id': ORIGIN + '/#website'},
			...(door.features ? {featureList: door.features} : {}),
			...(door.encoder ? {isBasedOn: {'@id': url + '#encoder'}} : {})}] : []),
		...(door.encoder ? [{'@type': 'SoftwareSourceCode', '@id': url + '#encoder', name: door.encoder.name, codeRepository: door.encoder.repository, url: door.encoder.package,
			programmingLanguage: 'JavaScript', license: 'https://opensource.org/license/mit'}] : [])]};
	out = out.replace(graph[0], () => '<script type="application/ld+json">' + jsonInScript(data) + '</script>');
	const home = {title: text(title[1]), description: text(description[1]), canonical: text(canonical[1])};
	return out.slice(0, out.length - END.length) + '<script type="application/json" id="rapier-home-head">' + jsonInScript(home) + '</script>\n' + END;
}

function doorGuide(body, path) {
	const name = 'RAPIER_DOOR_' + path.slice(1).toUpperCase();
	const begin = '<!-- ' + name + '_BEGIN -->', end = '<!-- ' + name + '_END -->';
	const start = body.indexOf(begin), close = body.indexOf(end, start + begin.length);
	if (start < 0 || close < 0 || body.indexOf(begin, start + begin.length) >= 0 || body.indexOf(end, close + end.length) >= 0) return null;
	const template = body.slice(start + begin.length, close).trim();
	return /^<template>\s*(<section id="rapier-seo">[\s\S]*<\/section>)\s*<\/template>$/.exec(template)?.[1] ?? null;
}

export function doorPage(bytes, path) {
	if (!DOORS[path]) return bytes;
	const end = indexOf(bytes, endBytes), cut = end + endBytes.length;
	if (end < 0 || cut > HEAD_WINDOW) return bytes;
	const bodyAt = indexOf(bytes, beginBytes, cut), bodyEnd = indexOf(bytes, endBytes, bodyAt + beginBytes.length);
	const tailAt = bodyEnd + endBytes.length;
	if (bodyAt < 0 || bodyEnd < 0 || tailAt > WINDOW) return bytes;
	try {
		const head = doorHead(decoder.decode(bytes.subarray(0, cut)), path);
		const guide = doorGuide(decoder.decode(bytes.subarray(bodyAt + beginBytes.length, bodyEnd)), path);
		if (head === null || guide === null) return bytes;
		const next = encoder.encode(head), body = encoder.encode(BEGIN + '\n' + guide + '\n' + END);
		const middle = bytes.subarray(cut, bodyAt);
		const out = new Uint8Array(next.length + middle.length + body.length + bytes.length - tailAt);
		out.set(next); out.set(middle, next.length); out.set(body, next.length + middle.length);
		out.set(bytes.subarray(tailAt), next.length + middle.length + body.length);
		return out;
	} catch (_) { return bytes; }
}

function doorStream(source, path) {
	const reader = source.getReader(), marker = endBytes;
	let held = new Uint8Array(0), passing = false;
	const join = (a, b) => { const out = new Uint8Array(a.length + b.length); out.set(a, 0); out.set(b, a.length); return out; };
	return new ReadableStream({
		async pull(controller) {
			try {
				if (passing) {
					const {value, done} = await reader.read();
					if (done) controller.close(); else controller.enqueue(value);
					return;
				}
				for (;;) {
					const {value, done} = await reader.read();
					if (value) held = join(held, value);
					const headAt = indexOf(held, marker);
					const at = headAt < 0 ? -1 : indexOf(held, marker, headAt + marker.length);
					if (at >= 0 || done || held.length > WINDOW || (headAt >= 0 && headAt + marker.length > HEAD_WINDOW) || (headAt < 0 && held.length > HEAD_WINDOW)) {
						passing = true;
						const changed = at >= 0 && at + marker.length <= WINDOW ? doorPage(held, path) : held;
						if (changed.length) controller.enqueue(changed);
						held = new Uint8Array(0);
						if (done) controller.close();
						return;
					}
				}
			} catch (error) { controller.error(error); }
		},
		cancel(reason) { return reader.cancel(reason); },
	});
}

export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		const plain = () => env.ASSETS.fetch(request);
		try {
			const method = request.method.toUpperCase();
			if (method !== 'GET' && method !== 'HEAD') return plain();
			const path = url.pathname.replace(/\/+$/, '');
			if (!DOORS[path]) return plain();
			if (url.pathname !== path) return Response.redirect(url.origin + path + url.search, 308);
			const asset = await env.ASSETS.fetch(new Request(new URL(PAGE, url), {method: 'GET', headers: {accept: 'text/html'}}));
			const encoding = asset.headers.get('content-encoding');
			if (!asset.ok || !asset.body || (encoding && encoding !== 'identity') || !/^text\/html/i.test(asset.headers.get('content-type') || '')) return plain();
			const headers = new Headers(asset.headers);
			headers.delete('content-length'); headers.delete('etag');
			return new Response(method === 'HEAD' ? null : doorStream(asset.body, path), {status: 200, headers});
		} catch (_) { return plain(); }
	},
};
