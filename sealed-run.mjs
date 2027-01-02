import {createCipheriv, createDecipheriv, createHash, generateKeyPairSync, privateDecrypt, publicEncrypt, randomBytes} from 'node:crypto';
import {execFileSync, spawn, spawnSync} from 'node:child_process';
import {cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const PART = 45 << 20, WAIT = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const lock = (key, plain) => { const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', key, iv), body = Buffer.concat([c.update(plain), c.final()]); return Buffer.concat([iv, c.getAuthTag(), body]); };
const open = (key, box) => { const d = createDecipheriv('aes-256-gcm', key, box.subarray(0, 12)); d.setAuthTag(box.subarray(12, 28)); return Buffer.concat([d.update(box.subarray(28)), d.final()]); };
process.env.COPYFILE_DISABLE = '1';
const tar = (folder, names) => execFileSync('tar', ['-czf', '-', '-C', folder, ...names], {maxBuffer: 2 ** 31 - 1});
const untar = (folder, bytes) => { mkdirSync(folder, {recursive: true}); execFileSync('tar', ['-xzf', '-', '-C', folder], {input: bytes, maxBuffer: 2 ** 31 - 1}); };
const at = repo => (repo.includes('://') ? repo : `https://github.com/${repo}`);
const AS = ['-c', 'user.name=rapier.website', '-c', 'user.email=noreply@rapier.website'];

function send(url, branch, files, source) {
  const at = mkdtempSync(join(tmpdir(), 'sealed-')), git = (...args) => execFileSync('git', ['-C', at, ...AS, ...args], {stdio: ['ignore', 'pipe', 'pipe']});
  try {
    git('init', '-q'); if (source) cpSync(source, at, {recursive: true});
    for (const [name, bytes] of Object.entries(files)) { mkdirSync(join(at, name, '..'), {recursive: true}); writeFileSync(join(at, name), bytes); }
    git('add', '-A', '-f'); git('commit', '-qm', 'sealed'); for (let left = 5; ; left--) try { git(...STALLS, '-c', 'push.negotiate=false', 'push', '-q', url, `HEAD:refs/heads/${branch}`); break; } catch (error) { if (!left) throw error; WAIT(5000); }
    return String(git('rev-parse', 'HEAD')).trim();
  } finally { rmSync(at, {recursive: true, force: true}); }
}
const parts = box => Object.fromEntries(Array.from({length: Math.ceil(box.length / PART)}, (_, i) => [`box/${String(i).padStart(4, '0')}`, box.subarray(i * PART, (i + 1) * PART)]));
const STALLS = ['-c', 'http.lowSpeedLimit=1000', '-c', 'http.lowSpeedTime=30'];
function receive(url, branches, until, over) {
  let asked = Date.now(), last = false;
  while (Date.now() < until) {
    const there = String(spawnSync('git', ['ls-remote', url, ...[branches].flat().map(name => `refs/heads/${name}`)]).stdout), branch = [branches].flat().find(name => there.includes(`refs/heads/${name}\n`));
    if (branch) {
      const at = mkdtempSync(join(tmpdir(), 'sealed-'));
      try {
        execFileSync('git', ['-C', at, 'init', '-q']); if (spawnSync('git', ['-C', at, ...STALLS, 'fetch', '-q', '--depth=1', url, `refs/heads/${branch}`]).status !== 0) { console.log('the transfer broke off, once more'); WAIT(3000); continue; } execFileSync('git', ['-C', at, 'checkout', '-q', 'FETCH_HEAD']);
        return Object.fromEntries(readdirSync(join(at, 'box')).sort().map(name => [name, readFileSync(join(at, 'box', name))]));
      } finally { rmSync(at, {recursive: true, force: true}); }
    } else if (last) return null;
    if (over && !last && Date.now() - asked > 60000) { asked = Date.now(); last = over(); }
    WAIT(3000);
  }
  return null;
}
const whole = files => Buffer.concat(Object.keys(files).filter(name => /^\d+$/.test(name)).sort().map(name => files[name]));

async function onRunner() {
  const {SEALED: name, SEALED_MINUTES: minutes, GH_TOKEN: token, GITHUB_REPOSITORY: repo} = process.env, url = process.env.SEALED_URL || `https://x-access-token:${token}@github.com/${repo}`;
  const {publicKey, privateKey} = generateKeyPairSync('rsa', {modulusLength: 3072, publicKeyEncoding: {type: 'spki', format: 'pem'}, privateKeyEncoding: {type: 'pkcs8', format: 'pem'}});
  send(url, `${name}-key`, {'box/key': publicKey}); console.log('waiting for the parcel');
  const got = receive(url, `${name}-in`, Date.now() + 15 * 60000); if (!got) { console.log('no parcel came'); process.exit(1); }
  const keys = privateDecrypt({key: privateKey, oaepHash: 'sha256'}, got.keys), {run, take, back, early, ...first} = JSON.parse(open(keys, got.order)), box = whole(got);
  if (createHash('sha256').update(box).digest('hex') !== first.sha) { console.log('the parcel is not whole'); process.exit(1); }
  const work = mkdtempSync(join(tmpdir(), 'work-')), out = mkdtempSync(join(tmpdir(), 'out-')); untar(work, open(keys, box));
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/TOKEN|^SEALED|^ACTIONS_/.test(key))), began = Date.now();
  const command = spawn('bash', ['-c', `{ ${run}\n} > "$SEALED_OUT/log" 2>&1`], {cwd: work, env: {...env, SEALED_OUT: out}, timeout: minutes * 60000, killSignal: 'SIGKILL', stdio: 'ignore'});
  const soon = early ? setInterval(() => { const file = join(work, early); if (statSync(file, {throwIfNoEntry: false})?.size) { clearInterval(soon); try { send(url, `${name}-early`, {'box/early': lock(Buffer.from(back, 'base64'), readFileSync(file))}); } catch { console.log('the early word did not go'); } } }, 1000) : 0;
  const ran = await new Promise(done => { command.on('error', () => done({status: null, signal: 'never began'})); command.on('exit', (status, signal) => done({status, signal})); }); clearInterval(soon);
  const left = [], keep = from => { const big = statSync(from, {throwIfNoEntry: false}), no = !big || from.endsWith('.xcresult') || big.size > 300e6; if (no) left.push(from.slice(work.length + 1)); return !no; };
  for (const path of take) if (existsSync(join(work, path))) { try { cpSync(join(work, path), join(out, 'took', path), {recursive: true, verbatimSymlinks: true, filter: keep}); } catch (error) { left.push(path + ': ' + error.code); } }
  writeFileSync(join(out, 'end.json'), JSON.stringify({status: ran.status, signal: ran.signal, seconds: Math.round((Date.now() - began) / 1000), left}));
  const back_ = at => send(url, `${name}-out`, parts(lock(Buffer.from(back, 'base64'), tar(out, [at].flat()))));
  try { back_('.'); } catch { back_(['log', 'end.json']); }
  rmSync(work, {recursive: true, force: true}); rmSync(out, {recursive: true, force: true});
  const bare = mkdtempSync(join(tmpdir(), 'sealed-')), drop = (...ends) => spawnSync('git', ['-C', bare, 'push', '-q', url, ...ends.map(end => `:refs/heads/${name}${end}`)], {stdio: 'ignore'});
  spawnSync('git', ['-C', bare, 'init', '-q']); drop('-key', '-in', '-early', '');
  receive(url, `${name}-read`, Date.now() + 10 * 60000); drop('-out', '-read');
  console.log(ran.status === 0 ? 'passed' : 'failed'); process.exit(ran.status === 0 ? 0 : 1);
}

onRunner();
