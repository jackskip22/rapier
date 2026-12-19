// SPDX-License-Identifier: AGPL-3.0-only
import {execFileSync} from 'node:child_process';

function assertNoJpegaGitPathOverride() {
  const redirected = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_PREFIX']
    .find(name => process.env[name] !== undefined);
  if (redirected) throw new Error('Uncontrolled Git path override: ' + redirected);
}

export function assertJpegaCleanCheckout(directory) {
  assertNoJpegaGitPathOverride();
  let changes;
  try {
    changes = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=no'], {
      cwd: directory, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new Error('Cannot verify the tracked checkout is clean: ' + (error.stderr?.toString() || error.message));
  }
  if (changes.trim()) {
    throw new Error('Tracked checkout is dirty; HEAD does not identify build inputs:\n' + changes.trimEnd());
  }
  let untracked;
  try {
    untracked = execFileSync('git', ['ls-files', '--others', '-z', '--',
      'images/jxl', 'tools', 'agent/vendor'], {
      cwd: directory, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new Error('Cannot verify untracked build sources: ' + (error.stderr?.toString() || error.message));
  }
  const sources = untracked.split('\0').filter(path => /\.(?:mjs|js|cjs|ts|tsx|jsx|wat|wasm|json)$/i.test(path));
  if (sources.length)
    throw new Error('Untracked build source makes HEAD insufficient to identify build inputs:\n' + sources.join('\n'));
  let indexFlags;
  try {
    indexFlags = execFileSync('git', ['ls-files', '-v', '-z', '--',
      'images/jxl', 'tools', 'agent/vendor'], {
      cwd: directory, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new Error('Cannot verify Git index flags: ' + (error.stderr?.toString() || error.message));
  }
  const hidden = indexFlags.split('\0').filter(entry => entry &&
    (entry[0] === 'S' || /[a-z]/.test(entry[0])) &&
    /\.(?:mjs|js|cjs|ts|tsx|jsx|wat|wasm|json)$/i.test(entry.slice(2)));
  if (hidden.length)
    throw new Error('Hidden Git index flag makes HEAD insufficient to identify build inputs:\n' +
      hidden.map(entry => entry.slice(2)).join('\n'));
}

export function readJpegaGitRef(directory, ref) {
  assertNoJpegaGitPathOverride();
  try {
    return execFileSync('git', ['rev-parse', '--verify', ref], {
      cwd: directory, timeout: 10000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error('Cannot read Git ref ' + ref + ': ' + (error.stderr?.toString() || error.message));
  }
}

export function assertJpegaPinnedCheckout(directory, expectedHead) {
  const observed = readJpegaGitRef(directory, 'HEAD');
  if (observed !== expectedHead)
    throw new Error('JPEGA root drift: expected ' + expectedHead + ', observed ' + observed);
  assertJpegaCleanCheckout(directory);
}
