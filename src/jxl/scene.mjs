// SPDX-License-Identifier: AGPL-3.0-only
const COMMON = `
struct Uniforms { size: vec2f, t: f32, _pad: f32 };
@group(0) @binding(0) var<uniform> u: Uniforms;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}
fn h21(p: vec2f) -> f32 {
  var q = fract(p.xyx * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
fn vnoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let k = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2f(1.0, 0.0)), k.x),
             mix(h21(i + vec2f(0.0, 1.0)), h21(i + vec2f(1.0, 1.0)), k.x), k.y);
}
fn fbm(p_in: vec2f) -> f32 {
  var p = p_in;
  var s = 0.0;
  var a = 0.5;
  for (var i = 0; i < 6; i++) { s += a * vnoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
fn world(d: vec3f, t: f32) -> vec3f {
  let lon = atan2(d.x, -d.z);
  let lat = asin(clamp(d.y, -1.0, 1.0));
  let sun = normalize(vec3f(0.6, 0.35, -0.7));
  var sky = mix(vec3f(0.85, 0.9, 1.0), vec3f(0.18, 0.36, 0.75), clamp(lat * 1.6, 0.0, 1.0));
  let h = d.xz / max(length(d.xz), 1e-4);
  let c = fbm(d.xz / (d.y + 0.25) * 1.4 + vec2f(t * 0.02, 0.0)) * smoothstep(0.02, 0.5, lat);
  sky = mix(sky, vec3f(1.0), smoothstep(0.45, 0.8, c) * 0.85);
  let sd = max(dot(d, sun), 0.0);
  sky += vec3f(1.0, 0.9, 0.6) * select(0.0, pow(sd, 400.0), sd > 0.0) * 4.0;
  let ridge = 0.08 + 0.12 * fbm(h * 2.0 + vec2f(1.7));
  if (lat < ridge && lat > -0.02) {
    let r = fbm(h * 24.0 + vec2f(0.0, lat * 24.0));
    sky = mix(vec3f(0.16, 0.22, 0.17), vec3f(0.36, 0.4, 0.32), r) * (0.6 + lat * 3.0);
  }
  let g = d.xz / max(-d.y, 0.02);
  let fw = max(fwidth(g), vec2f(1e-5));
  let hw = min(vec2f(0.015), fw);
  let f = abs(fract(g + 0.5) - 0.5);
  if (lat <= -0.02) {
    let l = 1.0 - smoothstep(hw, hw + fw, f);
    let line = max(l.x, l.y);
    let floorc = mix(vec3f(0.52, 0.47, 0.4), vec3f(0.62, 0.58, 0.5), fbm(g * 1.7));
    sky = mix(floorc, vec3f(0.1), line * 0.8 * clamp(-d.y * 4.0, 0.0, 1.0));
  }
  for (var i = 0; i < 6; i++) {
    let fi = f32(i);
    let q = abs(vec2f(lon, lat) - vec2f(-2.618 + 1.0472 * fi + 0.04 * sin(t + fi), 0.42)) - vec2f(0.16, 0.07);
    let e = max(q.x, q.y);
    if (e < 0.0) { sky = mix(sky, vec3f(1.0), 0.85); }
    if (abs(e) < 0.004) { sky = vec3f(0.05); }
  }
  return clamp(sky, vec3f(0.0), vec3f(1.0));
}`;
const WGSL_VIEW = `${COMMON}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let frag = vec2f(pos.x, u.size.y - pos.y);
  var uv = (frag / u.size) * 2.0 - 1.0;
  uv.y = -uv.y;
  let a = u.t * 0.15;
  var d = normalize(vec3f(uv.x, -uv.y * 0.9 + 0.15, -1.3));
  d = vec3f(d.x * cos(a) - d.z * sin(a), d.y, d.x * sin(a) + d.z * cos(a));
  return vec4f(world(d, u.t), 1.0);
}`;
const WGSL_PANO = `${COMMON}
@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let frag = vec2f(pos.x, u.size.y - pos.y);
  let p = frag / u.size;
  let lon = (p.x - 0.5) * 6.2831853;
  let lat = (0.5 - (1.0 - p.y)) * 3.1415926;
  let d = vec3f(cos(lat) * sin(lon), sin(lat), -cos(lat) * cos(lon));
  return vec4f(world(d, u.t), 1.0);
}`;
const WGSL_XR = `
struct Out { @builtin(position) pos: vec4f, @location(0) p: vec2f };
@group(0) @binding(0) var<uniform> inv: mat4x4f;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var pano: texture_2d<f32>;
@vertex fn vs(@builtin(vertex_index) i: u32) -> Out {
  let v = vec2f(f32((i << 1u) & 2u), f32(i & 2u)) * 2.0 - 1.0;
  return Out(vec4f(v, 0.0, 1.0), v);
}
@fragment fn fs(in: Out) -> @location(0) vec4f {
  let d = inv * vec4f(in.p, 1.0, 1.0);
  let r = normalize(d.xyz / d.w);
  let lon = atan2(r.x, -r.z);
  let lat = asin(clamp(r.y, -1.0, 1.0));
  return textureSample(pano, samp, vec2f(lon / 6.2831853 + 0.5, 0.5 - lat / 3.1415926));
}`;

