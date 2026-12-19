# rapier-tracer

Trace raster pictures to clean, editable SVG with perceptual color clustering, anti-aliased edge unmixing, linear and radial gradients, geometric primitives, and smooth cubic curves. No dependencies. MIT.

```sh
npm install rapier-tracer
```

SVG tracing in [Rapier](https://rapier.website) runs on it.

```js
import {trace} from 'rapier-tracer'

const {svg, shapes, stats} = trace(rgba, width, height, {detail: 'high'})
```

- `rgba` is an 8-bit `Uint8Array` or `Uint8ClampedArray` of length `width * height * 4`. Transparent pixels stay unpainted.
- `svg` is a standalone `<svg>` element using `<rect>`, `<circle>`, `<ellipse>`, `<path>`, `<linearGradient>`, and `<radialGradient>`.
- `svgTraceWorkerSource()` returns a self-contained Web Worker script with network globals closed so browser UIs stay responsive.

## Options

| Option | Default | |
| --- | --- | --- |
| `mode` | `'color'` | `'color'`, `'line-art'`, `'bw'`, `'coloring'`, `'poster'`, or `'silhouette'` |
| `detail` | `'high'` | `'high'`, `'medium'`, `'low'`, or a number from `1` (lowest) to `5` (highest) |
| `colors` | `'auto'` | `'auto'` picks the palette from perceptual OKLab clusters, or pass `2` to `64` for an explicit color ceiling |
| `color` | auto | Optional `#rrggbb` stroke or fill color override for single-color modes (`'line-art'`, `'bw'`, `'coloring'`, `'silhouette'`) |

## Modes

- `color` traces perceptual OKLab regions, linear and radial gradients, and geometric primitives.
- `line-art` traces single centerlines along strokes and edges, with `stroke-width` following each line on transparent ground.
- `bw` picks an illumination-compensated threshold automatically and traces one color with even-odd cutouts on transparent ground.
- `coloring` traces closed, uniform-weight outlines around simplified regions on transparent ground, ready to paint or fill.
- `poster` traces bold, flat color blocks without gradients for graphic illustrations and screen-print palettes.
- `silhouette` isolates the main foreground subject from the backdrop into a clean sticker or die-cut silhouette on transparent ground.

Pass an optional `onProgress(fraction)` callback as the fifth argument to receive progress values from `0` to `1`.

## Benchmark

Six raster test pictures (`01-logo`, `02-line-drawing`, `03-screenshot-text`, `04-photo`, `05-hand-sketch`, and `06-flat-gradients`) traced to SVG, rendered 1:1 in headless Chromium, and scored against the source PNG with `libjxl` `ssimulacra2` (higher is closer to the source picture). Full per-picture results and notes live in [`BENCHMARK.md`](./BENCHMARK.md).

| Tracer | Mean SSIMULACRA 2 | Mean Trace Time | Total SVG Bytes (6 pictures) |
| --- | ---: | ---: | ---: |
| `rapier-tracer` | 53.16 | 2,096.3 ms | 3,585,402 B |
| `inkvec 0.3.1` | 26.26 | 990.6 ms | 9,859,589 B |
| `vtracer 1.0.0` (stacked) | 7.99 | 3,036.6 ms | 15,513,314 B |
| `rustorizer 0.0.1` | -7.55 | 539.8 ms | 2,459,292 B |
| `potrace` (multi-layer) | -20.95 | 171.3 ms | 1,340,248 B |
| `imagetracerjs 1.2.6` | -103.96 | 97.3 ms | 62,035 B |
| `marching-squares` (monochrome) | -145.49 | 34.5 ms | 174,530 B |

## License

MIT
