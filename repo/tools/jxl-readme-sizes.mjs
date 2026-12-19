// SPDX-License-Identifier: AGPL-3.0-only
export function fillReadmeSizes(text, files, exports = {}) {
  const kb = file => {
    const bytes = files[file]?.brotli;
    if (!Number.isSafeInteger(bytes)) throw new Error('Missing Brotli measurement for ' + file);
    return Math.round(bytes / 1000).toLocaleString('en-US');
  };
  const intro = {'exact capture': 'capture.mjs', 'complete capture': 'capture-complete.mjs',
    upload: 'upload.mjs', 'full encoder': 'rapier.mjs', 'full Rapier image encoder': 'rapier.mjs'};
  return text.replace(/^(JPEG XL in [^\n]*?\bBrotli: )([^\n]*?)(\.)/m, (_, before, figures, after) => {
    const known = /(~)\d+(?:,\d{3})*( KB )(exact capture|complete capture|upload|full Rapier image encoder|full encoder)\b/g;
    if ((figures.match(/~\d+(?:,\d{3})* KB/g) ?? []).length !== (figures.match(known) ?? []).length)
      throw new Error('README intro holds a Brotli figure with no module behind its label: ' + figures);
    return before + figures.replace(known, (_, mark, unit, label) => mark + kb(intro[label]) + unit + label) + after;
  })
    .replace(/^(Brotli 11 size of each module's file: )([^\n]*)/m, (_, before, figures) =>
      before + figures.replace(/(`([a-z0-9-]+)` (?:about )?)\d+(?:,\d{3})*/g,
        (_, label, name) => label + kb(name === 'jpegxl' ? 'rapier.mjs' : name + '.mjs')))
    .replace(/^(\| `jpegxl(?:\/([a-z0-9-]+))?` \|[^\n]*\| (?:about )?)(?:__BROTLI_BYTES__|\[?\d+(?:,\d{3})*\]?) (KB|B) \|$/gm,
      (_, before, name, unit) => {
        const target = exports[name ? './' + name : '.'];
        const path = typeof target === 'string' ? target : target?.import;
        const file = path?.replace(/^\.\/dist\//, '') ?? (name ?? 'rapier') + '.mjs';
        const bytes = files[file]?.brotli;
        if (!Number.isSafeInteger(bytes)) throw new Error('Missing Brotli measurement for ' + file);
        return before + (unit === 'B' ? bytes : Math.round(bytes / 1000)).toLocaleString('en-US') + ' ' + unit + ' |';
      });
}

export async function moduleInventory(template, exports, bin, brotli) {
  const [header, ...rows] = template.trimEnd().split('\n');
  const descriptions = new Map(rows.map(row => row.split('\t').slice(0, 2)));
  const output = [header];
  async function row(name, description, path) {
    if (!description) throw new Error('Missing public module description for ' + name);
    const file = path.replace(/^\.\//, '');
    output.push([name, description, file, await brotli(file)].join('\t'));
  }
  for (const [key, target] of Object.entries(exports)) {
    if (key === './package.json') continue;
    const file = typeof target === 'string' ? target : target.import ?? target.default;
    if (!file) continue;
    const name = 'jpegxl' + key.slice(1);
    const description = descriptions.get(name);
    await row(name, description, file);
    if (typeof target === 'string') continue;
    const seen = new Set([file]);
    for (const [condition, path] of Object.entries(target)) {
      if (condition === 'types' || seen.has(path)) continue;
      await row(name + ' (' + condition + ')', description, path);
      seen.add(path);
    }
  }
  await row('npx jpegxl', descriptions.get('npx jpegxl'), bin);
  return output.join('\n') + '\n';
}
