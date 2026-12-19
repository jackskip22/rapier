#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {VERSION} from '../version.mjs';
import {SKILLS, DIRECTORY_SKILLS, DIRECTORY_KEYWORDS_OUT, directoryRewrite, checkDirectoryPlugin, directoryProblems, minimizeClaudePlugin, stageSkills, checkInstalledPlugin, currentPluginTarget, requiredCurrentPluginTarget, readStagedSkills} from './plugin-package.mjs';
import {checkPublicTree} from './public-package-boundary.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = resolve(repo, process.argv.slice(2).find(arg => !arg.startsWith('--')) || 'dist/plugin-repo');
const openai = process.argv.includes('--openai');
const full = process.argv.includes('--full');
const directory = process.argv.includes('--directory');
if (directory && (openai || full)) throw new Error('--directory is the Claude directory build alone');
const endpointArg = process.argv.find(arg => arg.startsWith('--current-endpoint='))?.slice('--current-endpoint='.length);
const versionArg = process.argv.find(arg => arg.startsWith('--current-package-version='))?.slice('--current-package-version='.length);
if (openai && (endpointArg !== undefined || versionArg !== undefined)) throw new Error('Current endpoint overrides do not apply to the OpenAI review package');
const target = openai ? currentPluginTarget(repo) : requiredCurrentPluginTarget(repo, {endpoint: endpointArg, packageVersion: versionArg});
const {endpoint, packageVersion} = target;
const readerKb = await stat(join(repo, 'rapier-reader.html')).then(info => Math.round(info.size / 10000) * 10, () => 0);
const helpers = openai ? 'carried' : 'published';
const skillsFrom = process.argv.find(arg => arg.startsWith('--skills-from='))?.slice('--skills-from='.length);

