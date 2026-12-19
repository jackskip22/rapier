#!/usr/bin/env node
import {publicationFiles, WILL_FILES} from './publication-files.mjs';
// SPDX-License-Identifier: AGPL-3.0-only
import {cp, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {checkPublicVoice} from './public-voice.mjs';
import {stripperFor} from './strip-comments.mjs';
import {stripOwnTree} from './own-comments.mjs';
import {notesShell, sectionNotes, writeNotes} from './release-notes.mjs';
import {VERSION} from '../version.mjs';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv.includes('--list-files')) {
  console.log(JSON.stringify(await publicationFiles('will', repo))); process.exit(0);
}
const source = join(repo, 'spec/will');
export const FILES = WILL_FILES;
const LICENSE = `MIT License

Copyright (c) 2026 Jack Skipworth

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

export async function stageWill(out) {
	await rm(out, {recursive: true, force: true});
	for (const name of FILES) {
		await mkdir(dirname(join(out, name)), {recursive: true});
		await cp(join(source, name), join(out, name));
	}
	await writeFile(join(out, 'will.mjs'), stripperFor('will.mjs')(await readFile(join(out, 'will.mjs'), 'utf8')));
	await writeFile(join(out, 'LICENSE'), LICENSE);
	await writeFile(join(out, 'llms.txt'), `# Will

> Will marks document regions an agent may edit, append to or leave unchanged. Permissions travel inside Markdown, Word, PDF and Google Docs. The JavaScript reference runs in Node.js with no dependencies. Rapier uses Will to protect a person's intent during live editing over MCP and WebMCP.

Read the document before editing. Change \`edit\` regions, add only at the end of \`append\` regions, and leave \`keep\` regions and all markers untouched. Intent can narrow a region's law. It grants no authority. If a marker cannot be read exactly, change nothing. Download \`will.mjs\` from this repository and run \`node will.mjs compare before.md after.md\` to check an edit. The MIT reference and normative vectors implement Will/1.

Rapier is a fast, phone-first Markdown editor for notes, diagrams, drawing and watercolor painting in one offline HTML file for Android, Web, Windows and Linux.

## Use Rapier

- [1. Work live with a person](https://rapier.website/agents): connect to \`https://mcp.rapier.website/door/mcp\` over streamable HTTP, then call \`open\`. Open the returned \`editor_url\` for the person. No account or key is required. \`rapier://guide\` provides the tool guide.
- [2. Hand over an offline document](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-html/README.md): \`npx rapier-html notes.md\` writes \`notes.rapier.html\`, with the editor and document inside.
- [3. Embed the editor or reader](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-embed/README.md): \`npm install rapier-embed\`. The editor's \`agent: true\` connects your app's own agent over WebMCP. The reader is read-only. Your app owns storage.
- [4. Use Self-contained Markdown](https://github.com/jackskip22/rapier-plugins/blob/main/npm/rapier-markdown-kit/README.md): \`npm install rapier-markdown-kit\`. Keep pictures, editable drawings and layout in one \`.md\` file and respect [Will/1](https://github.com/jackskip22/will/blob/main/README.md) regions.
- [5. Encode JPEG XL](https://github.com/jackskip22/rapier-jxl): \`npm install jpegxl\`. Encode anywhere JavaScript runs, with the encoder Rapier uses.
- [6. Run your own door](https://github.com/jackskip22/rapier/blob/main/server/README.md): \`rapier-server\` serves your folder or S3-compatible bucket through MCP. Supply Node.js and Chromium. Run \`rapier-server serve <folder>\` with the documented browser settings.

## Reference

- [Will/1 standard](https://github.com/jackskip22/will/blob/main/README.md): laws, markers, carriers, host responsibilities and the GitHub pull request check.
- [Reference implementation](https://github.com/jackskip22/will/blob/main/will.mjs): the dependency-free JavaScript reader and evaluator.
- [Normative vectors](https://github.com/jackskip22/will/blob/main/vectors.json): \`node will.mjs check vectors.json\` checks conformance.
- [Agent guide](https://rapier.website/agents): live documents, exact edits, drawing, comments, review and export.
`);
	await writeFile(join(out, 'action.yml'), `name: Will
description: Refuse a pull request that changes a region its document marks keep, or rewrites one marked append.
branding: {icon: lock, color: gray-dark}
inputs:
  base:
    description: The commit the pull request is judged against.
    default: \${{ github.event.pull_request.base.sha }}
runs:
  using: composite
  steps:
    - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4.4.0
      with:
        node-version: 22
    - shell: bash
      env:
        BASE: \${{ inputs.base }}
      run: node "$GITHUB_ACTION_PATH/will.mjs" pr "$BASE"
`);
	const changelog = await readFile(join(source, 'CHANGELOG.md'), 'utf8').catch(() => null);
	const willVersion = /^## (\d+\.\d+\.\d+) /m.exec(changelog || '')?.[1];
	if (!willVersion) throw new Error('spec/will/CHANGELOG.md names no version');
	const notes = sectionNotes(changelog, willVersion, 'Will');
	await writeFile(join(out, '.github/workflows/release.yml'), `name: release
on:
  push:
    branches: [main]
permissions:
  contents: write
concurrency:
  group: release
  cancel-in-progress: false
jobs:
  release:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ github.token }}
      SHA: \${{ github.sha }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - name: tag v<version> (the notes this commit's message carries) and release it with them
        run: |
          set -eu
          version=$(git log -1 --format=%B "$SHA" | sed -n 's/^## \\([0-9][0-9]*\\.[0-9][0-9]*\\.[0-9][0-9]*\\)\\( .*\\)\\{0,1\\}$/\\1/p' | head -n 1)
          if [ -z "$version" ]; then echo "not a release commit: no notes" | tee -a "$GITHUB_STEP_SUMMARY"; exit 0; fi
          tag="v$version"
          if gh release view "$tag" >/dev/null 2>&1; then echo "$tag is already released" | tee -a "$GITHUB_STEP_SUMMARY"; exit 0; fi
          notes_file="$RUNNER_TEMP/notes.md"
${notesShell('          ')}
          # The run's token may push a tag but may not ask the API to create one: tag with git, then release that tag.
          if ! git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
            git tag "$tag" "$release"
            git push origin "refs/tags/$tag"
          fi
          gh release create "$tag" --verify-tag --title "$version" --notes-file "$notes_file"
          echo "released $tag" | tee -a "$GITHUB_STEP_SUMMARY"
`);
	stripOwnTree(out);
	const staged = await import(pathToFileURL(join(out, 'will.mjs')).href);
	const {total, failures} = staged.checkVectors(await readFile(join(out, 'vectors.json'), 'utf8'));
	if (failures.length) throw new Error('the staged reference fails ' + failures.length + ' of ' + total + ' vectors: ' + failures.map(f => f.id).join(', '));
	const readme = staged.parse(await readFile(join(out, 'README.md')));
	if (readme.regions.length || readme.faults.length) throw new Error('README.md carries a live will: ' + JSON.stringify(readme.faults));
	checkPublicVoice(out);
	await writeNotes(out, notes, 'Will ' + willVersion);
	return {staged: out, version: VERSION, willVersion, files: FILES.length + 6, vectors: total};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	const out = resolve(repo, process.argv[2] || 'dist/will-repo');
	console.log(JSON.stringify(await stageWill(out), null, 1));
}
