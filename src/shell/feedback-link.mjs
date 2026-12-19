// SPDX-License-Identifier: AGPL-3.0-only
export const FEEDBACK_PAGE = 'https://rapier.website/feedback';
export const FEEDBACK_KINDS = Object.freeze(['bug', 'idea', 'other']);
export const FEEDBACK_WORDS = Object.freeze({
  title: 'Feedback', report: 'Report', bug: 'Bug', idea: 'Idea', other: 'Other',
  ask: 'Report a bug or request a feature', hint: '',
  help: 'Report opens your browser. Please avoid sensitive information.',
  empty: 'Write a few words first.', long: 'This report is too long. Please shorten it.',
  note: "All feedback is received and actioned, but I cannot reply to these anonymous reports. If you would like a response, or if you have a more serious bug or feature request, please open an issue or discussion on GitHub instead: github.com/jackskip22",
});
const LIMIT_CHARS = 1600, LIMIT_BYTES = 3000, LIMIT_FRAGMENT = 3800;

const uuid = () => globalThis.crypto.randomUUID();
function base64url(utf8) {
  let bin = '';
  for (const value of utf8) bin += String.fromCharCode(value);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function feedbackProblem(message) {
  const text = String(message ?? '').trim();
  if (!text) return FEEDBACK_WORDS.empty;
  if (text.length > LIMIT_CHARS || new TextEncoder().encode(text).length > LIMIT_BYTES) return FEEDBACK_WORDS.long;
  return '';
}

export function feedbackUrl({kind = 'bug', message, version = '', source, id = uuid()}) {
  if (!FEEDBACK_KINDS.includes(kind)) throw new Error('Feedback kind must be bug, idea or other.');
  if (!/^[a-zA-Z0-9-]{1,32}$/.test(String(source))) throw new Error('Feedback source must be 1 to 32 letters, digits or hyphens.');
  const problem = feedbackProblem(message);
  if (problem) throw new Error(problem);
  const safeVersion = /^[a-zA-Z0-9.-]{0,40}$/.test(String(version)) ? String(version) : '';
  const utf8 = new TextEncoder().encode(JSON.stringify({kind, message: String(message).trim(), id, version: safeVersion, source}));
  if (utf8.length > LIMIT_FRAGMENT) throw new Error('The report exceeds the browser handoff limit.');
  return FEEDBACK_PAGE + '#r=' + base64url(utf8);
}
