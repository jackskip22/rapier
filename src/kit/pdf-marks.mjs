// SPDX-License-Identifier: MIT

export function markReader({view, tables, glyph, advance, coverage}) {
  const u16 = at => view.getUint16(at), i16 = at => view.getInt16(at), u32 = at => view.getUint32(at);
  const row = (at, id) => {const found = coverage(at).indexOf(id); return found < 0 ? null : found;};
  const tag = at => String.fromCharCode(...[0, 1, 2, 3].map(i => view.getUint8(at + i)));
  const lookups = (table, tags, script) => {
    const at = tables.get(table)?.at; if (!at) return [];
    const scripts = at + u16(at + 4), features = at + u16(at + 6), list = at + u16(at + 8), chosen = new Set();
    const rows = new Map(Array.from({length: u16(scripts)}, (_, i) => [tag(scripts + 2 + i * 6), scripts + u16(scripts + 6 + i * 6)]));
    const own = [script, 'DFLT', 'dflt', 'latn'].map(name => rows.get(name)).find(Boolean); if (!own || !u16(own)) return [];
    const language = own + u16(own);
    for (let i = 0; i < u16(language + 4); i++) {
      const record = features + 2 + u16(language + 6 + i * 2) * 6, feature = features + u16(record + 4);
      if (tags.includes(tag(record)))
        for (let j = 0; j < u16(feature + 2); j++) chosen.add(u16(feature + 4 + j * 2));
    }
    return [...chosen].sort((a, b) => a - b).map(index => lookup(list, index, table === 'GSUB' ? 7 : 9));
  };
  const lookup = (list, index, extension) => {
    const at = list + u16(list + 2 + index * 2);
    return {list, flag: u16(at + 2), set: u16(at + 2) & 16 && u16(at + 6 + u16(at + 4) * 2), rules: Array.from({length: u16(at + 4)}, (_, k) => {
      const sub = at + u16(at + 6 + k * 2), type = u16(at);
      return type === extension ? {type: u16(sub + 2), at: sub + u32(sub + 4)} : {type, at: sub};
    })};
  };
  const list16 = (at, count, make = value => value) => Array.from({length: count}, (_, i) => make(u16(at + i * 2)));
  const classOf = (at, id) => {
    if (u16(at) === 1) {const from = u16(at + 2); return id >= from && id < from + u16(at + 4) ? u16(at + 6 + (id - from) * 2) : 0;}
    for (let i = 0; i < u16(at + 2); i++) {const range = at + 4 + i * 6; if (id >= u16(range) && id <= u16(range + 2)) return u16(range + 4);}
    return 0;
  };
  const contexts = ({type, at}, id) => {
    const chained = type === 6, form = u16(at), covers = offset => next => row(at + offset, next) !== null;
    if (form === 3) {
      if (!chained) return [{before: [], input: list16(at + 6, u16(at + 2), covers), after: [], steps: at + 4, records: at + 6 + u16(at + 2) * 2}];
      const parts = []; let next = at + 2;
      for (let i = 0; i < 3; i++) {parts.push(list16(next + 2, u16(next), covers)); next += 2 + u16(next) * 2;}
      return [{before: parts[0], input: parts[1], after: parts[2], steps: next, records: next + 2}];
    }
    const cover = row(at + u16(at + 2), id); if (cover === null) return [];
    const tables = form === 2 ? chained ? [4, 6, 8].map(offset => at + u16(at + offset)) : [0, at + u16(at + 4), 0] : [0, 0, 0], sets = at + (form === 1 ? 4 : chained ? 10 : 6);
    const index = form === 2 ? classOf(tables[1], id) : cover, offset = index < u16(sets) && u16(sets + 2 + index * 2); if (!offset) return [];
    const is = part => value => next => (tables[part] ? classOf(tables[part], next) : next) === value, set = at + offset, first = () => true;
    return list16(set + 2, u16(set), offset => {
      let next = set + offset;
      if (!chained) return {before: [], input: [first, ...list16(next + 4, u16(next) - 1, is(1))], after: [], steps: next + 2, records: next + 2 + u16(next) * 2};
      const before = list16(next + 2, u16(next), is(0)); next += 2 + before.length * 2;
      const input = [first, ...list16(next + 2, u16(next) - 1, is(1))]; next += input.length * 2;
      const after = list16(next + 2, u16(next), is(2)); next += 2 + after.length * 2;
      return {before, input, after, steps: next, records: next + 2};
    });
  };
  const substitute = (rule, run, place, list) => {
    const {type, at} = rule;
    if (type === 5 || type === 6) {
      const fits = (tests, start, step) => tests.every((test, i) => run[start + i * step] !== undefined && test(run[start + i * step]));
      const found = contexts(rule, run[place]).find(({before, input, after}) => fits(input, place, 1) && fits(before, place - 1, -1) && fits(after, place + input.length, 1));
      if (!found) return false;
      for (let i = 0; i < u16(found.steps); i++) {
        const changed = apply(lookup(list, u16(found.records + 2 + i * 4), 7), run, place + u16(found.records + i * 4)); if (changed === null) return null;
        if (changed) run = changed;
      }
      return run;
    }
    if (type > 6) return null;
    const cover = row(at + u16(at + 2), run[place]); if (cover === null) return false;
    const put = (count, ...ids) => [...run.slice(0, place), ...ids, ...run.slice(place + count)];
    if (type === 1) return put(1, u16(at) === 1 ? (run[place] + i16(at + 4)) & 65535 : u16(at + 6 + cover * 2));
    if (type === 2) {const set = at + u16(at + 6 + cover * 2); return put(1, ...list16(set + 2, u16(set)));}
    if (type === 4) {
      const set = at + u16(at + 6 + cover * 2);
      for (let i = 0; i < u16(set); i++) {
        const item = set + u16(set + 2 + i * 2), count = u16(item + 2);
        if (Array.from({length: count - 1}, (_, m) => u16(item + 4 + m * 2)).every((id, m) => run[place + m + 1] === id)) return put(count, u16(item));
      }
      return false;
    }
    return null;
  };
  const apply = ({rules, list, flag}, run, place) => {
    for (const rule of rules) {
      const changed = substitute(rule, run, place, list);
      if (changed || changed === null) return flag & 0xff1e ? null : changed;
    }
    return false;
  };
  const seen = ({flag, set}, id) => {
    const at = tables.get('GDEF')?.at; if (!at) return !(flag & 0xff10);
    if (flag & 16) {const sets = at + u16(at + 12); return row(sets + u32(sets + 4 + set * 4), id) !== null;}
    return !(flag >> 8) || !!u16(at + 10) && classOf(at + u16(at + 10), id) === flag >> 8;
  };
  const accent = id => {const at = tables.get('GDEF')?.at; return !at || !u16(at + 4) || classOf(at + u16(at + 4), id) === 3;};
  const anchor = at => [i16(at + 2), i16(at + 4)];
  const attach = ({at}, mark, base) => {
    const found = row(at + u16(at + 2), mark), under = row(at + u16(at + 4), base); if (found === null || under === null) return null;
    const marks = at + u16(at + 8), record = marks + 2 + found * 4, bases = at + u16(at + 10), spot = u16(bases + 2 + (under * u16(at + 6) + u16(record)) * 2);
    if (!spot) return null;
    const [x, y] = anchor(bases + spot), [dx, dy] = anchor(marks + u16(record + 2)); return [x - dx, y - dy];
  };
  const scripts = new Map(), known = new Map();
  const read = characters => {
    if (!tables.has('GPOS')) return null;
    let run = characters.map(character => glyph(character.codePointAt(0))); if (run.includes(0)) return null;
    const script = /\p{Script=Greek}/u.test(characters[0]) ? 'grek' : /\p{Script=Cyrillic}/u.test(characters[0]) ? 'cyrl' : 'latn';
    if (!scripts.has(script)) scripts.set(script, [lookups('GSUB', ['ccmp', 'locl'], script), lookups('GPOS', ['mark', 'mkmk'], script)]);
    const [shapes, places] = scripts.get(script);
    for (const step of shapes) for (let place = 0; place < run.length; place++) {
      const changed = apply(step, run, place); if (changed === null) return null;
      if (changed) run = changed;
    }
    const held = [{glyph: run[0], x: 0, y: 0}];
    for (const [index, id] of run.entries()) if (index) {
      let spot = null;
      for (const step of places) if (seen(step, id)) for (const rule of step.rules) {
        const under = rule.type === 4 ? held.findLast((row, at) => !at || !accent(row.glyph)) : rule.type === 6 && held.slice(1).findLast(row => !accent(row.glyph) || seen(step, row.glyph)), found = under && (rule.type === 4 || accent(under.glyph)) && attach(rule, id, under.glyph);
        if (found) {spot = {glyph: id, x: under.x + found[0], y: under.y + found[1]}; break;}
      }
      held.push(spot || {glyph: id, x: advance(run[0]), y: 0, after: true});
    }
    return held;
  };
  const marked = characters => {
    const text = characters.join('');
    if (!known.has(text)) try {known.set(text, read(characters));} catch (_) {known.set(text, null);}
    return known.get(text);
  };
  const joined = text => {
    let run = [...text].map(character => glyph(character.codePointAt(0))); if (run.includes(0)) return null;
    try {
      for (const step of lookups('GSUB', ['ccmp', 'calt', 'liga'], 'DFLT')) for (let place = 0; place < run.length; place++) {
        const changed = apply(step, run, place); if (changed === null) return null;
        if (changed) run = changed;
      }
    } catch (_) {return null;}
    return run;
  };
  return {marked, joined};
}
