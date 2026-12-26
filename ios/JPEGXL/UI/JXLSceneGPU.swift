import CoreGraphics
import Foundation
@preconcurrency import Metal
import MetalKit
import QuartzCore
import simd
import SwiftUI
import UIKit

private struct JXLLookAroundUniforms {
    var size: SIMD2<Float>
    var yaw: Float
    var pitch: Float
    var tanHalfFov: Float
    var aspect: Float
    var hSpan: Float
    var vSpan: Float
    var wraps: Float
    var pad0: Float = 0
}

private struct JXLLittlePlanetUniforms {
    var size: SIMD2<Float>
    var spin: Float
    var zoom: Float
    var tilt: Float
    var hSpan: Float
    var vSpan: Float
    var wraps: Float
    var inverted: Float
    var pad0: Float = 0
    var pad1: Float = 0
    var pad2: Float = 0
    var zenith: SIMD4<Float>
    var nadir: SIMD4<Float>
}

final class JXLSceneGPU: Sendable {
    static let shared = JXLSceneGPU()

    let device: MTLDevice?
    let commandQueue: MTLCommandQueue?
    private let lookAroundPipeline: MTLRenderPipelineState?
    private let littlePlanetDisplayPipeline: MTLRenderPipelineState?
    private let littlePlanetOffscreenPipeline: MTLRenderPipelineState?
    private let repeatSampler: MTLSamplerState?
    private let clampSampler: MTLSamplerState?

