// SPDX-License-Identifier: AGPL-3.0-only
import {VISUAL_LIMITS, visualDimensions} from './visual-limits.mjs';
import {_rapierDrawBuildSVG, _rapierDrawShapePolygon} from '../draw/core.mjs';
import {sanitizeSvgText, decodeDataImage, inspectRaster, inspectJPEGXL} from '../images/assets.mjs';
import {portablePaintPNG} from '../images/paint-raster.mjs';
import {needFrameYield, yieldToFrame} from '../kit/render-work.mjs';

const DOM_BYTES = 16 * 1024 * 1024;
const SVG = 'http://www.w3.org/2000/svg', XHTML = 'http://www.w3.org/1999/xhtml';
const error = code => Object.assign(new Error(code), {code});
const intersects = (a, b) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;

async function loadImage(window, url, signal) {
  const image = new window.Image();
  await new Promise((resolve, reject) => {
    const cleanup = () => { image.onload = null; image.onerror = null; signal.removeEventListener('abort', aborted); };
    const aborted = () => { cleanup(); image.src = ''; reject(signal.reason || error('cancelled')); };
    image.onload = () => { cleanup(); resolve(); };
    image.onerror = () => { cleanup(); reject(error('visual_render_unavailable')); };
    signal.addEventListener('abort', aborted, {once: true});
    image.src = url;
    if (signal.aborted) aborted();
  });
  return image;
}

function encodeCanvas(canvas, check, imageBudget) {
  const originalWidth = canvas.width, originalHeight = canvas.height;
  let width = originalWidth, height = originalHeight, surface = canvas, resized;
  try {
    for (;;) {
      check();
      const url = surface.toDataURL('image/png');
      check();
      if (!url.startsWith('data:image/png;base64,')) throw error('visual_render_unavailable');
      const data = url.slice('data:image/png;base64,'.length), image = {mimeType: 'image/png', data, width, height};
      const decodedBytes = data.length / 4 * 3 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
      const maxChars = Math.min(Math.floor(VISUAL_LIMITS.imageBytes / 3) * 4,
        imageBudget ? imageBudget(image) : Infinity);
      if (decodedBytes <= VISUAL_LIMITS.imageBytes && data.length <= maxChars) return image;
      if (!(maxChars > 0) || width === 1 && height === 1) throw error('visual_too_large');
      const scale = Math.min(0.85, Math.sqrt(maxChars / data.length) * 0.9);
      width = Math.max(1, Math.floor(width * scale)); height = Math.max(1, Math.floor(height * scale));
      resized ||= canvas.ownerDocument.createElement('canvas');
      resized.width = width; resized.height = height;
      const context = resized.getContext('2d');
      if (!context) throw error('visual_render_unavailable');
      context.imageSmoothingEnabled = true; context.imageSmoothingQuality = 'high';
      context.drawImage(canvas, 0, 0, originalWidth, originalHeight, 0, 0, width, height);
      surface = resized;
    }
  } finally {
    if (resized) { resized.width = 0; resized.height = 0; }
  }
}

