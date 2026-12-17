Every image you upload to EmDash gets a smaller JPEG XL version so your pages load faster and use less storage. Browsers that support JPEG XL get the .jxl file, and browsers that don't get the original format.

Uploaded JPEGs are losslessly recompressed (usually 10 to 20% smaller) and rebuilt losslessly on demand whenever a browser needs a standard JPEG. Other formats keep their original file alongside the JPEG XL copy. JPEG XL copies keep transparency, 16-bit color, color profiles, and HDR intact.

New in 9.0.0: The new Rapier Meter steers every effort with the same answer on the CPU and the GPU, and large photos encode faster at efforts 7–9. Recompressed Ultra HDR JPEGs keep their gain maps by default so the glow shows, and exact recompression of large camera JPEGs is fixed.

You can tune encode speed vs. file size with effort levels. Effort 7 is the default balance of time and size, while higher efforts take longer to squeeze files down further. Every effort lands the quality you set with the Rapier Meter, measured from effort 5 up and predicted at efforts 1–4.

The plugin runs on rapier-jxl, a zero-dependency, MIT-licensed JPEG XL encoder in WebAssembly and JavaScript. Everything runs on your own Cloudflare Workers, Node, Deno, or Bun setup with no external service, and long encodes can split across short edge requests so Worker limits don't time out big uploads. It's the same encoder inside [rapier.website](https://rapier.website), the free Markdown editor and painting app.

```sh
npx jpegxl add emdash
```

Works with Cloudflare R2 and Node local storage.