    private static let shaderSource: String = [
        "#include <metal_stdlib>",
        "using namespace metal;",
        "struct LookUniforms {",
        "  float2 size;",
        "  float yaw;",
        "  float pitch;",
        "  float tanHalfFov;",
        "  float aspect;",
        "  float hSpan;",
        "  float vSpan;",
        "  float wraps;",
        "  float pad0;",
        "};",
        "struct PlanetUniforms {",
        "  float2 size;",
        "  float spin;",
        "  float zoom;",
        "  float tilt;",
        "  float hSpan;",
        "  float vSpan;",
        "  float wraps;",
        "  float inverted;",
        "  float pad0;",
        "  float pad1;",
        "  float pad2;",
        "  float4 zenith;",
        "  float4 nadir;",
        "};",
        "struct VSOut { float4 position [[position]]; float2 ndc; };",
        "inline float glFract(float x) { return x - floor(x); }",
        "vertex VSOut panoVertex(uint vid [[vertex_id]]) {",
        "  float2 p = float2(float((vid << 1) & 2), float(vid & 2));",
        "  VSOut out;",
        "  out.ndc = p * 2.0f - 1.0f;",
        "  out.position = float4(out.ndc, 0.0f, 1.0f);",
        "  return out;",
        "}",
        "fragment float4 panoLookAroundFragment(",
        "  VSOut in [[stage_in]],",
        "  constant LookUniforms& u [[buffer(0)]],",
        "  texture2d<float> pano [[texture(0)]],",
        "  sampler repSamp [[sampler(0)]],",
        "  sampler clampSamp [[sampler(1)]]",
        ") {",
        "  float2 glFrag = float2(in.position.x, u.size.y - in.position.y);",
        "  float2 ndc = (glFrag / max(u.size, float2(1.0f))) * 2.0f - 1.0f;",
        "  float3 ray = normalize(float3(ndc.x * u.aspect * u.tanHalfFov, ndc.y * u.tanHalfFov, -1.0f));",
        "  float cp = cos(u.pitch), sp = sin(u.pitch);",
        "  float3 rp = float3(ray.x, ray.y * cp - ray.z * sp, ray.y * sp + ray.z * cp);",
        "  float cy = cos(u.yaw), sy = sin(u.yaw);",
        "  float3 d = float3(rp.x * cy - rp.z * sy, rp.y, rp.x * sy + rp.z * cy);",
        "  float lon = atan2(d.x, -d.z);",
        "  float lat = asin(clamp(d.y, -1.0f, 1.0f));",
        "  float uCoord = lon / max(0.35f, u.hSpan) + 0.5f;",
        "  float vCoord = 0.5f - lat / max(0.35f, u.vSpan);",
        "  if (u.wraps > 0.5f) {",
        "    return pano.sample(repSamp, float2(uCoord, clamp(vCoord, 0.0005f, 0.9995f)));",
        "  }",
        "  float outU = max(-uCoord, uCoord - 1.0f);",
        "  float outV = max(-vCoord, vCoord - 1.0f);",
        "  float edge = max(outU, outV);",
        "  float4 col = pano.sample(clampSamp, float2(clamp(uCoord, 0.0005f, 0.9995f), clamp(vCoord, 0.0005f, 0.9995f)));",
        "  if (edge > 0.0f) {",
        "    float fade = smoothstep(0.0f, 0.06f, edge);",
        "    col = mix(col, float4(0.05f, 0.05f, 0.06f, 1.0f), fade);",
        "  }",
        "  return float4(col.rgb, 1.0f);",
        "}",
        "inline float4 sampleSeamlessWide(texture2d<float> pano, sampler samp, float t, float v) {",
        "  const float margin = 0.07f;",
        "  float u1 = margin + t * (1.0f - margin);",
        "  float4 c1 = pano.sample(samp, float2(clamp(u1, 0.0005f, 0.9995f), v));",
        "  if (t > 1.0f - margin) {",
        "    float alpha = smoothstep(0.0f, 1.0f, (t - (1.0f - margin)) / margin);",
        "    float u2 = t - (1.0f - margin);",
        "    float4 c2 = pano.sample(samp, float2(clamp(u2, 0.0005f, 0.9995f), v));",
        "    return mix(c1, c2, alpha);",
        "  }",
        "  return c1;",
        "}",
        "fragment float4 panoLittlePlanetFragment(",
        "  VSOut in [[stage_in]],",
        "  constant PlanetUniforms& u [[buffer(0)]],",
        "  texture2d<float> pano [[texture(0)]],",
        "  sampler repSamp [[sampler(0)]],",
        "  sampler clampSamp [[sampler(1)]]",
        ") {",
        "  float2 glFrag = float2(in.position.x, u.size.y - in.position.y);",
        "  float minDim = max(1.0f, min(u.size.x, u.size.y));",
        "  float2 p = (glFrag - 0.5f * u.size) / (0.5f * minDim);",
        "  float r = length(p) / max(0.22f, u.zoom);",
        "  float phi = atan2(p.y, p.x) + u.spin;",
        "  float lat = 2.0f * atan(r) - 1.5707963f + u.tilt;",
        "  if (u.inverted > 0.5f) { lat = -lat; }",
        "  float t = glFract(phi / 6.2831853f + 0.5f);",
        "  if (u.wraps > 0.5f && u.vSpan >= 2.85f) {",
        "    float v = clamp(0.5f - lat / 3.1415926f, 0.0005f, 0.9995f);",
        "    return float4(pano.sample(repSamp, float2(t, v)).rgb, 1.0f);",
        "  }",
        "  float effectiveVSpan = 2.65f;",
        "  float vRaw = 0.5f - lat / effectiveVSpan;",
        "  float vClamped = clamp(vRaw, 0.002f, 0.998f);",
        "  float4 col = (u.wraps > 0.5f)",
        "    ? pano.sample(repSamp, float2(t, vClamped))",
        "    : sampleSeamlessWide(pano, clampSamp, t, vClamped);",
        "  if (vRaw < 0.0f) {",
        "    float k = smoothstep(0.0f, 0.35f, -vRaw);",
        "    col.rgb = mix(col.rgb, u.zenith.rgb, k);",
        "  } else if (vRaw > 1.0f) {",
        "    float k = smoothstep(0.0f, 0.25f, vRaw - 1.0f);",
        "    col.rgb = mix(col.rgb, u.nadir.rgb, k);",
        "  }",
        "  if (r < 0.10f) {",
        "    float coreBlend = 1.0f - smoothstep(0.0f, 0.10f, r);",
        "    float3 poleColor = (u.inverted > 0.5f) ? u.zenith.rgb : u.nadir.rgb;",
        "    col.rgb = mix(col.rgb, poleColor, coreBlend * 0.55f);",
        "  }",
        "  return float4(col.rgb, 1.0f);",
        "}"
    ].joined(separator: "\n")