export async function captureDrawing({recipe, clip, signal, current, imageBudget, detail = false}) {
  const document = globalThis.document, window = document?.defaultView;
  if (!document || !window) throw error('visual_render_unavailable');
  if (!clip || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(clip[key])) ||
      clip.width <= 0 || clip.height <= 0) throw error('visual_target_unavailable');
  const outputWidth = clip.outputWidth ?? VISUAL_LIMITS.edge, outputHeight = clip.outputHeight ?? VISUAL_LIMITS.edge;
  if (!Number.isFinite(outputWidth) || !Number.isFinite(outputHeight) || outputWidth <= 0 || outputHeight <= 0)
    throw error('visual_target_unavailable');
  const controller = new AbortController(), cancelled = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancelled, {once: true});
  if (signal?.aborted) cancelled();
  const timeout = window.setTimeout(() => controller.abort(error('visual_capture_expired')), 15000);
  const check = () => {
    if (controller.signal.aborted) throw controller.signal.reason || error('cancelled');
    if (current?.() === false) throw error('visual_target_changed');
  };
  let canvas;
  try {
    check();
    const rendered = _rapierDrawBuildSVG(recipe, undefined, true);
    if (!rendered) throw error('visual_target_unavailable');
    if (new TextEncoder().encode(rendered).byteLength > DOM_BYTES) throw error('visual_too_large');
    const parsed = new window.DOMParser().parseFromString(sanitizeSvgText(rendered), 'image/svg+xml');
    const svg = parsed.documentElement;
    if (parsed.querySelector('parsererror') || svg?.namespaceURI !== SVG || svg.localName !== 'svg')
      throw error('visual_render_unavailable');
    for (const metadata of [...svg.querySelectorAll('metadata')]) metadata.remove();
    const resources = new Map();
    let sourcePixels = 0;
    for (const node of svg.querySelectorAll('image,feImage')) {
      const url = node.getAttribute('href') || node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (!url) continue;
      let resource = resources.get(url);
      if (!resource) {
        if (!/^data:image\/(?:png|jxl);base64,/.test(url)) throw error('visual_resources_unavailable');
        let header;
        try {
          const bytes = decodeDataImage(url);
          header = url.startsWith('data:image/jxl;') ? inspectJPEGXL(bytes) : inspectRaster(bytes);
        } catch (failure) {
          throw error(['JXL_SIZE', 'JXL_DIMENSIONS', 'RASTER_SIZE', 'RASTER_DIMENSIONS'].includes(failure?.code)
            ? 'visual_too_large' : 'visual_resources_unavailable');
        }
        sourcePixels += header.width * header.height;
        if (sourcePixels > VISUAL_LIMITS.pixels * 4) throw error('visual_too_large');
        let decoded, display = url;
        try { decoded = await loadImage(window, display, controller.signal); }
        catch {
          check();
          if (!url.startsWith('data:image/jxl;')) throw error('visual_resources_unavailable');
          try {
            display = await portablePaintPNG(url, {signal: controller.signal});
            check();
            if (!display) throw error('visual_resources_unavailable');
            decoded = await loadImage(window, display, controller.signal);
          } catch { check(); throw error('visual_resources_unavailable'); }
        }
        check();
        if (decoded.naturalWidth !== header.width || decoded.naturalHeight !== header.height)
          throw error('visual_resources_unavailable');
        resource = {url: display, ...header}; resources.set(url, resource);
      }
      if (resource.url !== url) {
        node.setAttribute('href', resource.url);
        node.removeAttributeNS('http://www.w3.org/1999/xlink', 'href');
      }
    }
    let density = 1;
    for (const shape of recipe.shapes || []) {
      if (shape.recognized !== 'paint' || !shape.raster) continue;
      const frame = _rapierDrawShapePolygon(shape, recipe), header = resources.get(shape.raster);
      const px = shape.paint?.px || (header && [header.width, header.height]);
      if (!frame || !px) continue;
      const w = shape.geom.w || Math.hypot(frame[1][0] - frame[0][0], frame[1][1] - frame[0][1]);
      const h = shape.geom.h || Math.hypot(frame[3][0] - frame[0][0], frame[3][1] - frame[0][1]);
      if (!(w > 0) || !(h > 0)) throw error('visual_target_unavailable');
      density = Math.max(density, px[0] / w, px[1] / h);
    }
    const nativeWidth = Math.max(1, Math.ceil(clip.width * density)), nativeHeight = Math.max(1, Math.ceil(clip.height * density));
    if (!Number.isSafeInteger(nativeWidth) || !Number.isSafeInteger(nativeHeight)) throw error('visual_too_large');
    let scale = Math.min(detail ? density : 1, Math.min(outputWidth, VISUAL_LIMITS.edge) / clip.width,
      Math.min(outputHeight, VISUAL_LIMITS.edge) / clip.height);
    const area = clip.width * scale * (clip.height * scale);
    if (area > VISUAL_LIMITS.pixels) scale *= Math.sqrt(VISUAL_LIMITS.pixels / area);
    const width = Math.max(1, Math.floor(clip.width * scale)), height = Math.max(1, Math.floor(clip.height * scale));
    if (!visualDimensions(width, height)) throw error('visual_too_large');
    svg.setAttribute('viewBox', `${clip.x} ${clip.y} ${clip.width} ${clip.height}`);
    svg.setAttribute('width', String(width)); svg.setAttribute('height', String(height));
    const serialized = new window.XMLSerializer().serializeToString(svg);
    if (new TextEncoder().encode(serialized).byteLength > DOM_BYTES) throw error('visual_too_large');
    const image = await loadImage(window, 'data:image/svg+xml;charset=utf-8,' + encodeURI(serialized).replace(/[!'()*#&]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase()), controller.signal);
    check();
    canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw error('visual_render_unavailable');
    context.drawImage(image, 0, 0);
    const described = image => ({...image, nativeWidth, nativeHeight, reduced: image.width < nativeWidth || image.height < nativeHeight});
    return described(encodeCanvas(canvas, check, imageBudget ? image => imageBudget(described(image)) : undefined));
  } catch (failure) {
    if (signal?.aborted) throw error('cancelled');
    if (controller.signal.aborted) throw error('visual_capture_expired');
    if (failure?.code) throw failure;
    throw error('visual_resources_unavailable');
  } finally {
    window.clearTimeout(timeout);
    signal?.removeEventListener('abort', cancelled);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
  }
}

function fitVisual(clip, scale) {
  const sourceWidth = Math.ceil(clip?.width), sourceHeight = Math.ceil(clip?.height);
  if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1 ||
      !Number.isFinite(clip?.x) || !Number.isFinite(clip?.y)) throw error('visual_target_unavailable');
  if (!Number.isFinite(scale) || scale <= 0) throw error('visual_target_unavailable');
  const captureScale = Math.min(scale, VISUAL_LIMITS.edge / sourceWidth, VISUAL_LIMITS.edge / sourceHeight,
    Math.sqrt(VISUAL_LIMITS.pixels / (sourceWidth * sourceHeight)));
  const width = Math.max(1, Math.floor(sourceWidth * captureScale)), height = Math.max(1, Math.floor(sourceHeight * captureScale));
  if (!visualDimensions(width, height)) throw error('visual_too_large');
  return {sourceWidth, sourceHeight, captureScale, width, height};
}

const sharedDefaultsByDoc = new WeakMap();

async function mountVisual(root, {clip, signal, current, frame, deferPixels = false, imageScale = 1}) {
  const document = root?.ownerDocument, window = document?.defaultView;
  if (!document || !window || !root.isConnected) throw error('visual_render_unavailable');
  const sourceWidth = Math.ceil(clip?.width), sourceHeight = Math.ceil(clip?.height);
  if (!Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1 ||
      !Number.isFinite(clip?.x) || !Number.isFinite(clip?.y)) throw error('visual_target_unavailable');
  const controller = new AbortController(), cancelled = () => controller.abort(signal?.reason);
  signal?.addEventListener('abort', cancelled, {once: true});
  if (signal?.aborted) cancelled();
  let timer = 0;
  const arm = () => { window.clearTimeout(timer); timer = window.setTimeout(() => controller.abort(error('visual_capture_expired')), 15000); };
  const disarm = () => window.clearTimeout(timer);
  const state = {imageScale};
  const fonts = new Set(), pseudos = [], references = new Map(), deferred = [], deferredSvg = [];
  let cloneSequence = 0, sourceBytes = 0, baseBytes = 0, sourcePixels = 0, clone = null, closed = false;
  let contentWidth = 0, contentHeight = 0, staticXml = '';
  const serializer = new window.XMLSerializer();
  const check = () => {
    if (controller.signal.aborted) throw controller.signal.reason || error('cancelled');
    if (!root.isConnected || current?.() === false) throw error('document_changed');
  };
  const fail = failure => {
    if (signal?.aborted) throw error('cancelled');
    if (controller.signal.aborted) throw error('visual_capture_expired');
    if (failure?.code) throw failure;
    throw error('visual_resources_unavailable');
  };
  const screenBox = region => {
    const screenRoot = root.getBoundingClientRect();
    const left = screenRoot.left + region.x - root.scrollLeft, top = screenRoot.top + region.y - root.scrollTop;
    return {left, top, right: left + Math.ceil(region.width), bottom: top + Math.ceil(region.height)};
  };
  const charge = text => {
    sourceBytes += new TextEncoder().encode(text).byteLength;
    if (sourceBytes > DOM_BYTES) throw error('visual_too_large');
    return text;
  };
  const toData = async blob => {
    check();
    if (blob.size > DOM_BYTES) throw error('visual_too_large');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    check();
    return `data:${blob.type || 'application/octet-stream'};base64,${bytes.toBase64()}`;
  };
  const inlineUrl = async url => {
    if (/^data:/i.test(url)) return url;
    if (url.startsWith(document.URL.split('#')[0] + '#')) url = url.slice(url.indexOf('#'));
    if (url.startsWith('#')) {
      const scope = root.getRootNode(), id = decodeURIComponent(url.slice(1));
      const target = (typeof scope.getElementById === 'function' && scope.getElementById(id)) || document.getElementById(id);
      if (!target || target.namespaceURI !== SVG) throw error('visual_resources_unavailable');
      references.set(url, target);
      return url;
    }
    if (!url.startsWith('blob:')) throw error('visual_resources_unavailable');
    const response = await window.fetch(url, {signal: controller.signal});
    if (!response.ok) throw error('visual_resources_unavailable');
    return toData(await response.blob());
  };
  const inlineCss = async value => {
    const urls = [...value.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)];
    for (const match of urls) {
      const url = (match[1] ?? match[2] ?? match[3]).trim();
      value = value.replace(match[0], `url("${(await inlineUrl(url)).replaceAll('"', '%22')}")`);
    }
    return value;
  };
  let scratch = null;
  let docCache = sharedDefaultsByDoc.get(document);
  if (!docCache) {
    docCache = {props: null, placedMask: null, tags: new Map(), fontRules: new WeakMap()};
    sharedDefaultsByDoc.set(document, docCache);
  }
  const placed = /^(?:width|height|inline-size|block-size|perspective-origin|transform-origin)$/;
  const ensureProps = sample => {
    if (!docCache.props) {
      const base = Array.from(sample).filter(p => !p.startsWith('--'));
      docCache.props = base;
      docCache.placedMask = Uint8Array.from(base, p => placed.test(p) ? 1 : 0);
    }
    return docCache.props;
  };
  const defaultStyle = source => {
    const key = source.namespaceURI + ' ' + source.localName;
    let values = docCache.tags.get(key);
    if (values) return values;
    if (!scratch) {
      scratch = document.createElement('iframe');
      scratch.setAttribute('aria-hidden', 'true');
      scratch.style.cssText = 'position:fixed;left:-100000px;top:0;width:800px;height:600px;border:0;visibility:hidden;pointer-events:none';
      document.body.append(scratch);
      scratch.contentDocument.open(); scratch.contentDocument.write('<!doctype html><html><body></body></html>'); scratch.contentDocument.close();
      ensureProps(scratch.contentWindow.getComputedStyle(scratch.contentDocument.body));
    }
    const holder = source.namespaceURI === SVG ? scratch.contentDocument.body.appendChild(scratch.contentDocument.createElementNS(SVG, 'svg')) : null;
    const element = source.namespaceURI === SVG ? scratch.contentDocument.createElementNS(SVG, source.localName) : scratch.contentDocument.createElement(source.localName);
    (holder || scratch.contentDocument.body).append(element);
    const computed = scratch.contentWindow.getComputedStyle(element);
    const props = ensureProps(computed);
    values = new Array(props.length);
    for (let i = 0; i < props.length; i++) values[i] = computed.getPropertyValue(props[i]);
    if (holder) holder.remove(); else element.remove();
    docCache.tags.set(key, values);
    return values;
  };
  const readValues = style => {
    const props = ensureProps(style), len = props.length, total = style.length;
    const std = new Array(len);
    for (let i = 0; i < len; i++) std[i] = style.getPropertyValue(props[i]);
    let vars = null;
    if (total > len) {
      vars = new Map();
      for (let i = len; i < total; i++) {
        const p = style[i];
        if (p && p.startsWith('--')) vars.set(p, style.getPropertyValue(p));
      }
    }
    return {std, vars};
  };
  const copyStyle = async (source, destination, pseudo, preComputed = null, parentValues = null) => {
    const style = preComputed || window.getComputedStyle(source, pseudo);
    if (!pseudo) for (const family of style.fontFamily.split(',')) fonts.add(family.trim().replace(/^['"]|['"]$/g, ''));
    const parent = pseudo ? (parentValues || readValues(window.getComputedStyle(source)))
      : source !== root && source.parentElement ? (parentValues || readValues(window.getComputedStyle(source.parentElement))) : null;
    const defaults = parent && !pseudo ? defaultStyle(source) : null;
    const props = ensureProps(style), placedMask = docCache.placedMask, len = props.length, total = style.length;
    const std = !pseudo ? new Array(len) : null;
    let vars = null;
    if (total >= len && (len === 0 || style[0] === props[0] && style[len - 1] === props[len - 1])) {
      for (let i = 0; i < len; i++) {
        if (i === 192 && needFrameYield(2.5)) { await yieldToFrame(); check(); }
        const property = props[i];
        let value = style.getPropertyValue(property);
        if (std) std[i] = value;
        if (defaults && !placedMask[i] && value === defaults[i] && value === parent.std[i]) continue;
        if (value.includes('url(')) value = await inlineCss(value);
        destination.setProperty(property, value, style.getPropertyPriority(property));
      }
      if (total > len) {
        if (!pseudo) vars = new Map();
        for (let i = len; i < total; i++) {
          const property = style[i];
          let value = style.getPropertyValue(property);
          if (vars) vars.set(property, value);
          if (parent && property.startsWith('--') && value === (parent.vars?.get(property) ?? '')) continue;
          if (value.includes('url(')) value = await inlineCss(value);
          destination.setProperty(property, value, style.getPropertyPriority(property));
        }
      }
    } else {
      for (const property of style) {
        let value = style.getPropertyValue(property);
        if (property.startsWith('--')) {
          if (!pseudo) (vars ||= new Map()).set(property, value);
          if (parent && value === (parent.vars?.get(property) ?? '')) continue;
        } else {
          const idx = props.indexOf(property);
          if (std && idx >= 0) std[idx] = value;
          if (defaults && idx >= 0 && !placedMask[idx] && value === defaults[idx] && value === parent.std[idx]) continue;
        }
        if (value.includes('url(')) value = await inlineCss(value);
        destination.setProperty(property, value, style.getPropertyPriority(property));
      }
    }
    for (const property of ['counter-reset', 'counter-increment', 'counter-set']) destination.setProperty(property, style.getPropertyValue(property));
    destination.setProperty('animation', 'none', 'important');
    destination.setProperty('transition', 'none', 'important');
    return std ? {std, vars} : null;
  };
  const raster = (source, whole) => {
    check();
    const bounds = source.getBoundingClientRect();
    const naturalWidth = source.naturalWidth || source.width, naturalHeight = source.naturalHeight || source.height;
    if (!naturalWidth || !naturalHeight) throw error('visual_resources_unavailable');
    const scale = Math.min(Math.max(bounds.width / naturalWidth, bounds.height / naturalHeight) * state.imageScale,
      VISUAL_LIMITS.edge / naturalWidth, VISUAL_LIMITS.edge / naturalHeight,
      Math.sqrt(VISUAL_LIMITS.pixels / (naturalWidth * naturalHeight)));
    const w = whole?.[0] || Math.max(1, Math.floor(naturalWidth * scale)), h = whole?.[1] || Math.max(1, Math.floor(naturalHeight * scale));
    if (!visualDimensions(w, h)) throw error('visual_too_large');
    sourcePixels += w * h;
    if (sourcePixels > VISUAL_LIMITS.pixels * 4) throw error('visual_too_large');
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    try {
      const context = canvas.getContext('2d');
      if (!context) throw error('visual_render_unavailable');
      context.drawImage(source, 0, 0, w, h);
      const data = canvas.toDataURL('image/png');
      if (!data.startsWith('data:image/png;base64,')) throw error('visual_render_unavailable');
      return charge(data);
    } catch (failure) {
      if (failure?.code) throw failure;
      throw error('visual_resources_unavailable');
    } finally { canvas.width = 0; canvas.height = 0; }
  };
  const drawing = (source, computed) => {
    const [x = '50%', y = x] = computed.objectPosition.split(' '), side = (at, axis) => axis + (parseFloat(at) < 25 ? 'Min' : parseFloat(at) > 75 ? 'Max' : 'Mid');
    const box = document.createElementNS(SVG, 'svg'), image = document.createElementNS(SVG, 'image'), fit = computed.objectFit;
    box.setAttribute('class', source.getAttribute('class') || '');
    image.setAttribute('width', '100%'); image.setAttribute('height', '100%');
    const {width, height} = source.getBoundingClientRect(), w = source.naturalWidth || source.width, h = source.naturalHeight || source.height;
    image.setAttribute('preserveAspectRatio', fit === 'fill' || Math.abs(width / w * h - height) < 1 ? 'none' : side(x, 'x') + side(y, 'Y') + (fit === 'cover' ? ' slice' : ' meet'));
    box.append(image); return box;
  };
  let screenClip, cloneSteps = 0;
  const cloneNode = async (source, top = false, parentValues = null) => {
    check();
    if (source.nodeType === 3) {
      if ((++cloneSteps & 31) === 0 && needFrameYield(2.5)) { await yieldToFrame(); check(); }
      return document.createTextNode(charge(source.nodeValue || ''));
    }
    if (needFrameYield(2.5)) { await yieldToFrame(); check(); }
    if (source.nodeType !== 1 || source.matches('script,style,link,template,metadata,input[type="hidden"],[data-rapier-asset-record]')) return null;
    const computed = window.getComputedStyle(source);
    const svgNode = source.namespaceURI === SVG;
    const definition = svgNode && source.closest('defs,marker,clipPath,mask,linearGradient,radialGradient,filter,symbol,pattern');
    const hiddenViewport = (svgNode && source.localName === 'svg' || source.localName === 'img') && computed.visibility === 'hidden' && !definition;
    if (!definition && (computed.display === 'none' || computed.visibility === 'hidden' && !hiddenViewport)) return null;
    const bounds = source.getBoundingClientRect();
    if (!svgNode && source !== root && !bounds.width && !bounds.height && computed.display !== 'contents' && !source.matches('[data-rapier-typography-break]')) return null;
    const emptyDormant = source._rapierUnrendered === true && !source.childNodes.length && (!bounds.width || !bounds.height);
    const omitted = hiddenViewport || emptyDormant || (top || source.matches('img,canvas,svg')) && !definition && source !== root && !intersects(bounds, screenClip);
    if (!omitted && source._rapierUnrendered === true) throw error('visual_resources_unavailable');
    if (!omitted && source.matches('.math-placeholder,.diagram-block:not([data-diagram-state="ready"]),[data-rapier-remote-src],[data-rapier-asset-state="waiting"],[data-rapier-asset-state="loading"],[data-rapier-asset-state="error"]'))
      throw error('visual_resources_unavailable');
    if (!omitted && source.matches('video,audio,iframe,object,embed')) throw error('visual_resources_unavailable');
    const isCanvas = source.localName === 'canvas';
    const hiddenImage = hiddenViewport && source.localName === 'img';
    const picture = !omitted && (isCanvas || source.localName === 'img');
    const copy = hiddenImage ? document.createElement('span') : picture ? drawing(source, computed) : source.cloneNode(false);
    for (const attr of [...copy.attributes]) if (/^on/i.test(attr.name) ||
      ['src', 'srcset', 'href', 'xlink:href', 'action', 'formaction', 'autofocus', 'contenteditable', 'tabindex',
        'data-rapier-image-url', 'data-rapier-image-source', 'data-rapier-image-alt-source', 'data-diagram-src',
        'data-math-src', 'data-rapier-source'].includes(attr.name)) copy.removeAttribute(attr.name);
    const myValues = await copyStyle(source, copy.style, null, computed, parentValues);
    const pieces = svgNode || /^(?:inline|contents)$/.test(computed.display) ? [] : source.getClientRects();
    if (pieces.length > 1 && /^(?:inline-)?table(?:$|-row-group$|-header-group$|-footer-group$)/.test(computed.display)) copy.style.setProperty('height', 'auto', 'important');
    else if (pieces.length > 1) {
      const edges = computed.boxSizing === 'border-box' ? 0 : ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((sum, name) => sum + (parseFloat(computed[name]) || 0), 0);
      const whole = Array.from(pieces).reduce((sum, piece) => sum + piece.height, 0) - edges;
      if (parseFloat(computed.height) < whole - 1) copy.style.setProperty('height', whole + 'px', 'important');
    }
    if (hiddenViewport) {
      if (hiddenImage && computed.display === 'inline') copy.style.setProperty('display', 'inline-block', 'important');
      return copy;
    }
    if (omitted) {
      copy.style.setProperty('box-sizing', 'border-box', 'important');
      copy.style.setProperty('height', `${bounds.height}px`, 'important');
      copy.style.setProperty('width', `${bounds.width}px`, 'important');
      copy.style.setProperty('visibility', 'hidden', 'important');
      return copy;
    }
    if (picture) {
      if (source.localName === 'img' && (!source.complete || !source.naturalWidth || !source.naturalHeight)) throw error('visual_resources_unavailable');
      deferred.push({clone: copy, source, bounds, fit: computed.objectFit});
    } else if (source.namespaceURI === SVG && ['image', 'use'].includes(source.localName)) {
      const href = source.getAttribute('href') || source.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
      if (href && deferPixels && !definition && /^(?:data:|blob:)/i.test(href)) deferredSvg.push({clone: copy, href, bounds});
      else if (href) copy.setAttribute('href', charge(await inlineUrl(href)));
    }
    if (source.localName === 'textarea') copy.textContent = source.value;
    else if (source.localName === 'input') {
      copy.setAttribute('value', source.value);
      if (source.checked) copy.setAttribute('checked', ''); else copy.removeAttribute('checked');
    } else if (!isCanvas) {
      for (const child of source.childNodes) {
        const copied = await cloneNode(child, source === root, myValues);
        if (copied) copy.append(copied);
      }
    }
    if (source.scrollTop || source.scrollLeft) {
      if (source !== root) throw error('visual_resources_unavailable');
    }
    if (needFrameYield(2.5)) { await yieldToFrame(); check(); }
    const className = `rapier-visual-${++cloneSequence}`;
    for (const pseudo of ['::before', '::after', ...(computed.display.includes('list-item') ? ['::marker'] : [])]) {
      const pseudoStyle = window.getComputedStyle(source, pseudo), content = pseudoStyle.content;
      if (!content || content === 'none' || content === 'normal' && pseudo !== '::marker') continue;
      copy.classList.add(className);
      const holder = document.createElement('span');
      await copyStyle(source, holder.style, pseudo, pseudoStyle, myValues);
      pseudos.push(charge(`.${className}${pseudo}{${holder.style.cssText}}`));
    }
    charge(copy.style.cssText);
    return copy;
  };
  const fontCss = async () => {
    const kept = [];
    let scanned = 0;
    const visit = async rules => {
      for (const rule of rules) {
        if ((++scanned & 63) === 0 && needFrameYield(2.5)) { await yieldToFrame(); check(); }
        if (rule.type === 5) {
          let cached = docCache.fontRules.get(rule);
          const family = cached ? cached.family : rule.style.getPropertyValue('font-family').replace(/^['"]|['"]$/g, '');
          if (fonts.has(family)) {
            if (!cached) {
              const raw = rule.cssText;
              if (!/url\(\s*['"]?(?:blob:|#)/i.test(raw)) {
                cached = {family, text: raw};
                docCache.fontRules.set(rule, cached);
              }
            }
            if (needFrameYield(2)) { await yieldToFrame(); check(); }
            kept.push(charge(cached ? cached.text : await inlineCss(rule.cssText)));
          }
        } else if (rule.cssRules) await visit(rule.cssRules);
      }
    };
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { throw error('visual_resources_unavailable'); }
      await visit(rules);
    }
    return kept.join('\n');
  };
  const releasePictures = () => {
    for (const item of deferred) item.clone.firstChild.removeAttribute('href');
    for (const item of deferredSvg) item.clone.removeAttribute('href');
  };
  let cleanCloneBytes = 0, encodedStaticXml = '', encodedCleanCloneXml = '';
  const encodeChunked = async xml => {
    if (xml.length <= 131072) return encodeURIComponent(xml);
    const parts = [];
    for (let at = 0; at < xml.length;) {
      let end = Math.min(xml.length, at + 131072);
      if (end < xml.length) {
        const code = xml.charCodeAt(end - 1);
        if (code >= 0xd800 && code <= 0xdbff) end--;
      }
      parts.push(encodeURIComponent(xml.slice(at, end)));
      at = end;
      if (needFrameYield(3.5)) { await yieldToFrame(); check(); }
    }
    return parts.join('');
  };
  const close = () => {
    if (closed) return;
    closed = true;
    disarm();
    signal?.removeEventListener('abort', cancelled);
    releasePictures();
    scratch?.remove(); scratch = null;
    clone = null;
    cleanCloneBytes = 0; encodedStaticXml = encodedCleanCloneXml = '';
    deferred.length = 0;
    deferredSvg.length = 0;
  };
  const draw = async ({clip: region, transparent = false, scale = 1, pixels = false, imageBudget}) => {
    let canvas, context, image;
    arm();
    try {
      check();
      const fitted = fitVisual(region, scale);
      state.imageScale = fitted.captureScale;
      const regionBox = screenBox(region), shown = deferred.filter(item => intersects(item.bounds, regionBox));
      const across = fitted.width / (regionBox.right - regionBox.left), down = fitted.height / (regionBox.bottom - regionBox.top);
      const shoot = async (marks = [], color = '') => {
        sourceBytes = baseBytes;
        sourcePixels = 0;
        releasePictures();
        let hydratedPictures = false;
        for (const item of shown) {
          if (needFrameYield(2.5)) { await yieldToFrame(); check(); }
          if (marks.includes(item)) { item.own = item.clone.style.cssText; item.clone.style.setProperty('background', color, 'important'); }
          else {
            const {left, top, right, bottom} = item.bounds, side = (from, to, origin) => Math.round(to - origin) - Math.round(from - origin), face = item.clone.firstChild;
            const whole = across === 1 && down === 1 && face.getAttribute('preserveAspectRatio') === 'none' && [side(left, right, regionBox.left), side(top, bottom, regionBox.top)];
            face.style.imageRendering = whole ? 'pixelated' : 'auto'; face.setAttribute('href', raster(item.source, whole));
          }
          hydratedPictures = true;
        }
        for (const item of deferredSvg) {
          if (!intersects(item.bounds, regionBox)) continue;
          check();
          if (needFrameYield(2.5)) { await yieldToFrame(); check(); }
          item.clone.setAttribute('href', charge(await inlineUrl(item.href)));
          hydratedPictures = true;
        }
        let encodedClone, cloneBytes = cleanCloneBytes;
        if (!hydratedPictures && encodedCleanCloneXml) {
          encodedClone = encodedCleanCloneXml;
        } else {
          if (needFrameYield(1.5)) { await yieldToFrame(); check(); }
          const cloneXml = serializer.serializeToString(clone);
          for (const item of marks) item.clone.style.cssText = item.own;
          cloneBytes = new TextEncoder().encode(cloneXml).byteLength;
          encodedClone = await encodeChunked(cloneXml);
          if (!hydratedPictures) {
            cleanCloneBytes = cloneBytes;
            encodedCleanCloneXml = encodedClone;
            if (!deferred.length && !deferredSvg.length) clone = null;
          }
        }
        releasePictures();
        if (!encodedStaticXml && staticXml) encodedStaticXml = await encodeChunked(staticXml);
        const openSvg = `<svg xmlns="${SVG}" width="${fitted.width}" height="${fitted.height}" viewBox="0 0 ${fitted.sourceWidth} ${fitted.sourceHeight}">`;
        const openFo = `<foreignObject x="${-region.x}" y="${-region.y}" width="${contentWidth}" height="${contentHeight}">`;
        const closeTags = '</foreignObject></svg>';
        if (new TextEncoder().encode(openSvg + staticXml + openFo + closeTags).byteLength + cloneBytes > DOM_BYTES) throw error('visual_too_large');
        const svgDataUrl = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(openSvg) + encodedStaticXml + encodeURIComponent(openFo) + encodedClone + encodeURIComponent(closeTags);
        if (needFrameYield(2)) { await yieldToFrame(); check(); }
        if (image) image.src = '';
        image = await loadImage(window, svgDataUrl, controller.signal);
        check();
        if (needFrameYield(1)) { await yieldToFrame(); check(); }
        canvas ||= document.createElement('canvas');
        canvas.width = fitted.width; canvas.height = fitted.height;
        context ||= canvas.getContext('2d', {willReadFrequently: !!pixels});
        if (!context) throw error('visual_render_unavailable');
        if (!transparent) {
          let background = root;
          while (background && ['transparent', 'rgba(0, 0, 0, 0)'].includes(window.getComputedStyle(background).backgroundColor)) background = background.parentElement;
          context.fillStyle = background ? window.getComputedStyle(background).backgroundColor : '#fff';
          context.fillRect(0, 0, fitted.width, fitted.height);
        }
        context.drawImage(image, 0, 0);
      };
      const points = (item, paper) => {
        const {left, top, width, height} = item.bounds, small = document.createElement('canvas'); small.width = small.height = 16;
        const face = small.getContext('2d', {willReadFrequently: true});
        if (paper) {
          const {source} = item, w = source.naturalWidth || source.width, h = source.naturalHeight || source.height, least = Math.min(width / w, height / h);
          const [wide, high] = item.fit === 'fill' ? [16, 16] : [16 * w * least / width, 16 * h * least / height];
          face.fillStyle = `rgb(${paper})`; face.fillRect(0, 0, 16, 16);
          face.drawImage(source, (16 - wide) / 2, (16 - high) / 2, wide, high);
        } else face.drawImage(canvas, (left - regionBox.left) * across, (top - regionBox.top) * down, width * across, height * down, 0, 0, 16, 16);
        const data = face.getImageData(0, 0, 16, 16).data;
        return Array.from({length: 256}, (_, n) => data.subarray(n * 4, n * 4 + 4));
      };
      const far = (a, b) => Math.max(...[0, 1, 2].map(n => Math.abs(a[n] - b[n]))) > 40;
      const empty = item => {
        const film = points(item).filter(point => point[3]), paper = item.paper = film[0]?.slice(0, 3) || [255, 255, 255];
        return !film.some(point => far(point, paper)) && (item.lost = points(item, paper).map(point => far(point, paper))).includes(true);
      };
      await shoot();
      let missing = shown.filter(empty);
      if (missing.length) {
        await shoot(missing, 'transparent');
        missing = missing.filter(item => !points(item).some(point => point[3] && far(point, item.paper)));
        await shoot(missing, '#f0f');
        missing = missing.filter(item => points(item).some((point, n) => item.lost[n] && !far(point, [255, 0, 255])));
        for (let take = 0; ; take++) {
          await yieldToFrame(); check();
          await shoot();
          if (!(missing = missing.filter(empty)).length) break;
          if (take === 5) throw error('visual_resources_unavailable');
        }
      }
      if (!pixels) return encodeCanvas(canvas, check, imageBudget);
      const count = fitted.width * fitted.height, rgb = new Uint8Array(count * 3);
      const alpha = pixels === 'rgba' ? new Uint8Array(count) : null;
      const stripRows = Math.max(1, Math.min(fitted.height, Math.floor(393216 / fitted.width)));
      let p = 0;
      for (let y = 0; y < fitted.height; y += stripRows) {
        if (needFrameYield(2)) { await yieldToFrame(); check(); }
        const h = Math.min(stripRows, fitted.height - y);
        const data = context.getImageData(0, y, fitted.width, h).data;
        for (let i = 0; i < data.length; i += 4, p++) {
          if ((p & 32767) === 32767 && needFrameYield(3)) { await yieldToFrame(); check(); }
          rgb[p * 3] = data[i]; rgb[p * 3 + 1] = data[i + 1]; rgb[p * 3 + 2] = data[i + 2];
          if (alpha) alpha[p] = data[i + 3];
        }
      }
      return alpha ? {rgb, alpha, width: fitted.width, height: fitted.height} : {rgb, width: fitted.width, height: fitted.height};
    } catch (failure) {
      fail(failure);
    } finally {
      releasePictures();
      if (image) image.src = '';
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      disarm();
    }
  };
  try {
    arm();
    check();
    if (document.fonts?.status === 'loading') throw error('visual_resources_unavailable');
    screenClip = screenBox(clip);
    clone = await cloneNode(root);
    check();
    if (!clone) throw error('visual_target_unavailable');
    if (needFrameYield(2)) { await yieldToFrame(); check(); }
    contentWidth = frame?.width ?? root.clientWidth;
    contentHeight = frame?.height ?? root.scrollHeight;
    for (const [name, value] of Object.entries({margin: '0', position: 'static', transform: 'none',
      width: `${contentWidth}px`, height: `${contentHeight}px`, 'max-height': 'none', overflow: 'visible',
      'box-sizing': 'border-box', 'content-visibility': 'visible'})) clone.style.setProperty(name, value, 'important');
    clone.setAttribute('xmlns', XHTML);
    const definitions = document.createElementNS(SVG, 'defs'), copied = new Set();
    for (const [url, target] of references) {
      if (copied.has(url)) continue;
      copied.add(url);
      const definition = await cloneNode(target);
      if (!definition) throw error('visual_resources_unavailable');
      definitions.append(definition);
    }
    if (needFrameYield(1.5)) { await yieldToFrame(); check(); }
    const style = document.createElementNS(SVG, 'style');
    style.textContent = await fontCss() + '\n' + pseudos.join('\n');
    if (needFrameYield(1)) { await yieldToFrame(); check(); }
    staticXml = (definitions.childNodes.length ? serializer.serializeToString(definitions) : '') + serializer.serializeToString(style);
    if (needFrameYield(2)) { await yieldToFrame(); check(); }
    baseBytes = sourceBytes;
    disarm();
    return {draw, close};
  } catch (failure) {
    close();
    fail(failure);
  }
}

export async function captureVisual({root, clip, signal, current, imageBudget, transparent = false, scale = 1, pixels = false}) {
  if (!root?.ownerDocument?.defaultView || !root.isConnected) throw error('visual_render_unavailable');
  const fitted = fitVisual(clip, scale);
  const session = await mountVisual(root, {clip, signal, current, imageScale: fitted.captureScale});
  try { return await session.draw({clip, transparent, scale, pixels: pixels ? 'rgba' : false, imageBudget}); }
  finally { session.close(); }
}

export async function openVisualFilm({root, signal, current, frame}) {
  if (!root?.ownerDocument?.defaultView || !root.isConnected) throw error('visual_render_unavailable');
  const width = frame?.width, height = frame?.height;
  if (!(width > 0) || !(height > 0) || !Number.isFinite(width) || !Number.isFinite(height)) throw error('visual_target_unavailable');
  const session = await mountVisual(root, {
    clip: {x: 0, y: 0, width, height}, signal, current, frame: {width, height}, deferPixels: true, imageScale: 1,
  });
  return {raster: (region, {transparent = false} = {}) => session.draw({clip: region, transparent, scale: 1, pixels: transparent ? 'rgba' : 'rgb'}), close: () => session.close()};
}
