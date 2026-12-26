// SPDX-License-Identifier: MIT

import {finish, finishAsync} from './render-work.mjs';

const NAMED_RGB = Object.freeze({
  black: [0, 0, 0, 1],
  white: [255, 255, 255, 1],
  transparent: [0, 0, 0, 0],
  red: [255, 0, 0, 1],
  green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1],
  gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1],
});

const INHERITED_SVG_PROPS = new Set([
  'fill', 'stroke', 'color', 'stroke-width', 'stroke-dasharray',
  'font-family', 'font-size', 'font-weight', 'font-style',
]);

const SVG_ATTR_PROPS = [
  'fill', 'stroke', 'color', 'stop-color', 'stroke-width', 'stroke-dasharray',
  'font-family', 'font-size', 'font-weight', 'font-style', 'rx', 'ry',
];

function clampByte(n) {
  return Math.min(255, Math.max(0, Math.round(n)));
}

function clamp01(n) {
  return Math.min(1, Math.max(0, n));
}

function srgbToLinear(c) {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function linearToSrgbByte(v) {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return clampByte(c * 255);
}

function rgbToOklch([r, g, b, a = 1]) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l_ = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m_ = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s_ = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const L = 0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_;
  const A = 1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_;
  const B = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_;
  const C = Math.hypot(A, B);
  let H = C < 1e-7 ? 0 : (Math.atan2(B, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  return [L, C, H, a];
}

function oklchToLinearSrgb(L, C, H) {
  const hRad = (H * Math.PI) / 180;
  const a = C * Math.cos(hRad), b = C * Math.sin(hRad);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

function linearToSrgbFloat255(v) {
  const c = v <= 0 ? 0 : v >= 1 ? 1 : v <= 0.0031308 ? 12.92 * v : 1.055 * (v ** (1 / 2.4)) - 0.055;
  return c * 255;
}
function oklchToRgba(L, C, H, alpha = 1) {
  const [lr, lg, lb] = oklchToLinearSrgb(clamp01(L), Math.max(0, C), H);
  return Object.assign([linearToSrgbFloat255(lr), linearToSrgbFloat255(lg), linearToSrgbFloat255(lb), clamp01(alpha)], {modern: true});
}

function splitTopLevelArgs(str, sep = ',') {
  const out = [];
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && ch === sep) {
      out.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail || out.length) out.push(tail);
  return out;
}

function splitTopLevelSpace(str) {
  const out = [];
  let depth = 0, quote = '', cur = '';
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      cur += ch;
      if (ch === '\\' && i + 1 < str.length) cur += str[++i];
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
    } else if (ch === '(') {
      depth++;
      cur += ch;
    } else if (ch === ')') {
      depth = Math.max(0, depth - 1);
      cur += ch;
    } else if (depth === 0 && /\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ''; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

function evalNumericExpr(expr, vars = {}) {
  const s = String(expr || '').trim();
  if (!s) return 0;
  if (/^min\(/i.test(s) && s.endsWith(')')) {
    const args = splitTopLevelArgs(s.slice(4, -1));
    return Math.min(...args.map(a => evalNumericExpr(a, vars)));
  }
  if (/^max\(/i.test(s) && s.endsWith(')')) {
    const args = splitTopLevelArgs(s.slice(4, -1));
    return Math.max(...args.map(a => evalNumericExpr(a, vars)));
  }
  if (/^clamp\(/i.test(s) && s.endsWith(')')) {
    const [lo, mid, hi] = splitTopLevelArgs(s.slice(6, -1)).map(a => evalNumericExpr(a, vars));
    return Math.min(hi, Math.max(lo, mid));
  }
  if (/^calc\(/i.test(s) && s.endsWith(')')) {
    return evalNumericExpr(s.slice(5, -1), vars);
  }
  let replaced = s;
  for (const [k, v] of Object.entries(vars)) {
    replaced = replaced.replace(new RegExp('\\b' + k + '\\b', 'g'), String(v));
  }
  replaced = replaced.replace(/deg\b/gi, '').replace(/%$/g, '');
  if (/^[0-9.+\-*/()\s]+$/.test(replaced)) {
    try {
      const val = Function('"use strict"; return (' + replaced + ');')();
      if (Number.isFinite(val)) return val;
    } catch (_) {}
  }
  const n = Number.parseFloat(replaced);
  return Number.isFinite(n) ? n : 0;
}

function resolveVarsAndLightDark(raw, getVar, depth = 0) {
  if (!raw || depth > 16) return String(raw || '').trim();
  let s = String(raw).trim();
  for (let pass = 0; pass < 16; pass++) {
    let changed = false;
    let idx = 0;
    while ((idx = s.indexOf('var(', idx)) !== -1) {
      let d = 0, end = -1;
      for (let i = idx + 3; i < s.length; i++) {
        if (s[i] === '(') d++;
        else if (s[i] === ')') {
          d--;
          if (d === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const inner = s.slice(idx + 4, end);
      const args = splitTopLevelArgs(inner);
      const name = args[0]?.trim() || '';
      const fallback = args.slice(1).join(',').trim();
      const val = getVar(name);
      const rep = val !== undefined && val !== '' ? resolveVarsAndLightDark(val, getVar, depth + 1)
        : fallback ? resolveVarsAndLightDark(fallback, getVar, depth + 1) : '';
      s = s.slice(0, idx) + rep + s.slice(end + 1);
      changed = true;
    }
    let ldIdx = 0;
    while ((ldIdx = s.toLowerCase().indexOf('light-dark(', ldIdx)) !== -1) {
      let d = 0, end = -1;
      for (let i = ldIdx + 10; i < s.length; i++) {
        if (s[i] === '(') d++;
        else if (s[i] === ')') {
          d--;
          if (d === 0) { end = i; break; }
        }
      }
      if (end < 0) break;
      const inner = s.slice(ldIdx + 11, end);
      const args = splitTopLevelArgs(inner);
      s = s.slice(0, ldIdx) + (args[0] ?? '') + s.slice(end + 1);
      changed = true;
    }
    if (!changed) break;
  }
  return s.trim();
}

function parseColorToRgba(raw, currentColor = [18, 18, 18, 1]) {
  const s = String(raw || '').trim();
  if (!s || /^none$/i.test(s)) return null;
  if (/^currentcolor$/i.test(s)) return Object.assign([...currentColor], {modern: !!currentColor.modern});
  const named = NAMED_RGB[s.toLowerCase()];
  if (named) return [...named];
  if (s[0] === '#') {
    const h = s.slice(1);
    if (h.length === 3 || h.length === 4) {
      return [
        parseInt(h[0] + h[0], 16),
        parseInt(h[1] + h[1], 16),
        parseInt(h[2] + h[2], 16),
        h.length === 4 ? parseInt(h[3] + h[3], 16) / 255 : 1,
      ];
    }
    if (h.length === 6 || h.length === 8) {
      return [
        parseInt(h.slice(0, 2), 16),
        parseInt(h.slice(2, 4), 16),
        parseInt(h.slice(4, 6), 16),
        h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1,
      ];
    }
  }
  if (/^rgba?\(/i.test(s) && s.endsWith(')')) {
    const body = s.slice(s.indexOf('(') + 1, -1).trim();
    let rgbPart = body, alphaPart = null;
    if (body.includes('/')) {
      const slash = splitTopLevelArgs(body, '/');
      rgbPart = slash[0];
      alphaPart = slash[1];
    }
    const nums = rgbPart.includes(',') ? splitTopLevelArgs(rgbPart, ',') : splitTopLevelSpace(rgbPart);
    if (nums.length >= 3) {
      const ch = v => v.endsWith('%') ? clampByte(Number.parseFloat(v) * 2.55) : clampByte(Number.parseFloat(v));
      const aRaw = alphaPart ?? nums[3];
      const a = aRaw != null ? (String(aRaw).endsWith('%') ? Number.parseFloat(aRaw) / 100 : Number.parseFloat(aRaw)) : 1;
      return [ch(nums[0]), ch(nums[1]), ch(nums[2]), clamp01(Number.isFinite(a) ? a : 1)];
    }
  }
  if (/^color\(\s*srgb\b/i.test(s) && s.endsWith(')')) {
    const inner = s.slice(s.indexOf('(') + 1, -1).replace(/^srgb\s+/i, '').trim();
    const [coords, alphaStr] = splitTopLevelArgs(inner, '/');
    const parts = splitTopLevelSpace(coords);
    if (parts.length >= 3) {
      const ch = v => v.endsWith('%') ? Number.parseFloat(v) * 2.55 : Number.parseFloat(v) * 255;
      const a = alphaStr != null ? (alphaStr.endsWith('%') ? Number.parseFloat(alphaStr) / 100 : Number.parseFloat(alphaStr)) : 1;
      return Object.assign([ch(parts[0]), ch(parts[1]), ch(parts[2]), clamp01(Number.isFinite(a) ? a : 1)], {modern: true});
    }
  }
  if (/^color-mix\(/i.test(s) && s.endsWith(')')) {
    const args = splitTopLevelArgs(s.slice(10, -1));
    if (args.length >= 3) {
      const parseStop = arg => {
        const toks = splitTopLevelSpace(arg);
        let pct = null, colorStr = arg;
        if (toks.length >= 2 && toks[toks.length - 1].endsWith('%')) {
          pct = Number.parseFloat(toks[toks.length - 1]) / 100;
          colorStr = toks.slice(0, -1).join(' ');
        } else if (toks.length >= 2 && toks[0].endsWith('%')) {
          pct = Number.parseFloat(toks[0]) / 100;
          colorStr = toks.slice(1).join(' ');
        }
        return {color: parseColorToRgba(colorStr, currentColor) || [0, 0, 0, 0], pct};
      };
      const s1 = parseStop(args[1]), s2 = parseStop(args[2]);
      let p1 = s1.pct, p2 = s2.pct;
      if (p1 == null && p2 == null) { p1 = 0.5; p2 = 0.5; }
      else if (p1 == null) p1 = 1 - p2;
      else if (p2 == null) p2 = 1 - p1;
      const sum = p1 + p2;
      const alphaMult = sum < 1 ? sum : 1;
      if (sum > 0) { p1 /= sum; p2 /= sum; }
      const a1 = s1.color[3], a2 = s2.color[3];
      const outA = (a1 * p1 + a2 * p2) * alphaMult;
      if (outA <= 0) return [0, 0, 0, 0];
      const premulA = a1 * p1 + a2 * p2;
      const r = (s1.color[0] * a1 * p1 + s2.color[0] * a2 * p2) / premulA;
      const g = (s1.color[1] * a1 * p1 + s2.color[1] * a2 * p2) / premulA;
      const b = (s1.color[2] * a1 * p1 + s2.color[2] * a2 * p2) / premulA;
      return Object.assign([r, g, b, clamp01(outA)], {modern: true});
    }
  }
  if (/^contrast-color\(/i.test(s) && s.endsWith(')')) {
    const bg = parseColorToRgba(s.slice(15, -1), currentColor) || [255, 255, 255, 1];
    const lum = 0.2126 * srgbToLinear(bg[0]) + 0.7152 * srgbToLinear(bg[1]) + 0.0722 * srgbToLinear(bg[2]);
    const contrastWhite = (1.0 + 0.05) / (lum + 0.05);
    const contrastBlack = (lum + 0.05) / (0.0 + 0.05);
    return contrastWhite > contrastBlack ? [255, 255, 255, 1] : [0, 0, 0, 1];
  }
  if (/^oklch\(/i.test(s) && s.endsWith(')')) {
    const inner = s.slice(6, -1).trim();
    const [coordPart, alphaPart] = splitTopLevelArgs(inner, '/');
    const toks = splitTopLevelSpace(coordPart);
    if (toks[0]?.toLowerCase() === 'from' && toks.length >= 5) {
      const baseRgba = parseColorToRgba(toks[1], currentColor) || [0, 0, 0, 1];
      const [bl, bc, bh, ba] = rgbToOklch(baseRgba);
      const vars = {l: bl, c: bc, h: bh, alpha: ba};
      const L = toks[2].endsWith('%') ? evalNumericExpr(toks[2], vars) / 100 : evalNumericExpr(toks[2], vars);
      const C = evalNumericExpr(toks[3], vars);
      const H = evalNumericExpr(toks[4], vars);
      const A = alphaPart != null
        ? (alphaPart.endsWith('%') ? evalNumericExpr(alphaPart, vars) / 100 : evalNumericExpr(alphaPart, vars))
        : ba;
      return oklchToRgba(L, C, H, A);
    }
    if (toks.length >= 3) {
      const L = toks[0].endsWith('%') ? Number.parseFloat(toks[0]) / 100 : Number.parseFloat(toks[0]);
      const C = Number.parseFloat(toks[1]);
      const H = Number.parseFloat(toks[2]);
      const A = alphaPart != null ? (alphaPart.endsWith('%') ? Number.parseFloat(alphaPart) / 100 : Number.parseFloat(alphaPart)) : 1;
      return oklchToRgba(L, C, H, A);
    }
  }
  return null;
}

function formatComputedColor(rgba) {
  if (!rgba) return 'none';
  const a = Math.round(clamp01(rgba[3] ?? 1) * 1e6) / 1e6;
  if (rgba.modern) {
    const fmt = v => {
      const f = Math.min(1, Math.max(0, v / 255));
      if (Math.abs(f) < 1e-9) return '0';
      if (Math.abs(f - 1) < 1e-9) return '1';
      return String(Number(f.toPrecision(6)));
    };
    if (a <= 0) return 'color(srgb 0 0 0 / 0)';
    if (a >= 1) return `color(srgb ${fmt(rgba[0])} ${fmt(rgba[1])} ${fmt(rgba[2])})`;
    return `color(srgb ${fmt(rgba[0])} ${fmt(rgba[1])} ${fmt(rgba[2])} / ${Number(a.toPrecision(6))})`;
  }
  const r = clampByte(rgba[0]), g = clampByte(rgba[1]), b = clampByte(rgba[2]);
  if (a <= 0) return 'rgba(0, 0, 0, 0)';
  if (a >= 1) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${Number(a.toPrecision(6))})`;
}

function compositeHexOverWhite(rgba) {
  if (!rgba) return '#ffffff';
  const a = clamp01(rgba[3] ?? 1);
  if (a >= 1) {
    return '#' + [clampByte(rgba[0]), clampByte(rgba[1]), clampByte(rgba[2])]
      .map(v => v.toString(16).padStart(2, '0')).join('');
  }
  const sa = clampByte(a * 255);
  const comp = ch => clampByte(Math.floor((clampByte(ch) * sa + 127) / 255) + (255 - sa));
  return '#' + [comp(rgba[0]), comp(rgba[1]), comp(rgba[2])]
    .map(v => v.toString(16).padStart(2, '0')).join('');
}

function parseInlineDecls(styleText) {
  const map = new Map();
  const s = String(styleText || '');
  if (!s) return map;
  let depth = 0, quote = '', start = 0;
  for (let i = 0; i <= s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (ch === ';' || i === s.length)) {
      const part = s.slice(start, i).trim();
      const colon = part.indexOf(':');
      if (colon > 0) {
        const prop = part.slice(0, colon).trim();
        const propKey = prop.startsWith('--') ? prop : prop.toLowerCase();
        const val = part.slice(colon + 1).trim().replace(/\s*!important\s*$/i, '');
        if (val) {
          map.set(propKey, val);
          if (propKey === 'font') expandFontShorthand(val, map);
        }
      }
      start = i + 1;
    }
  }
  return map;
}

function expandFontShorthand(fontVal, intoMap) {
  const parts = splitTopLevelSpace(fontVal);
  let sizeIdx = -1;
  for (let i = 0; i < parts.length; i++) {
    if (/^(?:\d+(?:\.\d+)?(?:px|pt|rem|em|%)|calc\(|var\()/i.test(parts[i]) && i < parts.length - 1) {
      sizeIdx = i;
      break;
    }
  }
  if (sizeIdx < 0) return;
  for (let i = 0; i < sizeIdx; i++) {
    const tok = parts[i].toLowerCase();
    if (tok === 'italic' || tok === 'oblique') intoMap.set('font-style', tok);
    else if (tok === 'bold' || /^\d+$/.test(tok)) intoMap.set('font-weight', tok === 'bold' ? '700' : tok);
  }
  const sizePart = parts[sizeIdx].split('/')[0];
  if (sizePart) intoMap.set('font-size', sizePart);
  const familyPart = parts.slice(sizeIdx + 1).join(' ');
  if (familyPart) intoMap.set('font-family', familyPart);
}

function normalizeFontFamily(raw) {
  return splitTopLevelArgs(raw, ',').map(part => {
    const trimmed = part.trim();
    if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
      const inner = trimmed.slice(1, -1);
      return /^[A-Za-z0-9_-]+$/.test(inner) ? inner : `"${inner}"`;
    }
    return /[\s/]/.test(trimmed) ? `"${trimmed}"` : trimmed;
  }).join(', ');
}

function formatPxLength(raw, fontSizePx = 16, rootPx = 16, allowZeroBare = false) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (/^none$/i.test(s)) return 'none';
  if (/^calc\(/i.test(s)) {
    const v = evalNumericExpr(s.replace(/rem\b/g, '*' + rootPx).replace(/em\b/g, '*' + fontSizePx).replace(/px\b/g, ''));
    return `${Math.round(v * 1e4) / 1e4}px`;
  }
  const m = /^(-?\d*(?:\.\d+)?)(px|pt|rem|em|%)?$/i.exec(s);
  if (!m) return s;
  const num = Number(m[1]);
  const unit = (m[2] || 'px').toLowerCase();
  if (unit === '%') return `${num}%`;
  const px = unit === 'pt' ? (num * 4) / 3 : unit === 'rem' ? num * rootPx : unit === 'em' ? num * fontSizePx : num;
  const rounded = Math.round(px * 1e4) / 1e4;
  return allowZeroBare && rounded === 0 ? '0px' : `${rounded}px`;
}

function normalizeDasharray(raw) {
  const s = String(raw || '').trim();
  if (!s || /^none$/i.test(s)) return 'none';
  const nums = s.split(/[\s,]+/).filter(Boolean).map(tok => {
    const m = /^(-?\d*(?:\.\d+)?)(px)?$/i.exec(tok);
    return m ? `${Number(m[1])}px` : tok;
  });
  return nums.join(', ');
}

function normalizeFontWeight(raw, inherited = '400') {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return inherited;
  if (s === 'normal') return '400';
  if (s === 'bold') return '700';
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : s;
}

function resolveScopedVarMap(rawMap, parentResolved = null) {
  const out = new Map(parentResolved ? parentResolved.entries() : []);
  const getRaw = name => rawMap.has(name) ? rawMap.get(name) : (parentResolved?.get(name));
  for (const [k, rawVal] of rawMap) {
    let invalid = false;
    const resolveOne = (expr, depth = 0) => {
      if (depth > 16) { invalid = true; return ''; }
      let s = String(expr || '').trim();
      let idx = 0;
      while ((idx = s.indexOf('var(', idx)) !== -1) {
        let d = 0, end = -1;
        for (let i = idx + 3; i < s.length; i++) {
          if (s[i] === '(') d++;
          else if (s[i] === ')') { d--; if (d === 0) { end = i; break; } }
        }
        if (end < 0) break;
        const args = splitTopLevelArgs(s.slice(idx + 4, end));
        const varName = args[0]?.trim() || '';
        const fb = args.slice(1).join(',').trim();
        const found = getRaw(varName);
        if (found !== undefined && found !== '') {
          const inner = resolveOne(found, depth + 1);
          if (invalid) return '';
          s = s.slice(0, idx) + inner + s.slice(end + 1);
        } else if (fb) {
          s = s.slice(0, idx) + resolveOne(fb, depth + 1) + s.slice(end + 1);
        } else {
          invalid = true;
          return '';
        }
      }
      return resolveVarsAndLightDark(s, () => undefined);
    };
    const resolved = resolveOne(rawVal, 0);
    if (!invalid && resolved !== '') out.set(k, resolved);
    else out.delete(k);
  }
  return out;
}

const lightCustomPropsCache = new Map();
function cachedLightCustomProps(cssText, highlights) {
  const key = highlights + '\0' + String(cssText || '');
  let hit = lightCustomPropsCache.get(key);
  if (!hit) {
    if (lightCustomPropsCache.size >= 8) lightCustomPropsCache.clear();
    hit = extractLightCustomProps(cssText, highlights);
    lightCustomPropsCache.set(key, hit);
  }
  return new Map(hit);
}
function extractLightCustomProps(cssText, highlights) {
  const htmlVars = new Map();
  const surfaceVars = new Map();
  const clean = String(cssText || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const setFromBlock = (target, body) => {
    for (const [k, v] of parseInlineDecls(body)) {
      if (k.startsWith('--')) target.set(k, v);
    }
  };
  const walkRules = (src, inBlockedMedia = false) => {
    let pos = 0;
    while (pos < src.length) {
      const open = src.indexOf('{', pos);
      if (open < 0) break;
      const prelude = src.slice(pos, open).trim();
      let depth = 1, close = open + 1;
      while (close < src.length && depth > 0) {
        if (src[close] === '{') depth++;
        else if (src[close] === '}') depth--;
        close++;
      }
      const body = src.slice(open + 1, close - 1);
      if (/^@media\b/i.test(prelude)) {
        const blocked = /\bprint\b|prefers-color-scheme\s*:\s*dark|forced-colors/i.test(prelude);
        walkRules(body, inBlockedMedia || blocked);
      } else if (!/^@(?:keyframes|font-face|property)\b/i.test(prelude) && !inBlockedMedia) {
        const isDarkRule = /data-(?:rapier|md)-theme="dark"/i.test(prelude);
        const hlMatch = /data-highlights="(accent|standard)"/i.exec(prelude);
        const isOtherHighlight = hlMatch && hlMatch[1].toLowerCase() !== highlights;
        const isVariantOverride = /callout-(?:tip|important|warning|caution|danger)|data-rapier-highlight=|data-md-color=/i.test(prelude);
        if (!isDarkRule && !isOtherHighlight && !isVariantOverride) {
          if (/(:root|\bhtml\b|data-highlights)/i.test(prelude)) {
            setFromBlock(htmlVars, body);
          }
          if (/(\.md-render|\bbody\b|\.diagram-block)/i.test(prelude)) {
            setFromBlock(surfaceVars, body);
          }
          if (body.includes('{')) walkRules(body, false);
        }
      }
      pos = close;
    }
  };
  walkRules(clean, false);
  const resolvedHtml = resolveScopedVarMap(htmlVars, null);
  return resolveScopedVarMap(surfaceVars, resolvedHtml);
}

export function __rapierCreateDocxStyleRenderer(runtime) {
  const {
    _rapierArtifactHighlight,
    _rapierArtifactPreference,
    _rapierArtifactStyles,
    _rapierLanguageClass,
    _rapierPaintCode,
  } = runtime;

  function _rapierDocxRenderStyles(root) {
    return finish(_rapierDocxRenderStylesSteps(root));
  }

  async function _rapierDocxRenderStylesAsync(root, work = null) {
    return work ? finishAsync(_rapierDocxRenderStylesSteps(root), work) : _rapierDocxRenderStyles(root);
  }

  function* _rapierDocxRenderStylesSteps(root) {
    const codes = Array.from(root.querySelectorAll('pre > code'));
    for (const code of codes) {
      yield;
      const lang = _rapierLanguageClass(code);
      if (lang) _rapierPaintCode(code, _rapierArtifactHighlight(code.textContent || '', lang));
    }
    const coloured = codes.filter(code => code.querySelector('span'));
    const quotes = Array.from(root.querySelectorAll('blockquote'));
    const diagrams = Array.from(root.querySelectorAll('svg.pele'));
    if (!coloured.length && !quotes.length && !diagrams.length) return;

    const highlights = _rapierArtifactPreference('highlights', ['accent', 'standard']) === 'accent' ? 'accent' : 'standard';
    const cssText = _rapierArtifactStyles('light', false, false);
    const baseVars = cachedLightCustomProps(cssText, highlights);
    baseVars.set('--md-heading-color', '#000000');
    baseVars.set('--md-heading-muted-color', '#000000');

    const resolveVarFrom = (varScopes, name) => {
      for (let i = varScopes.length - 1; i >= 0; i--) {
        if (varScopes[i].has(name)) return varScopes[i].get(name);
      }
      return baseVars.get(name);
    };

    const resolveExpr = (expr, varScopes = []) =>
      resolveVarsAndLightDark(expr, name => resolveVarFrom(varScopes, name));

    const semiboldWeight = resolveExpr('var(--md-fw-semibold)') || '560';
    const defaultTextRgba = parseColorToRgba(resolveExpr('var(--md-color-text)')) || [18, 18, 18, 1];
    const defaultSansFamily = normalizeFontFamily(resolveExpr('var(--md-font-sans)') || 'Rapier Sans, system-ui, sans-serif');
    const bodyFontSizePx = 17.6;

    for (const diagram of diagrams) {
      const isRapierDiagram = diagram.classList.contains('rapier-diagram');
      const roleDesc = (diagram.getAttribute('aria-roledescription') || '').toLowerCase();

      function* applyDiagramNode(el, inherited, varScopes) {
        yield;
        const tag = (el.localName || el.tagName || '').toLowerCase();
        const inlineAttr = el.getAttribute('style') || '';
        const inlineMap = parseInlineDecls(inlineAttr);
        const localVars = new Map();
        for (const [k, v] of inlineMap) {
          if (k.startsWith('--')) localVars.set(k, v);
        }
        const nextVarScopes = localVars.size ? [...varScopes, localVars] : varScopes;

        const rawProp = prop => {
          if (inlineMap.has(prop)) return inlineMap.get(prop);
          if (isRapierDiagram) {
            if (prop === 'fill' && roleDesc === 'radar' &&
                (el.classList?.contains('radarTitle') || el.classList?.contains('radarAxisLabel'))) {
              return 'currentColor';
            }
            if (roleDesc === 'c4' && tag === 'text' && !el.closest?.('.c4-shape, .pele-node')) {
              if (prop === 'stroke') return 'var(--md-color-bg)';
              if (prop === 'stroke-width') return '2.5px';
            }
            if (roleDesc === 'architecture' && tag === 'text' && el.closest?.('.architecture-service')) {
              if (prop === 'stroke') return 'var(--md-color-bg)';
              if (prop === 'stroke-width') return '2.5px';
            }
            if (roleDesc === 'wardley' && el.classList?.contains('wardley-node-label')) {
              if (prop === 'stroke') return 'var(--md-color-bg)';
              if (prop === 'stroke-width') return '2.5px';
            }
            if (roleDesc === 'cynefin' && tag === 'text' &&
                (el.classList?.contains('cynefinSubtitle') || el.classList?.contains('cynefinArrowLabel') || el.classList?.contains('cynefinDomainLabel'))) {
              if (prop === 'stroke') return 'var(--md-color-bg)';
              if (prop === 'stroke-width') return '2.5px';
            }
          }
          if (el.hasAttribute?.(prop)) return el.getAttribute(prop);
          return undefined;
        };

        const rawColor = rawProp('color');
        const resolvedColorRgba = rawColor !== undefined
          ? (parseColorToRgba(resolveExpr(rawColor, nextVarScopes), inherited.colorRgba) || inherited.colorRgba)
          : inherited.colorRgba;
        const colorStr = formatComputedColor(resolvedColorRgba);

        const rawFontSize = rawProp('font-size');
        let fontSizePx = inherited.fontSizePx;
        if (rawFontSize !== undefined) {
          const fsExpr = resolveExpr(rawFontSize, nextVarScopes);
          const fsFormatted = formatPxLength(fsExpr, inherited.fontSizePx, 16);
          const parsedPx = Number.parseFloat(fsFormatted);
          if (Number.isFinite(parsedPx)) fontSizePx = parsedPx;
        }
        const fontSizeStr = `${Math.round(fontSizePx * 1e4) / 1e4}px`;

        const rawFamily = rawProp('font-family');
        const fontFamilyStr = rawFamily !== undefined
          ? normalizeFontFamily(resolveExpr(rawFamily, nextVarScopes))
          : inherited.fontFamily;

        const rawWeight = rawProp('font-weight');
        const fontWeightStr = rawWeight !== undefined
          ? normalizeFontWeight(resolveExpr(rawWeight, nextVarScopes), inherited.fontWeight)
          : inherited.fontWeight;

        const rawStyle = rawProp('font-style');
        const fontStyleStr = rawStyle !== undefined
          ? (resolveExpr(rawStyle, nextVarScopes) || inherited.fontStyle)
          : inherited.fontStyle;

        const resolvePaint = (prop, fallbackStr, allowUrl = true) => {
          const raw = rawProp(prop);
          if (raw === undefined) return fallbackStr;
          const expr = resolveExpr(raw, nextVarScopes);
          if (!expr || /^none$/i.test(expr)) return 'none';
          if (/url\(/i.test(expr)) return allowUrl ? expr : '';
          const rgba = parseColorToRgba(expr, resolvedColorRgba);
          return rgba ? formatComputedColor(rgba) : fallbackStr;
        };

        const fillStr = resolvePaint('fill', inherited.fill, true);
        const strokeStr = resolvePaint('stroke', inherited.stroke, true);
        const stopColorRaw = rawProp('stop-color');
        const stopColorStr = stopColorRaw !== undefined
          ? formatComputedColor(parseColorToRgba(resolveExpr(stopColorRaw, nextVarScopes), resolvedColorRgba) || [0, 0, 0, 1])
          : 'rgb(0, 0, 0)';

        const rawSw = rawProp('stroke-width');
        const strokeWidthStr = rawSw !== undefined
          ? formatPxLength(resolveExpr(rawSw, nextVarScopes), fontSizePx, 16)
          : inherited.strokeWidth;

        const rawDash = rawProp('stroke-dasharray');
        const strokeDasharrayStr = rawDash !== undefined
          ? normalizeDasharray(resolveExpr(rawDash, nextVarScopes))
          : inherited.strokeDasharray;

        const rawRx = rawProp('rx');
        const rxStr = rawRx !== undefined && rawRx !== 'auto'
          ? formatPxLength(resolveExpr(rawRx, nextVarScopes), fontSizePx, 16, true)
          : 'auto';

        const rawRy = rawProp('ry');
        const ryStr = rawRy !== undefined && rawRy !== 'auto'
          ? formatPxLength(resolveExpr(rawRy, nextVarScopes), fontSizePx, 16, true)
          : 'auto';

        const computed = {
          fill: fillStr,
          stroke: strokeStr,
          color: colorStr,
          'stop-color': stopColorStr,
          'stroke-width': strokeWidthStr,
          'stroke-dasharray': strokeDasharrayStr,
          'font-family': fontFamilyStr,
          'font-size': fontSizeStr,
          'font-weight': fontWeightStr,
          'font-style': fontStyleStr,
          rx: rxStr,
          ry: ryStr,
        };

        for (const property of SVG_ATTR_PROPS) {
          const value = computed[property];
          if (value && !/url\(/i.test(value)) el.style.setProperty(property, value);
        }

        const childInherited = {
          colorRgba: resolvedColorRgba,
          fontSizePx,
          fontFamily: fontFamilyStr,
          fontWeight: fontWeightStr,
          fontStyle: fontStyleStr,
          fill: fillStr,
          stroke: strokeStr,
          strokeWidth: strokeWidthStr,
          strokeDasharray: strokeDasharrayStr,
        };
        for (const child of el.children || []) {
          yield* applyDiagramNode(child, childInherited, nextVarScopes);
        }
      }

      yield* applyDiagramNode(diagram, {
        colorRgba: defaultTextRgba,
        fontSizePx: bodyFontSizePx,
        fontFamily: defaultSansFamily,
        fontWeight: '400',
        fontStyle: 'normal',
        fill: 'rgb(0, 0, 0)',
        stroke: 'none',
        strokeWidth: '1px',
        strokeDasharray: 'none',
      }, []);
    }

    const tokenRules = new Map();
    if (highlights === 'standard') {
      const cmt = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--tok-comment)')) || [108, 108, 108, 1]);
      const name = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--tok-name)')) || [148, 13, 255, 1]);
      const str = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--tok-string)')) || [52, 113, 110, 1]);
      const val = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--tok-value)')) || [193, 34, 117, 1]);
      const plain = compositeHexOverWhite(defaultTextRgba);
      tokenRules.set('tok-comment', {color: cmt, weight: '400', style: 'italic'});
      tokenRules.set('tok-operator', {color: cmt, weight: '400', style: 'normal'});
      tokenRules.set('tok-keyword', {color: plain, weight: semiboldWeight, style: 'normal'});
      tokenRules.set('tok-string', {color: str, weight: '400', style: 'normal'});
      tokenRules.set('tok-number', {color: val, weight: '400', style: 'normal'});
      tokenRules.set('tok-constant', {color: val, weight: '400', style: 'normal'});
      tokenRules.set('tok-type', {color: name, weight: '600', style: 'normal'});
      tokenRules.set('tok-function', {color: name, weight: '600', style: 'normal'});
    } else {
      const baseExpr = resolveExpr('var(--tok-accent-base)');
      const cmtExpr = resolveExpr('var(--tok-accent-comment)');
      const baseParsed = baseExpr ? parseColorToRgba(baseExpr) : null;
      const cmtRgba = (cmtExpr ? parseColorToRgba(cmtExpr) : null) || defaultTextRgba;
      const baseRgba = baseParsed || defaultTextRgba;
      const shiftHue = delta => baseParsed
        ? compositeHexOverWhite(
            parseColorToRgba(`oklch(from ${formatComputedColor(baseParsed)} l c calc(h ${delta >= 0 ? '+ ' + delta : '- ' + Math.abs(delta)}))`) || baseRgba
          )
        : compositeHexOverWhite(defaultTextRgba);
      const baseHex = compositeHexOverWhite(baseRgba);
      const plain = compositeHexOverWhite(defaultTextRgba);
      tokenRules.set('tok-keyword', {color: baseHex, weight: semiboldWeight, style: 'normal'});
      tokenRules.set('tok-constant', {color: shiftHue(-90), weight: semiboldWeight, style: 'normal'});
      tokenRules.set('tok-type', {color: shiftHue(-45), weight: semiboldWeight, style: 'normal'});
      tokenRules.set('tok-function', {color: shiftHue(30), weight: semiboldWeight, style: 'normal'});
      tokenRules.set('tok-string', {color: shiftHue(65), weight: '400', style: 'normal'});
      tokenRules.set('tok-number', {color: shiftHue(135), weight: '400', style: 'normal'});
      tokenRules.set('tok-comment', {color: compositeHexOverWhite(cmtRgba), weight: '400', style: 'italic'});
      tokenRules.set('tok-operator', {color: plain, weight: '400', style: 'normal'});
    }
    const defaultCodeColor = compositeHexOverWhite(defaultTextRgba);

    for (const code of coloured) {
      yield;
      function* resolveSpan(span, inherited) {
        yield;
        const classes = (span.className || '').split(/\s+/).filter(Boolean);
        let colorHex = inherited.color;
        let weight = inherited.weight;
        let fStyle = inherited.style;
        for (const cls of classes) {
          const rule = tokenRules.get(cls);
          if (rule) {
            colorHex = rule.color;
            weight = rule.weight;
            fStyle = rule.style;
          }
        }
        const inlineDecls = parseInlineDecls(span.getAttribute?.('style') || '');
        if (inlineDecls.has('color') || span.style?.color) {
          const rawC = inlineDecls.get('color') || span.style.color;
          const rgba = parseColorToRgba(resolveExpr(rawC), defaultTextRgba);
          if (rgba) colorHex = compositeHexOverWhite(rgba);
        }
        if (inlineDecls.has('font-weight') || span.style?.fontWeight) {
          const rawW = inlineDecls.get('font-weight') || span.style.fontWeight;
          weight = normalizeFontWeight(resolveExpr(rawW), weight);
        }
        if (inlineDecls.has('font-style') || span.style?.fontStyle) {
          const rawS = inlineDecls.get('font-style') || span.style.fontStyle;
          fStyle = resolveExpr(rawS) || fStyle;
        }
        span.style.color = colorHex;
        span.style.fontWeight ||= weight === semiboldWeight ? 'bold' : weight;
        span.style.fontStyle = fStyle;
        const nextInherited = {color: colorHex, weight, style: fStyle};
        for (const child of span.children || []) {
          if ((child.localName || child.tagName || '').toLowerCase() === 'span') {
            yield* resolveSpan(child, nextInherited);
          }
        }
      }
      for (const child of code.children || []) {
        if ((child.localName || child.tagName || '').toLowerCase() === 'span') {
          yield* resolveSpan(child, {color: defaultCodeColor, weight: '400', style: 'normal'});
        }
      }
      for (const span of Array.from(code.querySelectorAll('span'))) {
        if (!span.style.color) {
          yield* resolveSpan(span, {color: defaultCodeColor, weight: '400', style: 'normal'});
        }
      }
    }

    const outerQuoteHex = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-color-border-focus)')) || [196, 194, 188, 1]);
    const nestedQuoteHex = compositeHexOverWhite(
      parseColorToRgba(resolveExpr('color-mix(in srgb, var(--md-color-border-focus) 70%, var(--md-color-text-muted))')) || [166, 165, 160, 1]
    );
    const calloutHexByClass = new Map([
      ['callout-tip', compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-color-success)')) || [24, 136, 68, 1])],
      ['callout-important', compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-callout-important)')) || [130, 80, 223, 1])],
      ['callout-warning', compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-color-warning)')) || [178, 97, 5, 1])],
      ['callout-caution', compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-color-error)')) || [204, 0, 0, 1])],
      ['callout-danger', compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-color-error)')) || [204, 0, 0, 1])],
    ]);
    const defaultCalloutHex = compositeHexOverWhite(parseColorToRgba(resolveExpr('var(--md-callout-note)')) || [9, 105, 218, 1]);

    for (const quote of quotes) {
      yield;
      const inlineDecls = parseInlineDecls(quote.getAttribute?.('style') || '');
      const inlineBorder = quote.style.borderInlineStartColor || inlineDecls.get('border-inline-start-color') || '';
      if (inlineBorder) {
        const rgba = parseColorToRgba(resolveExpr(inlineBorder), defaultTextRgba);
        quote.style.borderInlineStartColor = rgba ? compositeHexOverWhite(rgba) : outerQuoteHex;
        continue;
      }
      const classes = (quote.className || '').split(/\s+/).filter(Boolean);
      if (classes.includes('callout')) {
        let hex = defaultCalloutHex;
        for (const cls of classes) {
          if (calloutHexByClass.has(cls)) hex = calloutHexByClass.get(cls);
        }
        quote.style.borderInlineStartColor = hex;
      } else {
        const hasAncestorQuote = !!quote.parentElement?.closest?.('blockquote');
        quote.style.borderInlineStartColor = hasAncestorQuote ? nestedQuoteHex : outerQuoteHex;
      }
    }
  }

  return {_rapierDocxRenderStyles, _rapierDocxRenderStylesAsync};
}
