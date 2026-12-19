---
name: rapier-tracer
description: Trace RGBA pixel buffers to clean, editable SVG with perceptual OKLab color clustering, anti-aliased edge unmixing, linear and radial gradients, primitive recognition, and cubic Bezier fitting. Node 22+ and browsers.
---

# Raster to SVG Tracing

The npm package is `rapier-tracer`. Convert decoded RGBA pixel buffers into compact, editable SVG strings and vector shape records with zero runtime dependencies.

| Export | Use |
| --- | --- |
| `trace(rgba, width, height, options, onProgress)` | Trace an 8-bit RGBA buffer (`width * height * 4` bytes) to `{svg, shapes, width, height, stats}`. |
| `traceRgbaToSvg(rgba, width, height, options, onProgress)` | Alias for `trace` used by host integrations. |
| `svgTraceWorkerSource()` | Self-contained Web Worker script string with network globals closed. |

```js
import {trace} from 'rapier-tracer'

const {svg, stats} = trace(rgba, width, height, {
  mode: 'color',
  colors: 'auto',
  detail: 'high'
})
```

## Modes

- `color`: full perceptual color, primitives, and linear or radial gradients.
- `line-art`: centerline strokes with local `stroke-width` on transparent ground.
- `bw`: automatic threshold in one color on transparent ground.
- `coloring`: closed uniform outlines around simplified open regions ready to fill or paint.
- `poster`: flat quantized color blocks with zero gradients.
- `silhouette`: foreground subject cutout on transparent ground.

## Mistakes

| Wrong | Right |
| --- | --- |
| Passing compressed PNG or JPEG file bytes directly | Decode the image to raw 8-bit RGBA pixels (`width * height * 4`) first |
| Running large traces on the main UI thread | Run inside a Web Worker built from `svgTraceWorkerSource()` |
