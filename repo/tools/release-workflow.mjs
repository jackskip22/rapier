// SPDX-License-Identifier: AGPL-3.0-only
import {notesShell} from './release-notes.mjs';
export const RELEASE_WORKFLOW_PATH = '.github/workflows/release.yml';
export function releaseWorkflow(npmWorkflowName = 'Publish') {
	return `name: Release
on:
  workflow_run:
    workflows: [${npmWorkflowName}]
    types: [completed]
    branches: [main]
  workflow_dispatch:
permissions:
  contents: write
concurrency:
  group: release
  cancel-in-progress: false
jobs:
  release:
    if: github.event_name == 'workflow_dispatch' || github.event.workflow_run.conclusion == 'success'
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ github.token }}
      SHA: \${{ github.event.workflow_run.head_sha || github.sha }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          ref: \${{ github.event.workflow_run.head_sha || github.sha }}
          fetch-depth: 0
      - name: tag v<version> at its release commit and a GitHub Release with the notes it carries, once the registry has it
        run: |
          set -eu
          name=$(node -p "require('./package.json').name")
          version=$(node -p "require('./package.json').version")
          tag="v$version"
          if gh release view "$tag" >/dev/null 2>&1; then
            echo "$tag is already released" | tee -a "$GITHUB_STEP_SUMMARY"; exit 0
          fi
          # A version just published can take minutes to appear on the registry: wait for it, up to 40 minutes (npm's scan held rapier-jxl 8.3.0 about 25).
          for try in $(seq 1 80); do [ -n "$(npm view "$name@$version" version 2>/dev/null)" ] && break; [ "$try" = 80 ] || sleep 30; done
          if [ -z "$(npm view "$name@$version" version 2>/dev/null)" ]; then
            echo "$name@$version is not on the registry after 40 minutes: no release" >&2; exit 1
          fi
          notes_file="$RUNNER_TEMP/notes.md"
${notesShell('          ')}
          # The run's token may push a tag but may not ask the API to create one (HTTP 403): tag with git, then release that tag.
          if ! git ls-remote --exit-code --tags origin "refs/tags/$tag" >/dev/null 2>&1; then
            git tag "$tag" "$release"
            git push origin "refs/tags/$tag"
          fi
          gh release create "$tag" --verify-tag --title "$version" --notes-file "$notes_file"
          echo "released $tag" | tee -a "$GITHUB_STEP_SUMMARY"
`;
}