    private init() {
        guard let dev = MTLCreateSystemDefaultDevice(),
              let queue = dev.makeCommandQueue(),
              let library = Log.engine.catching("compile scene metal shaders", { try dev.makeLibrary(source: Self.shaderSource, options: nil) }),
              let vert = library.makeFunction(name: "panoVertex"),
              let lookFrag = library.makeFunction(name: "panoLookAroundFragment"),
              let planetFrag = library.makeFunction(name: "panoLittlePlanetFragment") else {
            self.device = nil
            self.commandQueue = nil
            self.lookAroundPipeline = nil
            self.littlePlanetDisplayPipeline = nil
            self.littlePlanetOffscreenPipeline = nil
            self.repeatSampler = nil
            self.clampSampler = nil
            return
        }

        self.device = dev
        self.commandQueue = queue

        func buildPipeline(fragment: MTLFunction, pixelFormat: MTLPixelFormat) -> MTLRenderPipelineState? {
            let desc = MTLRenderPipelineDescriptor()
            desc.vertexFunction = vert
            desc.fragmentFunction = fragment
            desc.colorAttachments[0].pixelFormat = pixelFormat
            return Log.engine.catching("create scene render pipeline", { try dev.makeRenderPipelineState(descriptor: desc) })
        }

        self.lookAroundPipeline = buildPipeline(fragment: lookFrag, pixelFormat: .bgra8Unorm)
        self.littlePlanetDisplayPipeline = buildPipeline(fragment: planetFrag, pixelFormat: .bgra8Unorm)
        self.littlePlanetOffscreenPipeline = buildPipeline(fragment: planetFrag, pixelFormat: .rgba8Unorm)

        let repDesc = MTLSamplerDescriptor()
        repDesc.minFilter = .linear
        repDesc.magFilter = .linear
        repDesc.sAddressMode = .repeat
        repDesc.tAddressMode = .clampToEdge
        self.repeatSampler = dev.makeSamplerState(descriptor: repDesc)

        let clampDesc = MTLSamplerDescriptor()
        clampDesc.minFilter = .linear
        clampDesc.magFilter = .linear
        clampDesc.sAddressMode = .clampToEdge
        clampDesc.tAddressMode = .clampToEdge
        self.clampSampler = dev.makeSamplerState(descriptor: clampDesc)
    }

    var isAvailable: Bool {
        device != nil && commandQueue != nil && lookAroundPipeline != nil && littlePlanetDisplayPipeline != nil
    }

    static func maxMetalTextureDimension(for device: MTLDevice?) -> Int {
        #if targetEnvironment(simulator)
        return 8_192
        #else
        guard let device else { return 8_192 }
        return device.supportsFamily(.apple3) ? 16_384 : 8_192
        #endif
    }

    static var maxMetalTextureDimension: Int {
        maxMetalTextureDimension(for: shared.device)
    }

