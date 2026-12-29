// SPDX-License-Identifier: MIT
import {createHash, randomBytes} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {constants, existsSync, readFileSync} from 'node:fs';
import {mkdir, lstat, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';

const PLACES = ['html', 'npm', 'react', 'vue', 'svelte', 'astro', 'next', 'agents'];
const NOFOLLOW = constants.O_NOFOLLOW || 0;
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function readJson(path, invalid) {
  try { return JSON.parse(readFileSync(path, 'utf8')); } catch { throw invalid; }
}

function detectPlace(directory, {pkg, deps}) {
  const has = list => list.some(name => existsSync(join(directory, name)));
  if (!pkg) return 'html';
  if (deps.next || has(['next.config.mjs', 'next.config.js', 'next.config.ts', 'next.config.cjs'])) return 'next';
  if (deps.astro || has(['astro.config.mjs', 'astro.config.js', 'astro.config.ts'])) return 'astro';
  if (deps['@sveltejs/kit'] || deps.svelte || has(['svelte.config.js', 'svelte.config.mjs', 'svelte.config.ts'])) return 'svelte';
  if (deps.nuxt || deps.vue) return 'vue';
  if (deps.react || deps['react-dom'] || deps.preact) return 'react';
  return 'npm';
}

async function pruneEmptyParents(root, rel) {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length) {
    const dir = join(root, ...parts);
    const entries = await readdir(dir).catch(() => ['keep']);
    if (entries.length) break;
    await rmdir(dir).catch(() => {});
    parts.pop();
  }
}

