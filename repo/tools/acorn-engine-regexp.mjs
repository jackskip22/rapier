// SPDX-License-Identifier: MIT
const REWRITE = `function rapierKnownPropertyRewrite(pattern, tables) {
  let out = "", found = false, i = 0;
  const n = pattern.length;
  while (i < n) {
    const ch = pattern.charAt(i);
    if (ch !== "\\\\") { out += ch; i++; continue; }
    const next = pattern.charAt(i + 1);
    if ((next === "p" || next === "P") && pattern.charAt(i + 2) === "{") {
      const close = pattern.indexOf("}", i + 3);
      if (close > 0) {
        const body = pattern.slice(i + 3, close), eq = body.indexOf("=");
        let known = false;
        if (eq < 0) known = tables.binary.test(body);
        else {
          const name = body.slice(0, eq), value = body.slice(eq + 1);
          known = hasOwn(tables.nonBinary, name) && tables.nonBinary[name].test(value);
        }
        if (known) { out += "\\\\" + next + "{L}"; found = true; i = close + 1; continue; }
      }
    }
    out += ch + next; i += 2;
  }
  return found ? out : null;
}

`;
const VALIDATE = `
  let value = null;
  try { value = new RegExp(pattern, flags); }
  catch (error) {
    const known = /[uv]/.test(flags) ? rapierKnownPropertyRewrite(pattern, unicodePropertyValues[14]) : null;
    let accepted = false;
    if (known !== null) { try { new RegExp(known, flags); accepted = true; } catch {} }
    if (!accepted) this.raiseRecoverable(start, error.message);
  }

`;
function replaceOnce(source, from, to) {
  const at = source.indexOf(from);
  if (at < 0 || source.indexOf(from, at + 1) >= 0) throw new Error('Acorn modern source anchor changed: ' + from.slice(0, 80));
  return source.slice(0, at) + to + source.slice(at + from.length);
}

export function browserAcornTokenizer(source) {
  let result = replaceOnce(source, 'import {RegExpValidationState} from "./regexp.js"',
    'import unicodePropertyValues from "./unicode-property-data.js"');
  result = replaceOnce(result, 'import {codePointToString} from "./util.js"', 'import {codePointToString, hasOwn} from "./util.js"');
  const start = result.indexOf('  // Validate pattern\n'), finish = result.indexOf('  return this.finishToken(tt.regexp, {pattern, flags, value})', start);
  if (start < 0 || finish < 0 || result.indexOf('  // Validate pattern\n', start + 1) >= 0)
    throw new Error('Acorn regexp admission span changed');
  result = result.slice(0, start) + VALIDATE + result.slice(finish);
  return replaceOnce(result, '// Object type used to represent tokens.', REWRITE + '// Object type used to represent tokens.');
}

export function modernAcornUtilities(source) {
  return replaceOnce(replaceOnce(source,
    'export const hasOwn = Object.hasOwn || ((obj, propName) => (\n  hasOwnProperty.call(obj, propName)\n))',
    'export const hasOwn = Object.hasOwn'),
    'export const isArray = Array.isArray || ((obj) => (\n  toString.call(obj) === "[object Array]"\n))',
    'export const isArray = Array.isArray');
}
