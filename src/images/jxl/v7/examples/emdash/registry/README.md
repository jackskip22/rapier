# JPEG XL Image Optimizer

JPEG XL copies for EmDash media. Text stays exact, and photos use a chosen quality. Other browsers receive the original.

## Description

Every image you upload to EmDash gets a smaller JPEG XL version so your pages load faster and use less storage. Browsers that support JPEG XL get the .jxl file, and browsers that don't get the original format.

Uploaded JPEGs are losslessly recompressed (usually 10 to 20% smaller) and rebuilt losslessly on demand whenever a browser needs a standard JPEG. Other formats keep their original file alongside the JPEG XL copy. JPEG XL copies keep transparency, 16-bit color, color profiles, and HDR intact.

New in 9.0.0: The new Rapier Meter steers every effort with the same answer on the CPU and the GPU, and large photos encode faster at efforts 7–9. Recompressed Ultra HDR JPEGs keep their gain maps by default so the glow shows, and exact recompression of large camera JPEGs is fixed.

You can tune encode speed vs. file size with effort levels. Effort 7 is the default balance of time and size, while higher efforts take longer to squeeze files down further. Every effort lands the quality you set with the Rapier Meter, measured from effort 5 up and predicted at efforts 1–4.

The plugin runs on rapier-jxl, a zero-dependency, MIT-licensed JPEG XL encoder in WebAssembly and JavaScript. Everything runs on your own Cloudflare Workers, Node, Deno, or Bun setup with no external service, and long encodes can split across short edge requests so Worker limits don't time out big uploads. It's the same encoder inside [rapier.website](https://rapier.website), the free Markdown editor and painting app.

```sh
npx jpegxl add emdash
```

Works with Cloudflare R2 and Node local storage.

## Installation

Just run this in your site's folder:

```sh
npx jpegxl add emdash
```

Or tell your coding agent:

"Add jpegxl to my EmDash site with npx jpegxl add emdash."

Or install `jpegxl`, then in `astro.config.mjs` wrap your EmDash setup:

```js
import {jxl} from 'jpegxl/emdash';

jxl(emdash, {database, storage});
```

## FAQ

- **What does this plug-in do?** It makes a JPEG XL copy of every image in your media library. Browsers that show JPEG XL get the copy. Incompatible browsers are served your original file.
- **Which browsers show JPEG XL?** Every major browser supports JPEG XL by default.
- **How much smaller will my images be?** File size depends on the picture and effort. "Exact" preserves every pixel. "Same look" aims at the selected quality.
- **Will my images look worse?** "Same look" uses the Rapier Meter: efforts 5–9 measure the result and efforts 1–4 predict it. "Exact" preserves every pixel.
- **What happens to my original files?** Nothing is ever lost. JPEGs are kept as JPEG XL, then converted back losslessly into the identical JPEG when needed. Other formats always keep the original file.
- **What about link previews and downloads?** Everything that needs your original file receives it automatically, including downloads and social previews. Only the JPEG XL format can store a JPEG smaller, then rebuild the identical original file on demand.
- **Do I need an account, key or a subscription?** No. Images are converted on your own server, or in your own browser where the server cannot handle it. Nothing is uploaded and there are no usage limits.
- **What about older images or an imported site?** The plug-in's page converts older images in the background. "Import a site export" brings in the images from your old site's export file and updates the links in your posts.
- **Which images does it convert?** JPEG, PNG, WebP and AVIF. GIF and SVG are left as they are.
- **Does it work with responsive images and CDNs?** Yes. Sizes makes JPEG XL copies at EmDash's own widths, up to 1920 pixels, and keeps the full-size file, and image responses carry `Vary: Accept`.
- **How do I remove it?** Run `npx jpegxl remove emdash`. It restores every original JPEG, then removes the plug-in.
