import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
const sha256 = value => createHash('sha256').update(value).digest('hex');

export function strictBrowserArgs(argv) {
  const args = []; let enabled = false;
  for (const arg of argv) {
    if (arg === '--chromium-sandbox=true') {
      assert(!enabled, 'Repeated --chromium-sandbox=true'); enabled = true;
    } else {
      assert(!/^--chromium-sandbox(?:=|$)/.test(arg), 'Use the literal --chromium-sandbox=true');
      args.push(arg);
    }
  }
  return {args, enabled};
}

export function strictLaunchOptions(chrome) {
  return {executablePath: chrome, chromiumSandbox: true, args: [], ignoreDefaultArgs: [
    '--enable-unsafe-swiftshader', '--unsafely-disable-devtools-self-xss-warnings', '--disable-dev-shm-usage',
  ]};
}

export function validateSandboxObservation(text) {
  const rows = Object.fromEntries(String(text).split(/\r?\n/).map(line => line.split('\t'))
    .filter(fields => fields.length === 2).map(([name, value]) => [name.trim(), value.trim()]));
  for (const name of ['PID namespaces', 'Network namespaces', 'Seccomp-BPF sandbox'])
    assert.equal(rows[name], 'Yes', 'Actual Chromium sandbox capability required: ' + name);
  assert.equal(rows['Layer 1 Sandbox'], 'Namespace', 'Actual first sandbox layer must be namespace based');
  assert(String(text).includes('You are adequately sandboxed.'), 'Chrome must report adequate actual sandboxing');
  return {status: 'PASS', layer1: rows['Layer 1 Sandbox'], pidNamespaces: rows['PID namespaces'],
    networkNamespaces: rows['Network namespaces'], seccompBpf: rows['Seccomp-BPF sandbox'],
    seccompTsync: rows['Seccomp-BPF sandbox supports TSYNC'] || null, pageSha256: sha256(String(text))};
}

export async function observeStrictBrowser(browser, browserCDP, receipt) {
  let context, primary;
  try {
    receipt.actualVersion = await browserCDP.send('Browser.getVersion');
    assert.equal(receipt.actualVersion.product, 'Chrome/155.0.8059.39', 'Use canonical Chrome for Testing');
    assert.equal(receipt.actualVersion.protocolVersion, '1.3', 'Use the canonical DevTools protocol');
    const command = await browserCDP.send('Browser.getBrowserCommandLine');
    receipt.actualArgv = command.arguments;
    assert(Array.isArray(receipt.actualArgv) && receipt.actualArgv.length, 'Actual Chromium argv must be observable');
    const forbidden = ['--no-sandbox', '--disable-setuid-sandbox', '--disable-web-security', '--ignore-certificate-errors',
      '--enable-unsafe-swiftshader', '--unsafely-disable-devtools-self-xss-warnings', '--disable-dev-shm-usage'];
    assert(!receipt.actualArgv.some(arg => forbidden.some(flag => arg === flag || arg.startsWith(flag + '='))),
      'Unsupported permissive Chromium flag');
    context = await browser.newContext({serviceWorkers: 'block'});
    const page = await context.newPage();
    await page.goto('chrome://sandbox', {waitUntil: 'domcontentloaded', timeout: 10000});
    receipt.sandbox = validateSandboxObservation(await page.locator('body').innerText());
    receipt.status = 'PASS';
  } catch (error) {
    primary = error;
    receipt.status = 'REFUSED'; receipt.reason = 'actual_strict_browser_not_proven';
    throw error;
  } finally {
    if (context) try { await context.close(); }
    catch (error) {
      receipt.status = 'REFUSED'; receipt.cleanupError = String(error);
      if (!primary) throw error;
    }
  }
}