    static func clampedTextureRGBA8(rgbaBytes: Data, width: Int, height: Int, maxDimension: Int = maxMetalTextureDimension) -> (data: Data, width: Int, height: Int)? {
        let (px, overflow) = width.multipliedReportingOverflow(by: height)
        let (byteLen, bOverflow) = px.multipliedReportingOverflow(by: 4)
        guard width > 0, height > 0, !overflow, !bOverflow, rgbaBytes.count >= byteLen else {
            return nil
        }
        let maxSide = max(width, height)
        guard maxSide > maxDimension else {
            return (rgbaBytes, width, height)
        }
        let scale = Double(maxDimension) / Double(maxSide)
        let dstW = max(1, min(maxDimension, Int((Double(width) * scale).rounded())))
        let dstH = max(1, min(maxDimension, Int((Double(height) * scale).rounded())))
        let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let srcInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue).union(.byteOrder32Big)
        let dstInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        var out = Data(count: dstW * dstH * 4)
        let ok: Bool = autoreleasepool {
            guard let provider = CGDataProvider(data: rgbaBytes as CFData),
                  let cg = CGImage(
                      width: width,
                      height: height,
                      bitsPerComponent: 8,
                      bitsPerPixel: 32,
                      bytesPerRow: width * 4,
                      space: srgb,
                      bitmapInfo: srcInfo,
                      provider: provider,
                      decode: nil,
                      shouldInterpolate: true,
                      intent: .defaultIntent
                  ) else {
                return false
            }
            return out.withUnsafeMutableBytes { rawDst in
                guard let base = rawDst.baseAddress,
                      let ctx = CGContext(
                          data: base,
                          width: dstW,
                          height: dstH,
                          bitsPerComponent: 8,
                          bytesPerRow: dstW * 4,
                          space: srgb,
                          bitmapInfo: dstInfo.rawValue
                      ) else {
                    return false
                }
                ctx.interpolationQuality = .high
                ctx.draw(cg, in: CGRect(x: 0, y: 0, width: dstW, height: dstH))
                return true
            }
        }
        return ok ? (out, dstW, dstH) : nil
    }

    func makePanoramaTexture(rgbaBytes: Data, width: Int, height: Int) -> MTLTexture? {
        guard let dev = device,
              let clamped = Self.clampedTextureRGBA8(
                  rgbaBytes: rgbaBytes,
                  width: width,
                  height: height,
                  maxDimension: Self.maxMetalTextureDimension(for: dev)
              ) else {
            return nil
        }
        let texW = clamped.width
        let texH = clamped.height
        let desc = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba8Unorm,
            width: texW,
            height: texH,
            mipmapped: false
        )
        desc.usage = [.shaderRead]
        desc.storageMode = .shared
        guard let tex = dev.makeTexture(descriptor: desc) else { return nil }
        clamped.data.withUnsafeBytes { raw in
            guard let base = raw.baseAddress else { return }
            tex.replace(
                region: MTLRegionMake2D(0, 0, texW, texH),
                mipmapLevel: 0,
                withBytes: base,
                bytesPerRow: texW * 4
            )
        }
        return tex
    }

    func drawLookAround(
        in view: MTKView,
        panoramaTexture: MTLTexture,
        projection: JXLPanoramaProjection,
        yaw: Float,
        pitch: Float,
        fovDegrees: Float
    ) {
        guard let queue = commandQueue,
              let pipeline = lookAroundPipeline,
              let rep = repeatSampler,
              let clamp = clampSampler,
              let drawable = view.currentDrawable,
              let passDesc = view.currentRenderPassDescriptor,
              let cmd = queue.makeCommandBuffer() else {
            return
        }
        let w = Float(max(1, view.drawableSize.width))
        let h = Float(max(1, view.drawableSize.height))
        let halfRad = max(15.0, min(110.0, fovDegrees)) * (.pi / 360.0)
        var uniforms = JXLLookAroundUniforms(
            size: SIMD2<Float>(w, h),
            yaw: yaw,
            pitch: pitch,
            tanHalfFov: tan(halfRad),
            aspect: w / h,
            hSpan: projection.horizontalSpanRadians,
            vSpan: projection.verticalSpanRadians,
            wraps: projection.wrapsHorizontally ? 1.0 : 0.0
        )
        passDesc.colorAttachments[0].loadAction = .dontCare
        passDesc.colorAttachments[0].storeAction = .store
        if let enc = cmd.makeRenderCommandEncoder(descriptor: passDesc) {
            enc.setRenderPipelineState(pipeline)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<JXLLookAroundUniforms>.stride, index: 0)
            enc.setFragmentTexture(panoramaTexture, index: 0)
            enc.setFragmentSamplerState(rep, index: 0)
            enc.setFragmentSamplerState(clamp, index: 1)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            enc.endEncoding()
        }
        cmd.present(drawable)
        cmd.commit()
    }

    func drawLittlePlanet(
        in view: MTKView,
        panoramaTexture: MTLTexture,
        projection: JXLPanoramaProjection,
        spin: Float,
        zoom: Float,
        tilt: Float,
        inverted: Bool
    ) {
        guard let queue = commandQueue,
              let pipeline = littlePlanetDisplayPipeline,
              let rep = repeatSampler,
              let clamp = clampSampler,
              let drawable = view.currentDrawable,
              let passDesc = view.currentRenderPassDescriptor,
              let cmd = queue.makeCommandBuffer() else {
            return
        }
        let w = Float(max(1, view.drawableSize.width))
        let h = Float(max(1, view.drawableSize.height))
        var uniforms = JXLLittlePlanetUniforms(
            size: SIMD2<Float>(w, h),
            spin: spin,
            zoom: zoom,
            tilt: tilt,
            hSpan: projection.horizontalSpanRadians,
            vSpan: projection.verticalSpanRadians,
            wraps: projection.wrapsHorizontally ? 1.0 : 0.0,
            inverted: inverted ? 1.0 : 0.0,
            zenith: SIMD4<Float>(projection.zenithColor.x, projection.zenithColor.y, projection.zenithColor.z, 1.0),
            nadir: SIMD4<Float>(projection.nadirColor.x, projection.nadirColor.y, projection.nadirColor.z, 1.0)
        )
        passDesc.colorAttachments[0].loadAction = .dontCare
        passDesc.colorAttachments[0].storeAction = .store
        if let enc = cmd.makeRenderCommandEncoder(descriptor: passDesc) {
            enc.setRenderPipelineState(pipeline)
            enc.setFragmentBytes(&uniforms, length: MemoryLayout<JXLLittlePlanetUniforms>.stride, index: 0)
            enc.setFragmentTexture(panoramaTexture, index: 0)
            enc.setFragmentSamplerState(rep, index: 0)
            enc.setFragmentSamplerState(clamp, index: 1)
            enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
            enc.endEncoding()
        }
        cmd.present(drawable)
        cmd.commit()
    }

    func renderLittlePlanetRGBA8(
        sourceRGBA: Data,
        sourceWidth: Int,
        sourceHeight: Int,
        projection: JXLPanoramaProjection,
        outputSide: Int,
        spin: Float,
        zoom: Float,
        tilt: Float,
        inverted: Bool
    ) async -> Data? {
        let side = max(128, min(4096, outputSide))
        if let dev = device,
           let queue = commandQueue,
           let pipeline = littlePlanetOffscreenPipeline,
           let rep = repeatSampler,
           let clamp = clampSampler,
           let srcTex = makePanoramaTexture(rgbaBytes: sourceRGBA, width: sourceWidth, height: sourceHeight) {
            let gpuResult: Data? = await withCheckedContinuation { cont in
                let desc = MTLTextureDescriptor.texture2DDescriptor(
                    pixelFormat: .rgba8Unorm,
                    width: side,
                    height: side,
                    mipmapped: false
                )
                desc.usage = [.renderTarget]
                desc.storageMode = .shared
                guard let dstTex = dev.makeTexture(descriptor: desc),
                      let cmd = queue.makeCommandBuffer() else {
                    cont.resume(returning: nil)
                    return
                }
                let pass = MTLRenderPassDescriptor()
                pass.colorAttachments[0].texture = dstTex
                pass.colorAttachments[0].loadAction = .dontCare
                pass.colorAttachments[0].storeAction = .store
                if let enc = cmd.makeRenderCommandEncoder(descriptor: pass) {
                    var uniforms = JXLLittlePlanetUniforms(
                        size: SIMD2<Float>(Float(side), Float(side)),
                        spin: spin,
                        zoom: zoom,
                        tilt: tilt,
                        hSpan: projection.horizontalSpanRadians,
                        vSpan: projection.verticalSpanRadians,
                        wraps: projection.wrapsHorizontally ? 1.0 : 0.0,
                        inverted: inverted ? 1.0 : 0.0,
                        zenith: SIMD4<Float>(projection.zenithColor.x, projection.zenithColor.y, projection.zenithColor.z, 1.0),
                        nadir: SIMD4<Float>(projection.nadirColor.x, projection.nadirColor.y, projection.nadirColor.z, 1.0)
                    )
                    enc.setRenderPipelineState(pipeline)
                    enc.setFragmentBytes(&uniforms, length: MemoryLayout<JXLLittlePlanetUniforms>.stride, index: 0)
                    enc.setFragmentTexture(srcTex, index: 0)
                    enc.setFragmentSamplerState(rep, index: 0)
                    enc.setFragmentSamplerState(clamp, index: 1)
                    enc.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
                    enc.endEncoding()
                }
                cmd.addCompletedHandler { buf in
                    guard buf.status == .completed else {
                        cont.resume(returning: nil)
                        return
                    }
                    var out = Data(count: side * side * 4)
                    out.withUnsafeMutableBytes { raw in
                        if let ptr = raw.baseAddress {
                            dstTex.getBytes(
                                ptr,
                                bytesPerRow: side * 4,
                                from: MTLRegionMake2D(0, 0, side, side),
                                mipmapLevel: 0
                            )
                        }
                    }
                    cont.resume(returning: out)
                }
                cmd.commit()
            }
            if let gpuResult {
                return gpuResult
            }
        }

        return await Task.detached(priority: .userInitiated) {
            Self.renderLittlePlanetCPU(
                sourceRGBA: sourceRGBA,
                sourceWidth: sourceWidth,
                sourceHeight: sourceHeight,
                projection: projection,
                outputSide: side,
                spin: spin,
                zoom: zoom,
                tilt: tilt,
                inverted: inverted
            )
        }.value
    }

    static func renderLittlePlanetCPU(
        sourceRGBA: Data,
        sourceWidth: Int,
        sourceHeight: Int,
        projection: JXLPanoramaProjection,
        outputSide: Int,
        spin: Float,
        zoom: Float,
        tilt: Float,
        inverted: Bool
    ) -> Data {
        let side = max(64, outputSide)
        var out = [UInt8](repeating: 255, count: side * side * 4)
        let fSide = Float(side)
        let half = fSide * 0.5
        let safeZoom = max(0.22, zoom)
        let effectiveVSpan: Float = 2.65
        let zenith = projection.zenithColor
        let nadir = projection.nadirColor

        func smoothstep(_ e0: Float, _ e1: Float, _ x: Float) -> Float {
            let t = min(1.0, max(0.0, (x - e0) / max(1e-6, e1 - e0)))
            return t * t * (3.0 - 2.0 * t)
        }

        sourceRGBA.withUnsafeBytes { raw in
            guard let src = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }

            func sampleTex(_ u: Float, _ v: Float) -> SIMD3<Float> {
                let cu = min(1.0, max(0.0, u)) * Float(sourceWidth - 1)
                let cv = min(1.0, max(0.0, v)) * Float(sourceHeight - 1)
                let x0 = Int(cu)
                let y0 = Int(cv)
                let x1 = min(sourceWidth - 1, x0 + 1)
                let y1 = min(sourceHeight - 1, y0 + 1)
                let fx = cu - Float(x0)
                let fy = cv - Float(y0)
                let w00 = (1.0 - fx) * (1.0 - fy)
                let w10 = fx * (1.0 - fy)
                let w01 = (1.0 - fx) * fy
                let w11 = fx * fy
                let o00 = (y0 * sourceWidth + x0) * 4
                let o10 = (y0 * sourceWidth + x1) * 4
                let o01 = (y1 * sourceWidth + x0) * 4
                let o11 = (y1 * sourceWidth + x1) * 4
                let r = (Float(src[o00]) * w00 + Float(src[o10]) * w10 + Float(src[o01]) * w01 + Float(src[o11]) * w11) / 255.0
                let g = (Float(src[o00 + 1]) * w00 + Float(src[o10 + 1]) * w10 + Float(src[o01 + 1]) * w01 + Float(src[o11 + 1]) * w11) / 255.0
                let b = (Float(src[o00 + 2]) * w00 + Float(src[o10 + 2]) * w10 + Float(src[o01 + 2]) * w01 + Float(src[o11 + 2]) * w11) / 255.0
                return SIMD3<Float>(r, g, b)
            }

            for y in 0..<side {
                let glY = fSide - (Float(y) + 0.5)
                let py = (glY - half) / half
                for x in 0..<side {
                    let px = (Float(x) + 0.5 - half) / half
                    let r = hypot(px, py) / safeZoom
                    let phi = atan2(py, px) + spin
                    var lat = 2.0 * atan(r) - (.pi * 0.5) + tilt
                    if inverted { lat = -lat }
                    let rawT = phi / (.pi * 2.0) + 0.5
                    let t = rawT - floor(rawT)

                    var col: SIMD3<Float>
                    if projection.wrapsHorizontally && projection.verticalSpanRadians >= 2.85 {
                        let v = min(0.9995, max(0.0005, 0.5 - lat / .pi))
                        col = sampleTex(t, v)
                    } else {
                        let vRaw = 0.5 - lat / effectiveVSpan
                        let vClamped = min(0.998, max(0.002, vRaw))
                        if projection.wrapsHorizontally {
                            col = sampleTex(t, vClamped)
                        } else {
                            let margin: Float = 0.07
                            let u1 = margin + t * (1.0 - margin)
                            let c1 = sampleTex(u1, vClamped)
                            if t > 1.0 - margin {
                                let alpha = smoothstep(0.0, 1.0, (t - (1.0 - margin)) / margin)
                                let u2 = t - (1.0 - margin)
                                let c2 = sampleTex(u2, vClamped)
                                col = c1 * (1.0 - alpha) + c2 * alpha
                            } else {
                                col = c1
                            }
                        }
                        if vRaw < 0 {
                            let k = smoothstep(0.0, 0.35, -vRaw)
                            col = col * (1.0 - k) + zenith * k
                        } else if vRaw > 1 {
                            let k = smoothstep(0.0, 0.25, vRaw - 1.0)
                            col = col * (1.0 - k) + nadir * k
                        }
                        if r < 0.10 {
                            let coreBlend = (1.0 - smoothstep(0.0, 0.10, r)) * 0.55
                            let pole = inverted ? zenith : nadir
                            col = col * (1.0 - coreBlend) + pole * coreBlend
                        }
                    }

                    let o = (y * side + x) * 4
                    out[o] = UInt8(min(255, max(0, Int((col.x * 255.0).rounded()))))
                    out[o + 1] = UInt8(min(255, max(0, Int((col.y * 255.0).rounded()))))
                    out[o + 2] = UInt8(min(255, max(0, Int((col.z * 255.0).rounded()))))
                    out[o + 3] = 255
                }
            }
        }
        return Data(out)
    }
}

