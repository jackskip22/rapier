// SPDX-License-Identifier: MIT
let armed = false, attempts = [];
export function initialize({port}) {
  port.on('message', message => {
    if (message === 'arm') { armed = true; port.postMessage('armed'); }
    else if (message === 'count') port.postMessage({attempts});
  });
  port.unref();
}
export function resolve(specifier, context, next) {
  if (armed && !specifier.startsWith('node:')) {
    attempts.push(specifier);
    throw Object.assign(new Error('offline check: a module was loaded after import: ' + specifier), {code: 'OFFLINE_LOAD'});
  }
  return next(specifier, context);
}