export function scene(canvas, kind = 'view') {
  const gpuApi = globalThis.navigator?.gpu;
  if (!gpuApi) return null;
  const context = canvas.getContext('webgpu');
  if (!context) return null;
  let gpu = null, deviceLost = false, released = false, pendingT = null;

  function drawPass(device, pipeline, uniformBuffer, bindGroup, view, w, h, t) {
    device.queue.writeBuffer(uniformBuffer, 0, new Float32Array([w, h, t, 0]));
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{view, loadOp: 'clear', storeOp: 'store'}],
    });
    pass.setPipeline(pipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3);
    pass.end();
    return encoder;
  }

  function render(t) {
    if (!gpu || released || deviceLost) return;
    const w = canvas.width, h = canvas.height;
    if (!w || !h) return;
    const {device, pipeline, uniformBuffer, bindGroup} = gpu;
    const encoder = drawPass(device, pipeline, uniformBuffer, bindGroup, context.getCurrentTexture().createView(), w, h, t);
    device.queue.submit([encoder.finish()]);
  }

  const ready = (async () => {
    try {
      const adapter = await gpuApi.requestAdapter({powerPreference: 'high-performance'})
        || await gpuApi.requestAdapter({forceFallbackAdapter: true});
      if (!adapter || released) { deviceLost = true; return false; }
      const device = await adapter.requestDevice();
      if (released) { device.destroy(); return false; }
      device.lost.then(() => { deviceLost = true; });
      const format = gpuApi.getPreferredCanvasFormat();
      context.configure({device, format, alphaMode: 'opaque'});
      const uniformBuffer = device.createBuffer({
        size: 16,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
      const module = device.createShaderModule({code: kind === 'view' ? WGSL_VIEW : WGSL_PANO});
      const makePipeline = targetFormat => device.createRenderPipeline({
        layout: 'auto',
        vertex: {module, entryPoint: 'vs'},
        fragment: {module, entryPoint: 'fs', targets: [{format: targetFormat}]},
        primitive: {topology: 'triangle-list'},
      });
      const pipeline = makePipeline(format);
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{binding: 0, resource: {buffer: uniformBuffer}}],
      });
      gpu = {device, format, pipeline, uniformBuffer, bindGroup, makePipeline, readPipeline: null, readBindGroup: null};
      if (pendingT !== null && !released && !deviceLost) render(pendingT);
      return true;
    } catch {
      deviceLost = true;
      return false;
    }
  })();

  return {
    ready,
    draw(t) {
      pendingT = t;
      if (gpu && !released && !deviceLost) { render(t); return; }
      return ready.then(ok => { if (ok && !released && !deviceLost) render(pendingT); });
    },
    async read() {
      if (!(await ready) || !gpu || released || deviceLost) return null;
      const w = canvas.width, h = canvas.height;
      if (!w || !h) return null;
      const {device, format, uniformBuffer, makePipeline} = gpu;
      let readPipeline = gpu.pipeline, readBindGroup = gpu.bindGroup;
      if (format !== 'rgba8unorm') {
        if (!gpu.readPipeline) {
          gpu.readPipeline = makePipeline('rgba8unorm');
          gpu.readBindGroup = device.createBindGroup({
            layout: gpu.readPipeline.getBindGroupLayout(0),
            entries: [{binding: 0, resource: {buffer: uniformBuffer}}],
          });
        }
        readPipeline = gpu.readPipeline;
        readBindGroup = gpu.readBindGroup;
      }
      const bytesPerRow = Math.ceil((w * 4) / 256) * 256;
      const texture = device.createTexture({
        size: [w, h],
        format: 'rgba8unorm',
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const staging = device.createBuffer({
        size: bytesPerRow * h,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      try {
        const encoder = drawPass(device, readPipeline, uniformBuffer, readBindGroup, texture.createView(), w, h, pendingT ?? 0);
        encoder.copyTextureToBuffer({texture}, {buffer: staging, bytesPerRow}, [w, h]);
        device.queue.submit([encoder.finish()]);
        await staging.mapAsync(GPUMapMode.READ);
        if (released || deviceLost) return null;
        const mapped = new Uint8Array(staging.getMappedRange());
        const out = new Uint8Array(w * h * 4);
        for (let y = 0; y < h; y++) out.set(mapped.subarray(y * bytesPerRow, y * bytesPerRow + w * 4), y * w * 4);
        staging.unmap();
        return out;
      } catch {
        return null;
      } finally {
        texture.destroy();
        staging.destroy();
      }
    },
    lost: () => deviceLost,
    release() {
      if (released) return;
      released = true;
      try { gpu?.uniformBuffer?.destroy(); } catch {}
      try { context.unconfigure(); } catch {}
      try { gpu?.device?.destroy(); } catch {}
      gpu = null;
    },
  };
}

export async function enterPanorama(image) {
  let session, device, texture, uniformBuffer;
  const cleanup = () => {
    try { texture?.destroy(); } catch {}
    texture = null;
    try { uniformBuffer?.destroy(); } catch {}
    uniformBuffer = null;
    try { device?.destroy(); } catch {}
    device = null;
  };
  try {
    const gpuApi = globalThis.navigator?.gpu;
    if (!gpuApi || typeof globalThis.XRGPUBinding === 'undefined') throw new Error('WebGPU WebXR is unavailable.');
    const adapter = await gpuApi.requestAdapter({powerPreference: 'high-performance', xrCompatible: true});
    if (!adapter) throw new Error('No XR-compatible WebGPU adapter.');
    device = await adapter.requestDevice();
    session = await navigator.xr.requestSession('immersive-vr', {requiredFeatures: ['webgpu']});
    const binding = new XRGPUBinding(session, device);
    const colorFormat = binding.getPreferredColorFormat();
    const layer = binding.createProjectionLayer({colorFormat, textureUsage: GPUTextureUsage.RENDER_ATTACHMENT});
    await session.updateRenderState({layers: [layer]});
    const space = await session.requestReferenceSpace('local');
    texture = device.createTexture({
      size: [image.width, image.height],
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture({source: image}, {texture}, [image.width, image.height]);
    const sampler = device.createSampler({magFilter: 'linear', minFilter: 'linear', addressModeU: 'repeat', addressModeV: 'clamp-to-edge'});
    uniformBuffer = device.createBuffer({size: 64, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST});
    const module = device.createShaderModule({code: WGSL_XR});
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: {module, entryPoint: 'vs'},
      fragment: {module, entryPoint: 'fs', targets: [{format: colorFormat}]},
      primitive: {topology: 'triangle-list'},
    });
    const bindGroup = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [
        {binding: 0, resource: {buffer: uniformBuffer}},
        {binding: 1, resource: sampler},
        {binding: 2, resource: texture.createView()},
      ],
    });
    session.addEventListener?.('end', cleanup, {once: true});
    session.requestAnimationFrame(function draw(_, frame) {
      const pose = frame.getViewerPose(space);
      if (pose) {
        const cleared = new Map();
        for (const view of pose.views) {
          const subImage = binding.getViewSubImage(layer, view);
          const v = subImage.viewport;
          const idx = subImage.imageIndex ?? 0;
          const seen = cleared.get(subImage.colorTexture);
          const loadOp = seen?.has(idx) ? 'load' : 'clear';
          if (seen) seen.add(idx); else cleared.set(subImage.colorTexture, new Set([idx]));
          const rotation = new DOMMatrix(Array.from(view.transform.inverse.matrix));
          rotation.m41 = rotation.m42 = rotation.m43 = 0;
          const clip = new DOMMatrix(Array.from(view.projectionMatrix)).multiply(rotation);
          device.queue.writeBuffer(uniformBuffer, 0, clip.inverse().toFloat32Array());
          const encoder = device.createCommandEncoder();
          const pass = encoder.beginRenderPass({
            colorAttachments: [{view: subImage.colorTexture.createView(subImage.getViewDescriptor()), loadOp, storeOp: 'store'}],
          });
          pass.setViewport(v.x, v.y, v.width, v.height, 0, 1);
          pass.setPipeline(pipeline);
          pass.setBindGroup(0, bindGroup);
          pass.draw(3);
          pass.end();
          device.queue.submit([encoder.finish()]);
        }
      }
      session.requestAnimationFrame(draw);
    });
    return session;
  } catch (error) {
    if (session) try { await session.end(); } catch {}
    cleanup();
    throw error;
  } finally {
    try { image.close(); } catch {}
  }
}