struct JXLPanoramaLookAroundMetalView: UIViewRepresentable {
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
    let yaw: Float
    let pitch: Float
    let fovDegrees: Float
    var textureID: UUID? = nil
    var accessibilityID: String = "jxl-scene-pano-surface"
    var onAccessibilityAdjust: ((Float, Float, Float) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(projection: projection)
    }

    func makeUIView(context: Context) -> UIView {
        if let device = JXLSceneGPU.shared.device,
           let tex = JXLSceneGPU.shared.makePanoramaTexture(rgbaBytes: rgbaBytes, width: width, height: height) {
            context.coordinator.texture = tex
            context.coordinator.textureID = textureID
            context.coordinator.projection = projection
            context.coordinator.yaw = yaw
            context.coordinator.pitch = pitch
            context.coordinator.fovDegrees = fovDegrees
            let mtk = MTKView(frame: .zero, device: device)
            mtk.colorPixelFormat = .bgra8Unorm
            mtk.framebufferOnly = true
            mtk.isPaused = true
            mtk.enableSetNeedsDisplay = true
            mtk.delegate = context.coordinator
            mtk.isAccessibilityElement = true
            mtk.accessibilityLabel = projection.isFull360 ? String(localized: "360 degree panorama") : String(localized: "Interactive panorama")
            mtk.accessibilityHint = String(localized: "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom.")
            mtk.accessibilityIdentifier = accessibilityID
            context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
            mtk.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
            mtk.setNeedsDisplay()
            return mtk
        }

        let imageView = UIImageView(frame: .zero)
        imageView.contentMode = .scaleAspectFit
        imageView.backgroundColor = .black
        imageView.image = JXLDecodedImage(rgbaBytes: rgbaBytes, width: width, height: height, bitDepth: 8).makeUIImage()
        imageView.isAccessibilityElement = true
        imageView.accessibilityLabel = String(localized: "Interactive panorama")
        imageView.accessibilityHint = String(localized: "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom.")
        imageView.accessibilityIdentifier = accessibilityID
        context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
        imageView.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
        return imageView
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        if let textureID, context.coordinator.textureID != textureID {
            context.coordinator.textureID = textureID
            if uiView is MTKView {
                context.coordinator.texture = JXLSceneGPU.shared.makePanoramaTexture(
                    rgbaBytes: rgbaBytes,
                    width: width,
                    height: height
                )
            } else if let imageView = uiView as? UIImageView {
                imageView.image = JXLDecodedImage(
                    rgbaBytes: rgbaBytes,
                    width: width,
                    height: height,
                    bitDepth: 8
                ).makeUIImage()
            }
        }
        context.coordinator.projection = projection
        context.coordinator.yaw = yaw
        context.coordinator.pitch = pitch
        context.coordinator.fovDegrees = fovDegrees
        context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
        uiView.accessibilityLabel = projection.isFull360 ? String(localized: "360 degree panorama") : String(localized: "Interactive panorama")
        uiView.accessibilityHint = String(localized: "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom.")
        uiView.accessibilityIdentifier = accessibilityID
        uiView.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
        if let mtk = uiView as? MTKView {
            mtk.setNeedsDisplay()
        }
    }

