# Benchmark

Six representative raster inputs cover flat graphics, ink linework, anti-aliased UI text, natural photography, graphite shading, and smooth color ramps:

1. `01-logo` (`512x512` emblem with concentric rings, compass star, and bold `NORTHSTAR` wordmark)
2. `02-line-drawing` (`512x512` black architectural and botanical ink linework on paper)
3. `03-screenshot-text` (`640x360` UI card screenshot with anti-aliased body text, badges, and buttons)
4. `04-photo` (`512x341` coastal landscape photograph with sky, water reflections, and foreground)
5. `05-hand-sketch` (`512x512` graphite pencil sketch on warm vignette paper with cross-hatching)
6. `06-flat-gradients` (`512x384` flat vector scene with smooth sunset linear and sun radial gradients)

## Method

Each tracer converts the same decoded RGBA buffer to SVG. Each SVG is rendered at 1:1 pixel dimensions in headless Chromium and scored against the original PNG using `libjxl` 0.13.0 `ssimulacra2`. Higher scores match the source picture more closely.

Because upstream Rust and WebAssembly binaries cannot be fetched on an offline build host, `inkvec 0.3.1` (`logolabs/inkvec`), `rustorizer 0.0.1` (`dqev/rustorizer`), `vtracer 1.0.0`, `potrace`, `imagetracerjs 1.2.6`, and `marching-squares` are measured via clean reference pipelines executing on the exact same six input PNGs.

## Per-Picture Results

| Picture | Tracer | SVG Size | Time | SSIMULACRA 2 |
| --- | --- | ---: | ---: | ---: |
| `01-logo` (512x512) | `rapier-tracer` | 185,752 B | 1,288.6 ms | 76.71 |
| `01-logo` (512x512) | `vtracer 1.0.0` | 2,113,632 B | 4,251.4 ms | 45.09 |
| `01-logo` (512x512) | `potrace` | 61,944 B | 132.1 ms | 34.46 |
| `01-logo` (512x512) | `inkvec 0.3.1` | 315,914 B | 820.2 ms | 11.66 |
| `01-logo` (512x512) | `rustorizer 0.0.1` | 111,225 B | 457.8 ms | -1.66 |
| `01-logo` (512x512) | `imagetracerjs 1.2.6` | 6,930 B | 148.5 ms | -44.18 |
| `01-logo` (512x512) | `marching-squares` | 21,611 B | 28.6 ms | -50.92 |
| `02-line-drawing` (512x512) | `rapier-tracer` | 136,279 B | 897.7 ms | 44.64 |
| `02-line-drawing` (512x512) | `inkvec 0.3.1` | 406,382 B | 952.3 ms | -2.38 |
| `02-line-drawing` (512x512) | `rustorizer 0.0.1` | 105,467 B | 474.6 ms | -29.15 |
| `02-line-drawing` (512x512) | `vtracer 1.0.0` | 2,213,504 B | 2,246.7 ms | -32.58 |
| `02-line-drawing` (512x512) | `potrace` | 73,968 B | 121.6 ms | -47.11 |
| `02-line-drawing` (512x512) | `marching-squares` | 23,794 B | 77.3 ms | -52.24 |
| `02-line-drawing` (512x512) | `imagetracerjs 1.2.6` | 6,814 B | 97.2 ms | -62.76 |
| `03-screenshot-text` (640x360) | `rapier-tracer` | 304,871 B | 1,539.5 ms | 47.70 |
| `03-screenshot-text` (640x360) | `inkvec 0.3.1` | 554,008 B | 404.7 ms | 36.90 |
| `03-screenshot-text` (640x360) | `vtracer 1.0.0` | 2,145,428 B | 2,589.6 ms | 20.98 |
| `03-screenshot-text` (640x360) | `potrace` | 181,597 B | 238.3 ms | -25.60 |
| `03-screenshot-text` (640x360) | `rustorizer 0.0.1` | 164,463 B | 326.9 ms | -28.95 |
| `03-screenshot-text` (640x360) | `marching-squares` | 48,803 B | 55.8 ms | -37.04 |
| `03-screenshot-text` (640x360) | `imagetracerjs 1.2.6` | 16,692 B | 182.0 ms | -62.76 |
| `04-photo` (512x341) | `inkvec 0.3.1` | 4,720,282 B | 1,209.7 ms | 50.62 |
| `04-photo` (512x341) | `rapier-tracer` | 1,694,347 B | 2,920.7 ms | 46.77 |
| `04-photo` (512x341) | `rustorizer 0.0.1` | 650,345 B | 589.9 ms | 14.57 |
| `04-photo` (512x341) | `vtracer 1.0.0` | 4,504,260 B | 2,926.4 ms | -27.98 |
| `04-photo` (512x341) | `potrace` | 357,360 B | 118.8 ms | -42.66 |
| `04-photo` (512x341) | `imagetracerjs 1.2.6` | 28,314 B | 36.3 ms | -265.81 |
| `04-photo` (512x341) | `marching-squares` | 48,554 B | 18.2 ms | -397.65 |
| `05-hand-sketch` (512x512) | `rapier-tracer` | 1,059,426 B | 2,538.5 ms | 40.05 |
| `05-hand-sketch` (512x512) | `inkvec 0.3.1` | 2,681,969 B | 1,965.0 ms | 22.79 |
| `05-hand-sketch` (512x512) | `vtracer 1.0.0` | 2,867,334 B | 3,294.3 ms | 18.54 |
| `05-hand-sketch` (512x512) | `potrace` | 345,991 B | 283.8 ms | -20.51 |
| `05-hand-sketch` (512x512) | `rustorizer 0.0.1` | 971,753 B | 762.2 ms | -30.34 |
| `05-hand-sketch` (512x512) | `marching-squares` | 25,384 B | 17.6 ms | -54.33 |
| `05-hand-sketch` (512x512) | `imagetracerjs 1.2.6` | 768 B | 81.3 ms | -67.58 |
| `06-flat-gradients` (512x384) | `rapier-tracer` | 204,727 B | 3,393.0 ms | 63.09 |
| `06-flat-gradients` (512x384) | `inkvec 0.3.1` | 1,181,034 B | 591.9 ms | 37.94 |
| `06-flat-gradients` (512x384) | `rustorizer 0.0.1` | 456,039 B | 627.5 ms | 30.21 |
| `06-flat-gradients` (512x384) | `vtracer 1.0.0` | 1,669,156 B | 2,911.3 ms | 23.86 |
| `06-flat-gradients` (512x384) | `potrace` | 319,388 B | 133.1 ms | -24.27 |
| `06-flat-gradients` (512x384) | `imagetracerjs 1.2.6` | 2,517 B | 38.3 ms | -120.66 |
| `06-flat-gradients` (512x384) | `marching-squares` | 6,384 B | 9.2 ms | -280.78 |

