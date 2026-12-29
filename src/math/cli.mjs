#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import {existsSync, readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {library} from '../packages/add.mjs';

const packed = existsSync(new URL('../skills/rapier-math/SKILL.md', import.meta.url)) && existsSync(new URL('../package.json', import.meta.url));
const root = fileURLToPath(new URL(packed ? '..' : '.', import.meta.url));

function reactTemplate(ts, client) {
  const head = client ? "'use client';\n" : '';
  if (ts) return `${head}import {useEffect, useMemo, useRef} from 'react';
import {render, observe} from 'rapier-math';

export function Equation({source, displayMode = false}: {source: string; displayMode?: boolean}) {
  const ref = useRef<HTMLSpanElement>(null);
  const result = useMemo(() => {
    try { return render(source, {displayMode}); }
    catch { return null; }
  }, [source, displayMode]);
  const svg = result && result.errors.length === 0 ? result.svg : null;
  useEffect(() => {
    if (ref.current && svg) return observe(ref.current);
  }, [svg]);
  if (!svg) return <code>{source}</code>;
  return <span ref={ref} dangerouslySetInnerHTML={{__html: svg}} />;
}
`;
  return `${head}import {useEffect, useMemo, useRef} from 'react';
import {render, observe} from 'rapier-math';

export function Equation({source, displayMode = false}) {
  const ref = useRef(null);
  const result = useMemo(() => {
    try { return render(source, {displayMode}); }
    catch { return null; }
  }, [source, displayMode]);
  const svg = result && result.errors.length === 0 ? result.svg : null;
  useEffect(() => {
    if (ref.current && svg) return observe(ref.current);
  }, [svg]);
  if (!svg) return <code>{source}</code>;
  return <span ref={ref} dangerouslySetInnerHTML={{__html: svg}} />;
}
`;
}

const vueTemplate = ts => `<script setup${ts ? ' lang="ts"' : ''}>
import {computed, nextTick, onBeforeUnmount, onMounted, ref, watch} from 'vue';
import {render, observe} from 'rapier-math';

const props = defineProps({
  source: {type: String, required: true},
  displayMode: {type: Boolean, default: false},
});

const root = ref${ts ? '<HTMLElement | null>' : ''}(null);
let stop = () => {};

const svg = computed(() => {
  try {
    const result = render(props.source, {displayMode: props.displayMode});
    return result.errors.length === 0 ? result.svg : null;
  } catch { return null; }
});

function syncObserver() {
  stop(); stop = () => {};
  if (root.value && svg.value) stop = observe(root.value);
}

onMounted(syncObserver);
watch(svg, () => { nextTick(syncObserver); });
onBeforeUnmount(() => { stop(); stop = () => {}; });
</script>

<template>
  <span v-if="svg" ref="root" v-html="svg"></span>
  <code v-else>{{ props.source }}</code>
</template>
`;

function svelteTemplate(svelte5, ts) {
  if (svelte5) return `<script${ts ? ' lang="ts"' : ''}>
  import {render, observe} from 'rapier-math';

  let {source = '', displayMode = false} = $props();
  let root${ts ? ': HTMLElement | undefined' : ''} = $state();
  let svg = $derived.by(() => {
    try {
      const result = render(source, {displayMode});
      return result.errors.length === 0 ? result.svg : null;
    } catch { return null; }
  });

  $effect(() => {
    if (root && svg) return observe(root);
  });
</script>

{#if svg}
  <span bind:this={root}>{@html svg}</span>
{:else}
  <code>{source}</code>
{/if}
`;
  return `<script>
  import {afterUpdate, onDestroy} from 'svelte';
  import {render, observe} from 'rapier-math';

  export let source = '';
  export let displayMode = false;

  let root;
  let stop = () => {};
  $: svg = (() => {
    try {
      const result = render(source, {displayMode});
      return result.errors.length === 0 ? result.svg : null;
    } catch { return null; }
  })();

  afterUpdate(() => {
    stop(); stop = () => {};
    if (root && svg) stop = observe(root);
  });
  onDestroy(() => { stop(); });
</script>

{#if svg}
  <span bind:this={root}>{@html svg}</span>
{:else}
  <code>{source}</code>
{/if}
`;
}

const ASTRO_TEMPLATE = `---
import {render} from 'rapier-math';

const {source = '', displayMode = false} = Astro.props;
let svg = null;
try {
  const result = render(source, {displayMode});
  if (result.errors.length === 0) svg = result.svg;
} catch {}
---
{svg ? <span data-rapier-equation set:html={svg} /> : <code>{source}</code>}
<script>
  import {observe} from 'rapier-math';
  const stop = observe(document.body);
  addEventListener('pagehide', () => stop(), {once: true});
</script>
`;

function npmTemplate(ts) {
  if (ts) return `import {render, renderToString, parse, fit, observe, type RenderOptions, type RenderResult} from 'rapier-math';
export {render, renderToString, parse, fit, observe};

export function typeset(source: string, options?: RenderOptions): RenderResult {
  return render(source, options);
}
`;
  return `import {render, renderToString, parse, fit, observe} from 'rapier-math';
export {render, renderToString, parse, fit, observe};

export function typeset(source, options) {
  return render(source, options);
}
`;
}

const HTML_TEMPLATE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Equation</title>
<div id="equation"></div>
<script src="./rapier-math.js"></script>
<script>
const source = String.raw\`\\frac{-b\\pm\\sqrt{b^2-4ac}}{2a}\`;
const target = document.querySelector('#equation');
const result = RapierMath.render(source, {displayMode: true});
if (result.errors.length) target.textContent = source;
else {
  target.innerHTML = result.svg;
  const stop = RapierMath.observe(target);
  addEventListener('pagehide', () => stop(), {once: true});
}
</script>
</html>
`;

const version = () => packed ? JSON.parse(readFileSync(root + 'package.json', 'utf8')).version : /version:\s*'([^']+)'/.exec(readFileSync(root + 'classic.js', 'utf8'))[1];
await library({name: 'rapier-math', version, root, component: 'Equation', starter: 'rapier-math',
  page: () => ({'rapier-math.js': readFileSync(root + 'dist/rapier-math.js')}),
  starters: {html: HTML_TEMPLATE, npm: npmTemplate, react: reactTemplate, vue: vueTemplate, svelte: svelteTemplate, astro: ASTRO_TEMPLATE},
}).main(process.argv.slice(2));