    @MainActor
    final class Coordinator: NSObject, MTKViewDelegate {
        var texture: MTLTexture?
        var textureID: UUID?
        var projection: JXLPanoramaProjection
        var yaw: Float = 0
        var pitch: Float = 0
        var fovDegrees: Float = 68
        var onAccessibilityAdjust: ((Float, Float, Float) -> Void)?

        init(projection: JXLPanoramaProjection) {
            self.projection = projection
        }

        func makeAccessibilityActions() -> [UIAccessibilityCustomAction] {
            guard onAccessibilityAdjust != nil else { return [] }
            return [
                UIAccessibilityCustomAction(name: String(localized: "Pan left")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(-0.22, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Pan right")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0.22, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Tilt up")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, -0.14, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Tilt down")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0.14, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Zoom in")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, -8); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Zoom out")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, 8); return true
                },
            ]
        }

        func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {
            if size.width > 0, size.height > 0 {
                view.setNeedsDisplay()
            }
        }

        func draw(in view: MTKView) {
            guard let texture else { return }
            JXLSceneGPU.shared.drawLookAround(
                in: view,
                panoramaTexture: texture,
                projection: projection,
                yaw: yaw,
                pitch: pitch,
                fovDegrees: fovDegrees
            )
        }
    }
}

struct JXLLittlePlanetMetalView: UIViewRepresentable {
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
    let spin: Float
    let zoom: Float
    let tilt: Float
    let inverted: Bool
    var onAccessibilityAdjust: ((Float, Float, Float) -> Void)? = nil