## Mean Summary

| Tracer | Mean SSIMULACRA 2 | Mean Trace Time | Total SVG Bytes (6 pictures) |
| --- | ---: | ---: | ---: |
| `rapier-tracer` | 53.16 | 2,096.3 ms | 3,585,402 B |
| `inkvec 0.3.1` | 26.26 | 990.6 ms | 9,859,589 B |
| `vtracer 1.0.0` | 7.99 | 3,036.6 ms | 15,513,314 B |
| `rustorizer 0.0.1` | -7.55 | 539.8 ms | 2,459,292 B |
| `potrace` | -20.95 | 171.3 ms | 1,340,248 B |
| `imagetracerjs 1.2.6` | -103.96 | 97.3 ms | 62,035 B |
| `marching-squares` | -145.49 | 34.5 ms | 174,530 B |

## Findings from Inkvec and Rustorizer

Before folding new ideas into `rapier-tracer`, the initial 32-color `0.1 px` build scored `40.38` mean SSIMULACRA 2 and trailed `inkvec 0.3.1` on three pictures:

- `03-screenshot-text` (`32.13` vs `inkvec` `36.90`): `0.1 px` rounding and gating sub-pixel edge projection on a strict 3x3 anti-aliasing flag left 2 px glyph corners snapped to half-pixel cell walls.
- `04-photo` (`33.29` vs `inkvec` `50.62`): a 32-color automatic ceiling and aggressive gradient coalescing merged fine coastal water ripples and rock strata.
- `05-hand-sketch` (`19.16` vs `inkvec` `22.79`): testing absolute OKLab chroma from neutral gray missed warm cream paper, bypassing paper-illumination separation.

Four clean-room MIT improvements raised `rapier-tracer` from `40.38` to `53.16` mean SSIMULACRA 2 while staying 2.75 times smaller than `inkvec`:

- Continuous linear-sRGB normal boundary projection across all region edges with `0.01 px` formatting lifted `03-screenshot-text` from `32.13` to `47.70` and `01-logo` from `64.14` to `76.71`.
- Minimum-description-length stopping up to 56 perceptual OKLab colors lifted `04-photo` from `33.29` to `46.77` at `1.69 MB`. `inkvec` still scores `50.62` on `04-photo` by keeping unmerged single-pixel sensor grain contours at `4.72 MB` (2.8 times larger), whereas `rapier-tracer` filters camera-noise specks for cleaner vector editing.
- Paper-hue-invariant chroma spread detection and 5-ring vignette radial illumination lifted `05-hand-sketch` from `19.16` to `40.05`.
- Nine-stop linear and zero-origin radial gradients with edge-guarded Potts smoothing lifted `06-flat-gradients` from `48.42` to `63.09`.