await rm(out, {recursive: true, force: true});
await mkdir(join(out, '.claude-plugin'), {recursive: true});
await cp(join(repo, 'LICENSE'), join(out, 'LICENSE'));
const sourcePlugin = JSON.parse(await readFile(join(repo, '.claude-plugin/plugin.json'), 'utf8'));
const sourceMcp = JSON.parse(await readFile(join(repo, '.mcp.json'), 'utf8'));
sourceMcp.mcpServers.rapier.url = endpoint;
let identity;
if (skillsFrom) {
	const source = resolve(repo, skillsFrom);
	identity = readStagedSkills(repo, source, {...target, helpers});
	await cp(join(source, 'skills'), join(out, 'skills'), {recursive: true});
	await cp(join(source, 'SKILLS.json'), join(out, 'SKILLS.json'));
} else identity = stageSkills(repo, out, endpoint, VERSION, {packageVersion, helpers});
const plugin = {...sourcePlugin, version: openai ? identity.release : identity.snapshotId};
if (openai) {
	delete plugin.displayName;
	plugin.$schema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
	plugin.description = 'Write, draw and revise the same Markdown document with your assistant. The assistant edits live, beside you or while you are away. See its presence and changes, tap a change to see the before, and undo recorded work while keeping later independent edits. Create drafts, plans and illustrated guides you can edit by hand, revisit and keep. Move diagram shapes, paint, comment and deliberately compare versions. Export exact Markdown, an offline editor or plain text. Word, PDF and rendered-page exports need an open editor. Downloaded files are yours. Rapier keeps no copy of your documents: the connector only passes your work between you and the assistant. No Rapier account is needed. End assistant access from the editor.';
	plugin.extensions = {'com.openai': {interface: {displayName: 'Rapier', shortDescription: 'Write, draw, edit together', longDescription: plugin.description,
		developerName: sourcePlugin.author.name, category: 'Productivity', capabilities: ['Read', 'Write'],
		websiteURL: sourcePlugin.homepage, supportURL: 'https://mcp.rapier.website/privacy.html', privacyPolicyURL: 'https://mcp.rapier.website/privacy.html', termsOfServiceURL: 'https://mcp.rapier.website/privacy.html',
		composerIcon: './assets/icon-64.png', logo: './assets/icon-512.png', defaultPrompt: [
			'Create an editable garden plan in Rapier with a diagram I can rearrange, and keep it as one Markdown file.',
			'Open my draft in Rapier, revise the introduction, and show me what changed so I can see the before or undo it.',
			'Create an illustrated guide in Rapier that we can keep revising together, then give me the offline editor with it.']}}};
	await mkdir(join(out, 'assets'), {recursive: true});
	for (const file of ['icon-64.png', 'icon-512.png']) await cp(join(repo, file), join(out, 'assets', file));
	await writeFile(join(out, 'plugin.json'), JSON.stringify(plugin, null, 2) + '\n');
	await writeFile(join(out, 'mcp.json'), JSON.stringify({$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {rapier: {type: 'streamable-http', url: endpoint}}}, null, 2) + '\n');
	await rm(join(out, '.claude-plugin'), {recursive: true});
} else {
	await cp(join(repo, 'icon-512.png'), join(out, 'icon-512.png'));
	await writeFile(join(out, '.claude-plugin/plugin.json'), JSON.stringify({...plugin, skills: (directory ? DIRECTORY_SKILLS : SKILLS).map(skill => './skills/' + skill), ...(directory ? {keywords: plugin.keywords.filter(word => !DIRECTORY_KEYWORDS_OUT.includes(word))} : {}), icon: './icon-512.png', privacyPolicyUrl: 'https://mcp.rapier.website/privacy.html'}, null, 2) + '\n');
	await writeFile(join(out, '.mcp.json'), JSON.stringify(sourceMcp, null, 2) + '\n');
}
const claudeReadme = (await readFile(join(repo, 'tools/claude-plugin-readme.md'), 'utf8')) + `
## Install

Add the plugin, open its **Connectors** tab, and add or connect **Rapier** at \`${endpoint}\`. ${directory ? 'Rapier needs no account.' : 'No Rapier account or login is needed.'} The skills alone do not connect the tools.

Command line: \`claude plugin marketplace add jackskip22/rapier-plugins && claude plugin install rapier@rapier\`

Open the returned editor link and keep it visible while painting. If a pairing code appears, give it to Claude and approve it in that browser.

[Privacy and terms](https://mcp.rapier.website/privacy.html)
`;
const claudeIntroduction = `Rapier is a Markdown editor for writing, drawing and painting with your AI assistant. Edit the page yourself, add editable diagrams and illustrations, and keep your work as portable Markdown.

Work together on plans, notes, drafts and visual explanations. Read exact source, make focused revision-checked edits, compare proposed text and undo recorded work while keeping later independent edits. Download Markdown or plain text, or create an editable offline HTML file through supported export tools or the published helper packages. Running them requires Node and npm. An MCP connection alone does not provide a shell.

Painting needs an open full editor. Water requires WebGPU. Word, PDF and rendered-page exports depend on the available editor or renderer. A successful tool call does not by itself prove that the inline editor appeared. Connected Notes require a configured store.

Rapier accesses only the document or configured store you share. It cannot search unshared device files, send email or make purchases. Rapier keeps no copy of a document. Download a copy to keep it. The four skills name the published offline helper packages.

## Try it together

- “Write my blog post in Rapier with the images embedded so I can keep editing it, then export it as HTML.”
- “Make a Mermaid diagram of how our company’s data flows, put our report underneath for me to check, then give me a PDF to print for the meeting.”
- “Make my document more concise and better structured, and show me each change so I can compare it and undo any one of them.”
- “Draw a flowchart of our new plan with boxes I can move around.”
- “Paint the first layer of a watercolor garden, then we’ll take turns.”
- “Turn this Markdown report into a Rapier HTML file my friend can read and edit offline, with no Markdown app installed.”

Open the returned editor link and keep it visible while painting. A queued painting is not finished: Claude checks
that it committed before handing you the brush. If Water needs WebGPU your browser lacks, open the link in one that has it.
Later marks on the same paint surface can make an undo conflict. Rapier reports it rather than discarding your work.
Live collaboration needs an internet connection. Downloaded files remain yours to edit offline.

An export link works while the document is open. Download a file to keep a copy.

`;
await writeFile(join(out, 'README.md'), !openai ? claudeReadme : `# ${openai ? 'Markdown Editor & Art - Rapier, the OpenAI plugin' : 'Rapier - Markdown Editor & Art: Claude plugin'}

${openai ? `[Rapier](https://rapier.website) is a fast Markdown editor for notes, diagrams, drawing and watercolor painting
in one HTML file. Runs on Android, Web, Windows and Linux. Phone-first, offline, with no account. Collaborate with AI
agents over MCP and WebMCP. Add plain-file sync to your own cloud storage, embed the editor, or use
the lightweight reader${readerKb ? ', about ' + readerKb + ' kB' : ''}.

**A shared editor.** Through the MCP door (\`${endpoint}\`, no account or key) the assistant opens a workspace with
\`open\`, reads a document by structure and changes only the passage or drawing object it inspected.
The assistant edits live, beside you or while you are away. Rapier shows its presence and changes. Tap a change
to see the before, and undo recorded work while keeping later independent edits. Your typing comes first. The assistant can
deliberately show a diff with \`show {target:"comparison"}\`. Diagrams are drawn from a recipe: the assistant names the boxes and arrows, Rapier places and routes them,
and you move them by hand. Painting needs an open full editor. Water needs WebGPU. The assistant checks
that the material committed before handing it over, and reports conflicts when later painting prevents an undo.

**An offline file.** \`npx rapier-html@${identity.packages['rapier-html']} notes.md\` writes one HTML file containing the editor and the
document. Open it in any browser to edit, draw, paint and save. \`npx rapier-html@${identity.packages['rapier-html']} revised.md --compare original.md\`
opens the edited document with its before for comparison. An optional one-use Send back address returns your
edited copy to the assistant.

**Every format.** The door exports exact Markdown, the offline editor and plain text. Word, PDF and rendered-page
exports need an open editor. Check the actual delivery receipt. A rendered page
is a file. An export link works while the document is open, and Rapier keeps no copy of the document.
Download the file to keep a copy. Notes use the store you configured.

Comment threads attach to passages, pictures and drawing objects and travel in the Markdown. An explicit Ask action
sends a request. Ordinary comments remain document content. Visual inspection returns the current rendered region
when an editor is open. Exact source reads identify the passage or object the assistant changes.

${openai ? 'In ChatGPT, open Markdown/text attachments through the file entrypoint, save supported writable files against their host revision, or keep a new library copy. The sidebar home offers New, Open and previously opened files. A workspace save and a file save have distinct receipts.\n\n' : ''}Self-contained Markdown extends CommonMark: pictures, layout, color, page breaks and editable SVG drawings travel
inside one \`.md\` file every Markdown app can read.

` : claudeIntroduction}## The four skills

| Skill | Use it when |
|---|---|
| \`rapier-html\` | the person wants a document they can keep editing, or a page showing a deliberate diff |
| \`rapier-agent-door\` | an explanation, plan, creative sketch or revision benefits from working on the same editable page |
| \`rapier-markdown\` | a portable Markdown document needs pictures, layout or source-preserving delivery |
| \`embed-rapier\` | a site or app wants the reader or the editor inside it, with its own storage |

## Install

${openai ? 'Install this portable package from its marketplace. For public submission, upload the complete package as one ZIP, including its MCP declaration and all four skill folders. Use the existing plugin entry for an update.' : `**Claude chat and Cowork:** add the plugin, open its **Connectors** tab, and add or connect **Rapier** at
\`${endpoint}\`. No Rapier account or login is needed. Installing the skills alone does not connect the tools.

**Claude Code:** \`claude plugin marketplace add jackskip22/rapier-plugins && claude plugin install rapier@rapier\`

Start with the painting prompt above, or ask for a document or diagram. Open the returned editor link.
If a browser pairing code appears, give it to Claude and approve the connection in that browser.
The assistant creates a workspace with \`open\` and checks \`read {state:true}\` for editor presence.
If the host supplies no editor, it can deliver an offline editable file through an available file/code surface,
or the Markdown source in chat. A successful workspace call alone does not confirm that an editor opened.
If Rapier tools are unavailable, check the plugin's connector connection before retrying.`}

Each skill carries its own references and helpers. The \`rapier-html\` npm package supplies the editor for \`npx\`.
\`SKILLS.json\` records the staged package versions. Node 22 and npm depend on the host. An MCP connection does not
promise a shell.

## ${openai ? 'Snapshot and submission' : 'Snapshot'}

\`SKILLS.json\` names this skill snapshot, its file digest and the worker source digest it was staged with. The worker's
\`serverInfo.version\` is \`<release>+worker.<id>\` when Cloudflare supplies its version metadata, otherwise the release
alone. Read it through MCP or \`/health\`. The source digest is build identity, not proof of a deployment. ${openai ? `Record the version beside the submitted snapshot. OpenAI checks hosted MCP changes separately from the uploaded package. Package metadata and bundled skill changes need a
new reviewed ZIP. After a server update, refresh a private custom connection in ChatGPT Plugins, verify its
advertised tools, then start a new conversation. For a published plugin, use the existing MCP entry's Rescan action
and check tool availability. Deploying the server alone does not establish approval. Rules:
[portable package](https://developers.openai.com/plugins/build/plugins), [skills](https://developers.openai.com/plugins/build/skills),
[submission](https://developers.openai.com/plugins/deploy/submission), [MCP review](https://developers.openai.com/plugins/deploy/app-review).` : ''}

## What it sends

The skills are instructions and helpers for the host's file and tool environment. The declared package command
downloads its pinned package from npm when needed. The connector passes the document you share between you and the assistant through the door,
which keeps nothing. No account, no telemetry. The person ends the
assistant's access from the editor at any moment. In full: [PRIVACY.md](PRIVACY.md).
`);
if (openai || full) {
	const ui = await readFile(join(repo, 'editor/ui.html'), 'utf8');
	const sheet = /<div class="licenses-app privacy-words">([\s\S]*?)<\/div>/.exec(ui)?.[1];
	if (!sheet) throw new Error('refused: editor/ui.html has no privacy sheet');
	const text = s => s.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
	const lines = ['# Privacy and terms', ''];
	for (const m of sheet.matchAll(/<(h3|p)[^>]*>([\s\S]*?)<\/\1>/g)) lines.push(m[1] === 'h3' ? '## ' + text(m[2]) : text(m[2]), '');
	lines.push('The same words are the page\'s own privacy sheet, at [mcp.rapier.website/privacy.html](https://mcp.rapier.website/privacy.html).', '');
	await writeFile(join(out, 'PRIVACY.md'), lines.join('\n'));
}
if (!openai && !directory) {
	const market = JSON.parse(await readFile(join(repo, '.claude-plugin/marketplace.json'), 'utf8'));
	market.plugins = market.plugins.map(entry => entry.name === 'rapier' ? {...entry, source: '.'} : entry);
	await writeFile(join(out, '.claude-plugin/marketplace.json'), JSON.stringify(market, null, 2) + '\n');
}
const installed = checkInstalledPlugin(out, openai ? 'openai' : 'claude');
if (installed.problems.length) throw new Error('refused: ' + installed.problems.join('; '));
if (!openai) {
	if (!full) minimizeClaudePlugin(out);
	if (directory) directoryRewrite(out);
	if (directory) {
		const file = join(out, '.claude-plugin/plugin.json'), manifest = JSON.parse(await readFile(file, 'utf8'));
		await writeFile(file, JSON.stringify({...manifest, version: packageVersion ?? identity.release}, null, 2) + '\n');
	}
	const refused = full ? directoryProblems(out) : directory ? checkDirectoryPlugin(out).problems : checkInstalledPlugin(out, 'claude').problems;
	if (refused.length) throw new Error('refused: ' + refused.join('; '));
}
checkPublicTree(out);
const count = execFileSync('find', [out, '-type', 'f'], {encoding: 'utf8'}).trim().split('\n').length;
console.log(JSON.stringify({out, files: count, skills: installed.skills, snapshotId: identity.snapshotId}));