export function library({name, version, root, component, starter, page, starters, usage = '', commands = {}}) {
  const kind = name.replace('rapier-', '').toUpperCase();
  const fault = (code, message, hint) => Object.assign(new Error(message), {code: kind + '_' + code, ...(hint ? {hint} : {})});
  const help = `usage: ${name} add [place] [--path <dir>] [--from <spec>] [--json]\n       ${name} remove [place] [--path <dir>] [--json]${usage}`;

  function setupArguments(argv) {
    const options = {path: process.cwd(), json: false};
    for (let at = 0; at < argv.length; at++) {
      const token = argv[at];
      if (token === '--json') options.json = true;
      else if ((token === '--path' || token === '--from') && argv[at + 1] !== undefined) options[token.slice(2)] = argv[++at];
      else if (!token.startsWith('--') && options.place === undefined) options.place = token;
      else throw fault('OPTIONS', help, 'Valid places: ' + PLACES.join(', ') + '. Omit place to detect automatically.');
    }
    if (options.place !== undefined && !PLACES.includes(options.place))
      throw fault('OPTIONS', 'Unknown place: ' + options.place, 'Choose one of: ' + PLACES.join(', ') + ', or omit place to detect automatically.');
    return options;
  }

  async function destinationPath(root, rel, create) {
    const parts = rel.split('/'); let directory = root;
    for (const part of parts.slice(0, -1)) {
      directory = join(directory, part);
      if (create) await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const stat = await lstat(directory).catch(error => { if (!create && error.code === 'ENOENT') return null; throw error; });
      if (!stat) return null;
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw fault('SETUP', 'Project directories cannot traverse symbolic links: ' + rel);
    }
    return join(directory, parts.at(-1));
  }

  function readProject(directory) {
    const path = join(directory, 'package.json');
    if (!existsSync(path)) return {pkg: null, deps: {}, isTs: false};
    const pkg = readJson(path, fault('SETUP', 'Invalid JSON in ' + path, `Fix package.json syntax and rerun \`npx ${name} add\`.`));
    if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
      throw fault('SETUP', 'package.json must contain a JSON object', `Fix package.json and rerun \`npx ${name} add\`.`);
    const deps = {...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies};
    return {pkg, deps, isTs: existsSync(join(directory, 'tsconfig.json')) || Boolean(deps.typescript)};
  }

  function plannedFiles(directory, place, {deps, isTs}) {
    const has = path => existsSync(join(directory, path)), src = has('src') ? 'src/' : '';
    const skill = `skills/${name}/SKILL.md`, list = [{rel: '.agents/' + skill, bytes: readFileSync(join(root, skill))}];
    const one = (prefix, folders, file, texts, endings = ['']) => [{rel: prefix + file + (endings[isTs ? 0 : 1] ?? endings[0]), bytes: Buffer.from(texts[0], 'utf8'),
      removeCandidates: folders.flatMap(folder => endings.map(ending => folder + file + ending)), matchers: texts}, ...list];
    if (place === 'agents') return list;
    if (place === 'html') {
      const bytes = Buffer.from(starters.html, 'utf8'), own = starter + '.html';
      const rel = !has('index.html') || sha256(readFileSync(join(directory, 'index.html'))) === sha256(bytes) ? 'index.html' : own;
      return [...Object.entries(page()).map(([rel, bytes]) => ({rel, bytes})), {rel, bytes, removeCandidates: ['index.html', own]}, ...list];
    }
    if (place === 'npm') return one(src, ['src/', ''], starter, [starters.npm(isTs), starters.npm(!isTs)], ['.ts', '.mjs']);
    if (place === 'react' || place === 'next') {
      const client = place === 'next', prefix = client ? src + 'components/' : has('src/components') ? 'src/components/' : src || 'components/';
      return one(prefix, ['src/components/', 'src/', 'components/'], component, [starters.react(isTs, client), starters.react(!isTs, client)], ['.tsx', '.jsx']);
    }
    if (place === 'vue') return one(src + 'components/', ['src/components/', 'components/'], component + '.vue', [starters.vue(isTs), starters.vue(!isTs)]);
    if (place === 'svelte') {
      const five = /^\D*5\b/.test(String(deps.svelte || '')), all = [[true, true], [true, false], [false, false]].map(kind => starters.svelte(...kind));
      return one(has('src/lib') || deps['@sveltejs/kit'] ? 'src/lib/' : src, ['src/lib/', 'src/', ''], component + '.svelte', [starters.svelte(five, five && isTs), ...all]);
    }
    return one('src/components/', ['src/components/', 'components/'], component + '.astro', [starters.astro]);
  }

  async function installDependency(directory, from) {
    const installed = join(directory, 'node_modules', name, 'package.json');
    if (!from && existsSync(installed)) {
      try {
        if (JSON.parse(readFileSync(installed, 'utf8')).name === name) {
          const path = join(directory, 'package.json'), pkg = JSON.parse(await readFile(path, 'utf8'));
          if (!pkg.dependencies?.[name] && !pkg.devDependencies?.[name]) {
            pkg.dependencies = {...pkg.dependencies, [name]: '^' + version()};
            await writeFile(path, JSON.stringify(pkg, null, 2) + '\n');
          }
          return 'existing';
        }
      } catch {}
    }
    const spec = from ? (/^(?:https?:|git\+|npm:|@|[A-Za-z0-9._-]+@)/.test(from) && !existsSync(from) ? from : resolve(from)) : name + '@^' + version();
    const has = file => existsSync(join(directory, file));
    const [cmd, args] = has('pnpm-lock.yaml') ? ['pnpm', ['add', spec]] : has('yarn.lock') ? ['yarn', ['add', spec]]
      : has('bun.lock') || has('bun.lockb') ? ['bun', ['add', spec]] : ['npm', ['install', '--no-audit', '--no-fund', spec]];
    const run = process.platform === 'win32' ? spawnSync([cmd, ...args.map(arg => `"${arg}"`)].join(' '), {cwd: directory, encoding: 'utf8', shell: true})
      : spawnSync(cmd, args, {cwd: directory, encoding: 'utf8'});
    if (run.status !== 0)
      throw fault('INSTALL', (run.stderr || run.stdout || cmd + ' failed').trim().split('\n').slice(-4).join(' '),
        'Check network access or pass a local tarball with `--from <path>`.');
    return cmd;
  }

  async function writeManaged(root, rel, bytes) {
    const path = await destinationPath(root, rel, true);
    const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
    if (stat) {
      if (!stat.isFile() || stat.isSymbolicLink()) throw fault('SETUP', 'Refusing non-regular target file: ' + rel);
      return sha256(await readFile(path)) === sha256(bytes) ? 'kept' : 'preserved';
    }
    const staged = join(dirname(path), '.rapier-add-' + randomBytes(12).toString('hex'));
    const handle = await open(staged, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NOFOLLOW, 0o644);
    try { await handle.writeFile(bytes); } finally { await handle.close(); }
    await rename(staged, path);
    return 'written';
  }

  async function add(argv) {
    const options = setupArguments(argv), target = resolve(options.path);
    await mkdir(target, {recursive: true});
    const directory = await realpath(target), project = readProject(directory);
    const place = options.place || detectPlace(directory, project), plain = ['html', 'agents'].includes(place);
    if (!plain && !project.pkg)
      throw fault('SETUP', 'No package.json in ' + directory + ' for place `' + place + '`', 'Run `npm init -y` first, or omit `' + place + '` for plain HTML.');
    const installed = plain ? 'static' : await installDependency(directory, options.from);
    const done = {written: [], kept: [], preserved: []};
    for (const {rel, bytes} of plannedFiles(directory, place, project)) done[await writeManaged(directory, rel, bytes)].push(rel);
    if (options.json) console.log(JSON.stringify({type: 'add', package: name, version: version(), place, directory, installed, ...done}));
    else console.log(`${name}: configured ${place} in ${directory}` + (done.written.length ? ` (wrote ${done.written.join(', ')})` : '') + (done.preserved.length ? ` (preserved ${done.preserved.join(', ')})` : ''));
  }

  async function remove(argv) {
    const options = setupArguments(argv), target = resolve(options.path);
    if (!existsSync(target)) throw fault('SETUP', 'Directory does not exist: ' + target);
    const directory = await realpath(target), project = readProject(directory);
    const place = options.place || detectPlace(directory, project), removed = [], preserved = [];
    for (const item of plannedFiles(directory, place, project)) {
      const texts = new Set([item.bytes, ...(item.matchers || [])].map(sha256));
      for (const rel of item.removeCandidates || [item.rel]) {
        const path = await destinationPath(directory, rel, false);
        const stat = path && await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
        if (!stat || !stat.isFile() || stat.isSymbolicLink()) continue;
        if (texts.has(sha256(await readFile(path)))) {
          await rm(path);
          await pruneEmptyParents(directory, rel);
          removed.push(rel);
        } else if (rel !== 'index.html') preserved.push(rel);
      }
    }
    if (options.json) console.log(JSON.stringify({type: 'remove', package: name, version: version(), place, directory, removed, preserved}));
    else console.log(`${name}: removed ${removed.length} file(s) from ${directory}` + (preserved.length ? ` (preserved edited ${preserved.join(', ')})` : ''));
  }

  async function main(argv) {
    const [command, ...rest] = argv, run = {add, remove, ...commands}[command];
    try {
      if (argv.includes('--help')) console.log(help);
      else if (run) await run(rest);
      else throw fault('OPTIONS', help, `Run \`npx ${name} add\` in your project directory.`);
    } catch (error) {
      process.exitCode = 1;
      if (argv.includes('--json')) console.log(JSON.stringify({type: 'error', error: {code: error.code || kind + '_ERROR', message: error.message, ...(error.hint ? {hint: error.hint} : {})}}));
      else console.error(error.message + (error.hint ? '\n' + error.hint : ''));
    }
  }
  return {main, fault, help, destinationPath};
}