    func makeCoordinator() -> Coordinator {
        Coordinator(projection: projection)
    }

    func makeUIView(context: Context) -> UIView {
        if let device = JXLSceneGPU.shared.device,
           let tex = JXLSceneGPU.shared.makePanoramaTexture(rgbaBytes: rgbaBytes, width: width, height: height) {
            context.coordinator.texture = tex
            context.coordinator.projection = projection
            context.coordinator.spin = spin
            context.coordinator.zoom = zoom
            context.coordinator.tilt = tilt
            context.coordinator.inverted = inverted
            let mtk = MTKView(frame: .zero, device: device)
            mtk.colorPixelFormat = .bgra8Unorm
            mtk.framebufferOnly = true
            mtk.isPaused = true
            mtk.enableSetNeedsDisplay = true
            mtk.delegate = context.coordinator
            mtk.isAccessibilityElement = true
            mtk.accessibilityLabel = String(localized: "Little planet projection")
            mtk.accessibilityHint = String(localized: "Drag to spin and tilt, pinch to zoom, or use VoiceOver actions.")
            mtk.accessibilityIdentifier = "jxl-scene-planet-surface"
            context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
            mtk.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
            mtk.setNeedsDisplay()
            return mtk
        }

        let imageView = UIImageView(frame: .zero)
        imageView.contentMode = .scaleAspectFit
        imageView.backgroundColor = .black
        let fallback = JXLSceneGPU.renderLittlePlanetCPU(
            sourceRGBA: rgbaBytes,
            sourceWidth: width,
            sourceHeight: height,
            projection: projection,
            outputSide: 512,
            spin: spin,
            zoom: zoom,
            tilt: tilt,
            inverted: inverted
        )
        imageView.image = JXLDecodedImage(rgbaBytes: fallback, width: 512, height: 512, bitDepth: 8).makeUIImage()
        imageView.isAccessibilityElement = true
        imageView.accessibilityLabel = String(localized: "Little planet projection")
        imageView.accessibilityHint = String(localized: "Drag to spin and tilt, pinch to zoom, or use VoiceOver actions.")
        imageView.accessibilityIdentifier = "jxl-scene-planet-surface"
        context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
        imageView.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
        return imageView
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        context.coordinator.projection = projection
        context.coordinator.spin = spin
        context.coordinator.zoom = zoom
        context.coordinator.tilt = tilt
        context.coordinator.inverted = inverted
        context.coordinator.onAccessibilityAdjust = onAccessibilityAdjust
        uiView.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
        if let mtk = uiView as? MTKView {
            mtk.setNeedsDisplay()
        }
    }

