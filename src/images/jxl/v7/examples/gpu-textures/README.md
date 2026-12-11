# GPU BC4, BC5 and BC7 texture packing

Packs decoded 8-bit and 16-bit material planes into hardware BC4, BC5 and BC7 mode 6 compressed textures in JavaScript or in a single WebGPU compute shader.

## Files

- `bc.mjs`: integer BC4, BC5 and BC7 mode 6 block and image encoders with normative block decoders.
- `webgpu.mjs`: WGSL compute shader and WebGPU helper that checks `texture-compression-bc`, writes compressed blocks to a storage buffer with 256-byte row alignment, and copies the buffer into a compressed `GPUTexture` with `copyBufferToTexture`.
- `index.html`: browser check page that compares SHA-256 digests of the JavaScript and WGSL block buffers across aligned and unaligned dimensions, uploads the buffers into `bc4-r-unorm`, `bc5-rg-unorm` and `bc7-rgba-unorm` textures, and samples the hardware textures back.

## Usage in JavaScript

```js
import {decode} from 'jpegxl/decode';
import {encodeBC4, encodeBC5, encodeBC7} from './bc.mjs';

const decoded = await decode(jxlBytes, {format: 'uint8', colorSpace: 'srgb'});
const albedoBC7 = encodeBC7(decoded.data, decoded.width, decoded.height);
const roughBC4 = encodeBC4(roughnessPlane, decoded.width, decoded.height);
const normalBC5 = encodeBC5(normalUPlane, normalVPlane, decoded.width, decoded.height);
```

Pass `{rowAlignment: 256}` to any encoder when writing a CPU buffer directly for `device.queue.writeTexture` or `copyBufferToTexture`.

## Usage with WebGPU

```js
import {BC_FEATURE, supportsBC, createBCPacker} from './webgpu.mjs';

const adapter = await navigator.gpu.requestAdapter();
if (!supportsBC(adapter)) throw new Error('BC texture compression unavailable');
const device = await adapter.requestDevice({requiredFeatures: [BC_FEATURE]});
const packer = createBCPacker(device);

const albedo = packer.packBC7(rgbaBytes, width, height, {srgb: true});
const normal = packer.packBC5(normalU, normalV, width, height);
const roughness = packer.packBC4(roughBytes, width, height);
```

WebGPU requires `bytesPerRow` on `copyBufferToTexture` to be a multiple of 256 bytes and physical BC texture dimensions to be multiples of 4 texels. `packLayout` and `createBCPacker` handle both requirements and clamp edge texels when input dimensions are not multiples of 4.

## Browser proof page

Serve this folder over local HTTP and open `index.html` in a WebGPU browser (`?autorun=1` starts immediately). Press **Run check**, then **Download results** to save the JSON receipt with SHA-256 digests, adapter details, submission counts and hardware texture upload checks.
