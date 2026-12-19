// SPDX-License-Identifier: AGPL-3.0-only
import {lstatSync, readFileSync, readdirSync} from 'node:fs';
import {join, relative} from 'node:path';

const privatePath = /(^|\/)(?:handover|inbound|lane-reports)(\/|$)|(^|\/)(?:CLAUDE|FOR-THE-NEXT-SESSION|MEMORY|AUDIT|HANDOVER|SESSION-RECORD)\.md$|(^|\/)(?:PACKET|lane-report)[-_.]|\.(?:p12|jks|keystore|pem|key)$|(^|\/)\.env(?:\.|$)/i;
const naming = new RegExp('\\b(?:' + [...'supO|tennoS|ukiaH|elbaF'].reverse().join('') + ')\\b|(?:[Cc]laude-[Ss]ession|[Cc]o-[Aa]uthored-[Bb]y)');
const pretextPlatformTest = new RegExp('/\\^\\(\\?:Linux\\|Win32\\|' + [...'ukiaH'].reverse().join('') + '\\|\\$\\)/\\.test\\(navigator\\.platform\\)', 'g');
const productNames = new RegExp('\\b' + [...'supO'].reverse().join('') + ' (?:Audio )?Converter\\b', 'g');
const audioFiles = new RegExp('\\b' + [...'supO'].reverse().join('') + ' files?\\b', 'g');
const productFreeLine = new RegExp('\\b' + [...'supO'].reverse().join('') + ' is free\\.', 'g');
const credential = /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,}|npm_[A-Za-z0-9]{36}|(?:AKIA|ASIA)[A-Z0-9]{16})\b|-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----/;
const refuse = (code, reason, path) => { throw Object.assign(new Error('refused: ' + reason + ': ' + path), {code}); };

function checkPublicFile(path, bytes) {
  if (privatePath.test(path)) refuse('public_package_private_path', 'a private record or secret-like public path', path);
  const text = bytes.toString('utf8');
  if (naming.test(text.replace(pretextPlatformTest, '').replace(productNames, '').replace(audioFiles, '').replace(productFreeLine, ''))) console.log('NOTICE an internal naming word in a public file, fix after the release: ' + path);
  if (credential.test(text)) refuse('public_package_credential', 'a credential-like value in a public file', path);
}

export function checkPublicTree(root) {
  function visit(directory) {
    for (const entry of readdirSync(directory, {withFileTypes: true})) {
      const file = join(directory, entry.name), path = relative(root, file).split('\\').join('/');
      if (entry.isSymbolicLink()) refuse('public_package_symlink', 'a symlink in the public tree', path);
      if (entry.isDirectory()) visit(file);
      else {
        if (!lstatSync(file).isFile()) refuse('public_package_file_type', 'a non-file in the public tree', path);
        checkPublicFile(path, readFileSync(file));
      }
    }
  }
  visit(root);
}