    @MainActor
    final class Coordinator: NSObject, MTKViewDelegate {
        var texture: MTLTexture?
        var projection: JXLPanoramaProjection
        var spin: Float = 0.35
        var zoom: Float = 0.54
        var tilt: Float = 0
        var inverted: Bool = false
        var onAccessibilityAdjust: ((Float, Float, Float) -> Void)?

        init(projection: JXLPanoramaProjection) {
            self.projection = projection
        }

        func makeAccessibilityActions() -> [UIAccessibilityCustomAction] {
            guard onAccessibilityAdjust != nil else { return [] }
            return [
                UIAccessibilityCustomAction(name: String(localized: "Spin left")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(-0.25, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Spin right")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0.25, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Tilt up")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, -0.08, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Tilt down")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0.08, 0); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Zoom in")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, 0.12); return true
                },
                UIAccessibilityCustomAction(name: String(localized: "Zoom out")) { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, -0.12); return true
                },
            ]
        }

        func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

        func draw(in view: MTKView) {
            guard let texture else { return }
            JXLSceneGPU.shared.drawLittlePlanet(
                in: view,
                panoramaTexture: texture,
                projection: projection,
                spin: spin,
                zoom: zoom,
                tilt: tilt,
                inverted: inverted
            )
        }
    }
}
