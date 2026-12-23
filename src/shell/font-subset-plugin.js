// SPDX-License-Identifier: AGPL-3.0-only
(function () {
  'use strict';
  const resources = /* RAPIER_FONT_SUBSET_RESOURCES */ null;
  let provider, fallbackProvider, scriptPromise, worker = null, seq = 0, chain = Promise.resolve();
  const bridge = '\n;self.onmessage=e=>{const d=e.data;if(!d||!d.id)return;Promise.resolve().then(()=>self.RapierFontSubset.subset(d.bytes,d.characters,d.options)).then(r=>{if(r instanceof Uint8Array){const out=r.byteOffset===0&&r.byteLength===r.buffer.byteLength?r:r.slice();self.postMessage({id:d.id,bytes:out},[out.buffer]);}else{self.postMessage({id:d.id,value:r===undefined?null:r});}},err=>{self.postMessage({id:d.id,error:String(err&&err.message||err),name:String(err&&err.name||"Error"),code:err&&err.code});});};';
  const dropWorker = target => {
    if (worker === target) worker = null;
    try { target?.terminate(); } catch (_) {}
  };
  const runInWorker = async (fullScript, bytes, characters, options) => {
    const exec = async () => {
      if (!worker || worker.mode === 'closed') {
        worker = globalThis.RapierWorkerExecution.createWorkerExecution({
          name: 'rapier-font-subset',
          source: () => fullScript,
        });
      }
      const current = worker;
      await current.ready;
      return new Promise((resolve, reject) => {
        const id = ++seq;
        let settled = false;
        const finish = (val, err, drop) => {
          if (settled) return;
          settled = true;
          current.onmessage = null;
          current.onerror = null;
          current.onmessageerror = null;
          if (drop) dropWorker(current);
          if (err) reject(err);
          else resolve(val);
        };
        current.onerror = ev => finish(null, ev?.error || new Error(ev?.message || 'The verified font subsetter could not start.'), true);
        current.onmessageerror = () => finish(null, new Error('The verified font subsetter returned unreadable data.'), true);
        current.onmessage = ev => {
          const msg = ev?.data;
          if (!msg || msg.id !== id) return;
          if (msg.error !== undefined) {
            const err = new Error(msg.error);
            err.name = msg.name || 'Error';
            if (msg.code !== undefined) err.code = msg.code;
            finish(null, err, false);
            return;
          }
          finish(msg.bytes instanceof Uint8Array ? msg.bytes : msg.value, null, false);
        };
        const copy = Uint8Array.from(bytes);
        current.postMessage({id, bytes: copy, characters, options}, [copy.buffer]);
      });
    };
    const next = chain.then(exec, exec);
    chain = next.catch(() => {});
    return next;
  };
  globalThis.RapierFontSubsetPlugin = Object.freeze({
    async subset(bytes, characters, options) {
      const canWorker = typeof globalThis.RapierWorkerExecution?.createWorkerExecution === 'function';
      provider ||= RapierPluginLoader.files({key: 'font-subset', noun: 'font subsetter', dash: ' — ',
        version: resources.version, files: resources.files,
        missing: 'The verified font subsetter could not start.',
        ...(canWorker ? {} : {usable: () => !!globalThis.RapierFontSubset?.subset})});
      if (!provider.installed) {
        try {
          if (globalThis.navigator?.onLine === false) {
            await provider.check();
            if (!provider.installed) return bytes;
          } else await provider.install();
        } catch (_) { return bytes; }
      }
      if (!canWorker || typeof provider.bytes !== 'function') {
        return globalThis.RapierFontSubset.subset(bytes, characters, options);
      }
      if (!scriptPromise) {
        scriptPromise = Promise.resolve(provider.bytes()).then(map => {
          const name = resources.files[0].name;
          const raw = map instanceof Uint8Array ? map
            : map instanceof Map ? map.get(name)
            : Array.isArray(map) ? (map[0]?.bytes || map[0])
            : map && (map[name] || Object.values(map)[0]);
          if (!(raw instanceof Uint8Array)) throw new Error('The verified font subsetter could not start.');
          return new TextDecoder().decode(raw) + bridge;
        }).catch(err => { scriptPromise = null; throw err; });
      }
      try {
        const fullScript = await scriptPromise;
        return await runInWorker(fullScript, bytes, characters, options);
      } catch (err) {
        if (err?.code === 'worker_startup_refused') {
          fallbackProvider ||= RapierPluginLoader.files({key: 'font-subset', noun: 'font subsetter', dash: ' — ',
            version: resources.version, files: resources.files,
            missing: 'The verified font subsetter could not start.', usable: () => !!globalThis.RapierFontSubset?.subset});
          if (!fallbackProvider.installed) {
            try { await fallbackProvider.install(); } catch (_) { return bytes; }
          }
          return globalThis.RapierFontSubset.subset(bytes, characters, options);
        }
        throw err;
      }
    },
  });
})();
