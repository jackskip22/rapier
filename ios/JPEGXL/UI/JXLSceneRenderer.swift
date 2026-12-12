// SPDX-License-Identifier: MIT
// Metal GPU panorama renderer (360° & wide Look Around + interactive/offscreen stereographic Little Planet),
// Core Motion gyroscope Look Around controller, and `JXLSceneViewModel` for the Scene panorama creator.
import CoreGraphics
import CoreMotion
import Foundation
import ImageIO
@preconcurrency import Metal
import MetalKit
import PhotosUI
import QuartzCore
import simd
import SwiftUI
import UIKit

enum JXLSceneExportKind: String, Equatable, Sendable {
    case panorama = "panorama"
    case littlePlanet = "little-planet"

    var label: String {
        switch self {
        case .panorama: return "Panorama"
        case .littlePlanet: return "Little Planet"
        }
    }
}

struct JXLSceneSavedRow: Identifiable, Equatable, Sendable {
    let id: UUID
    var filename: String
    var note: String
    var exportKind: JXLSceneExportKind
    var width: Int
    var height: Int
    var projection: JXLPanoramaProjection?
    var isSaving: Bool
    var jxlBytes: Data?
    var fileURL: URL?

    init(
        id: UUID = UUID(),
        filename: String,
        note: String,
        exportKind: JXLSceneExportKind,
        width: Int,
        height: Int,
        projection: JXLPanoramaProjection? = nil,
        isSaving: Bool = true,
        jxlBytes: Data? = nil,
        fileURL: URL? = nil
    ) {
        self.id = id
        self.filename = filename
        self.note = note
        self.exportKind = exportKind
        self.width = width
        self.height = height
        self.projection = projection
        self.isSaving = isSaving
        self.jxlBytes = jxlBytes
        self.fileURL = fileURL
    }
}

enum JXLSceneMetrics {
    /// Compares decoded RGBA8 pixels against rendered RGBA8 pixels (ignoring alpha).
    static func reopenedSummary(decodedRGBA: Data, renderedRGBA: Data) -> String {
        guard !renderedRGBA.isEmpty, decodedRGBA.count == renderedRGBA.count else {
            return "not opened again"
        }
        let maxDiff = decodedRGBA.withUnsafeBytes { decRaw -> Int in
            renderedRGBA.withUnsafeBytes { srcRaw -> Int in
                guard let dec = decRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                    return -1
                }
                var peak = 0
                let count = renderedRGBA.count
                var i = 0
                while i + 3 < count {
                    let dr = abs(Int(dec[i]) - Int(src[i]))
                    let dg = abs(Int(dec[i + 1]) - Int(src[i + 1]))
                    let db = abs(Int(dec[i + 2]) - Int(src[i + 2]))
                    if dr > peak { peak = dr }
                    if dg > peak { peak = dg }
                    if db > peak { peak = db }
                    i += 4
                }
                return peak
            }
        }
        if maxDiff < 0 { return "not opened again" }
        return maxDiff == 0
            ? "identical"
            : "max change \(maxDiff) of 255"
    }
}

// MARK: - Metal GPU Pipeline (Look Around & Stereographic Little Planet)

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

final class JXLSceneGPU: @unchecked Sendable {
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
              let library = try? dev.makeLibrary(source: Self.shaderSource, options: nil),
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
            return try? dev.makeRenderPipelineState(descriptor: desc)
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

    /// Maximum 2D texture side supported on the current Metal device.
    /// Physical Apple3+ GPUs (A9 and newer) support 16,384 px; earlier GPUs and the iOS Simulator Metal device cap 2D textures at 8,192 px.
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

    /// Renders a square stereographic Little Planet to top-row-first straight RGBA8 (Metal GPU with deterministic CPU fallback).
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

// MARK: - Core Motion Look Around Controller

@MainActor
final class JXLDeviceMotionLookController: ObservableObject {
    @Published var isActive = false
    private let manager = CMMotionManager()
    private var baselineYaw: Double?
    private var baselinePitch: Double?

    var isAvailable: Bool {
        manager.isDeviceMotionAvailable
    }

    func start(onDelta: @escaping @MainActor (Float, Float) -> Void) {
        guard manager.isDeviceMotionAvailable else { return }
        baselineYaw = nil
        baselinePitch = nil
        manager.deviceMotionUpdateInterval = 1.0 / 60.0
        manager.startDeviceMotionUpdates(using: .xArbitraryZVertical, to: .main) { [weak self] motion, _ in
            guard let motion else { return }
            let yaw = motion.attitude.yaw
            let pitch = motion.attitude.pitch
            Task { @MainActor [weak self] in
                guard let self else { return }
                if self.baselineYaw == nil {
                    self.baselineYaw = yaw
                    self.baselinePitch = pitch
                    return
                }
                let dy = Float(-(yaw - (self.baselineYaw ?? yaw)))
                let dp = Float(pitch - (self.baselinePitch ?? pitch))
                onDelta(dy, dp)
            }
        }
        isActive = true
    }

    func stop() {
        manager.stopDeviceMotionUpdates()
        baselineYaw = nil
        baselinePitch = nil
        isActive = false
    }
}

// MARK: - Interactive Metal Views (`Look Around` & `Little Planet`)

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
            mtk.accessibilityLabel = projection.isFull360 ? "360 degree panorama" : "Interactive panorama"
            mtk.accessibilityHint = "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom."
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
        imageView.accessibilityLabel = "Interactive panorama"
        imageView.accessibilityHint = "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom."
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
        uiView.accessibilityLabel = projection.isFull360 ? "360 degree panorama" : "Interactive panorama"
        uiView.accessibilityHint = "Drag to look around, pinch to zoom, or use VoiceOver actions to pan and zoom."
        uiView.accessibilityIdentifier = accessibilityID
        uiView.accessibilityCustomActions = context.coordinator.makeAccessibilityActions()
        if let mtk = uiView as? MTKView {
            mtk.setNeedsDisplay()
        }
    }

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
                UIAccessibilityCustomAction(name: "Pan left") { [weak self] _ in
                    self?.onAccessibilityAdjust?(-0.22, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: "Pan right") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0.22, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: "Tilt up") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, -0.14, 0); return true
                },
                UIAccessibilityCustomAction(name: "Tilt down") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0.14, 0); return true
                },
                UIAccessibilityCustomAction(name: "Zoom in") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, -8); return true
                },
                UIAccessibilityCustomAction(name: "Zoom out") { [weak self] _ in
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
            mtk.accessibilityLabel = "Little planet projection"
            mtk.accessibilityHint = "Drag to spin and tilt, pinch to zoom, or use VoiceOver actions."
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
        imageView.accessibilityLabel = "Little planet projection"
        imageView.accessibilityHint = "Drag to spin and tilt, pinch to zoom, or use VoiceOver actions."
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
                UIAccessibilityCustomAction(name: "Spin left") { [weak self] _ in
                    self?.onAccessibilityAdjust?(-0.25, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: "Spin right") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0.25, 0, 0); return true
                },
                UIAccessibilityCustomAction(name: "Tilt up") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, -0.08, 0); return true
                },
                UIAccessibilityCustomAction(name: "Tilt down") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0.08, 0); return true
                },
                UIAccessibilityCustomAction(name: "Zoom in") { [weak self] _ in
                    self?.onAccessibilityAdjust?(0, 0, 0.12); return true
                },
                UIAccessibilityCustomAction(name: "Zoom out") { [weak self] _ in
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

// MARK: - Sheet Models & Scene ViewModel

struct JXLSceneOpenedPreview: Identifiable {
    let id = UUID()
    let title: String
    let image: UIImage
    let info: JXLHeaderInfo?
    let media: JXLViewedMedia?
}

struct JXLSceneLookAroundItem: Identifiable {
    let id = UUID()
    let title: String
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
}

struct JXLSceneLittlePlanetItem: Identifiable {
    let id = UUID()
    let titleStem: String
    let rgbaBytes: Data
    let width: Int
    let height: Int
    let projection: JXLPanoramaProjection
}

@MainActor
final class JXLSceneViewModel: ObservableObject {
    @Published var sourceFrames: [JXLPanoramaSourceFrame] = [] { didSet { sourceFrameFileURLs = sourceFrames.map(\.fileURL) } }
    private var sourceFrameFileURLs: [URL] = []
    @Published var panorama: JXLStitchedPanorama?
    @Published var isStitching: Bool = false
    @Published var stitchStatusText: String = ""

    @Published var stitchOptions = JXLPanoramaStitchOptions()
    @Published var qualityChoice: JXLPanoramaQualityChoice = .high
    @Published var progressive: Bool = true

    @Published var isSaving: Bool = false
    @Published var savedRows: [JXLSceneSavedRow] = []
    @Published var showingSourceSheet: Bool = false
    @Published var problemText: String?

    @Published var openedPreview: JXLSceneOpenedPreview?
    @Published var lookAroundItem: JXLSceneLookAroundItem?
    @Published var littlePlanetItem: JXLSceneLittlePlanetItem?

    private let engine: JXLEngineProtocol
    private let stagingDirectory: URL
    private let sessionProtectionID = UUID()
    private var stitchTask: Task<Void, Never>?
    private var loadedDebugSample = false

    init(engine: JXLEngineProtocol = JXLEngine.shared) {
        self.engine = engine
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.scene-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.stagingDirectory = dir
        JXLActiveSessionProtector.setProtectedPaths([dir.path], forOwner: sessionProtectionID)
    }

    deinit {
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        stitchTask?.cancel()
        for url in sourceFrameFileURLs {
            Self.removeSceneFrameStagingFile(url)
        }
        try? FileManager.default.removeItem(at: stagingDirectory)
    }

    nonisolated private static func removeSceneFrameStagingFile(_ url: URL) {
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let parent = resolved.deletingLastPathComponent()
        let tempRootPath = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        guard parent.deletingLastPathComponent().path == tempRootPath else { return }
        let parentName = parent.lastPathComponent
        guard parentName.hasPrefix("app.jpegxl.scene-")
            || parentName.hasPrefix("app.jpegxl.picker-")
            || parentName.hasPrefix("app.jpegxl.pano-capture-") else { return }
        try? FileManager.default.removeItem(at: resolved)
        if (parentName.hasPrefix("app.jpegxl.picker-") || parentName.hasPrefix("app.jpegxl.pano-capture-")),
           let remaining = try? FileManager.default.contentsOfDirectory(atPath: parent.path),
           remaining.isEmpty {
            try? FileManager.default.removeItem(at: parent)
        }
    }

    var hasContent: Bool {
        !sourceFrames.isEmpty || panorama != nil || isStitching
    }

    var advancedSummary: String {
        var parts: [String] = [qualityChoice.title]
        if stitchOptions.layout != .auto {
            parts.append(stitchOptions.layout.title)
        }
        if stitchOptions.size != .full {
            parts.append(stitchOptions.size.title)
        }
        return parts.joined(separator: " \u{00B7} ")
    }

    // MARK: - Intake (Photos, Files, Guided Camera)

    func importPickedPhotos(_ results: [PHPickerResult], append: Bool = false) {
        guard !results.isEmpty else { return }
        stitchTask?.cancel()
        isStitching = true
        stitchStatusText = "Loading \(JXLWords.photos(results.count))"

        let eng = self.engine
        let existing = append ? sourceFrames : []

        stitchTask = Task { [weak self] in
            guard let self else { return }
            var stagedPickedURLs: [URL] = []
            var adoptedPaths = Set<String>()
            defer {
                for url in stagedPickedURLs where !adoptedPaths.contains(url.standardizedFileURL.path) {
                    Self.removeSceneFrameStagingFile(url)
                }
            }
            do {
                let picked = try await JXLPhotosService.loadFullQualityResults(results)
                stagedPickedURLs = picked.map(\.stagedFileURL)
                var loaded: [JXLPanoramaSourceFrame] = existing
                for item in picked {
                    try Task.checkCancellation()
                    let frame = try await JXLPanoramaStitcher.loadSourceFrame(
                        from: item.stagedFileURL,
                        preferredFilename: item.metadata.originalFilename,
                        engine: eng,
                        assetLocalIdentifier: item.metadata.localIdentifier
                    )
                    loaded.append(frame)
                }
                let keptPaths = Set(loaded.map { $0.fileURL.standardizedFileURL.path })
                adoptedPaths = keptPaths
                if !append {
                    for old in self.sourceFrames where !keptPaths.contains(old.fileURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(old.fileURL)
                    }
                }
                self.sourceFrames = loaded
                if !append {
                    self.clearSavedRows()
                }
                await self.runStitch(frames: loaded)
            } catch is CancellationError {
                self.isStitching = false
            } catch {
                self.isStitching = false
                self.stitchStatusText = ""
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
                }
            }
        }
    }

    func importFileURLs(_ urls: [URL], append: Bool = false, autoStitch: Bool = true, cleanupDirectory: URL? = nil) {
        guard !urls.isEmpty else { return }
        let outerLease = JXLSecurityScopeGate.acquire(urls)
        stitchTask?.cancel()
        isStitching = autoStitch
        stitchStatusText = "Loading photos"

        let eng = self.engine
        let stageDir = self.stagingDirectory
        let existing = append ? sourceFrames : []

        stitchTask = Task { [weak self] in
            defer {
                outerLease.release()
                if let cleanupDirectory {
                    Self.removeOwnedTemporaryImportDirectory(cleanupDirectory)
                }
            }
            guard let self else { return }
            do {
                let stagedCopies = try await Task.detached(priority: .userInitiated) { () -> [(localURL: URL, originalName: String)] in
                    try JXLSecurityScopeGate.withAccess(to: urls) {
                        let expanded = Self.expandImageURLs(urls)
                        guard !expanded.isEmpty else { return [] }
                        var copies: [(localURL: URL, originalName: String)] = []
                        for (index, url) in expanded.enumerated() {
                            try Task.checkCancellation()
                            let childLease = JXLSecurityScopeGate.acquire([url])
                            defer { childLease.release() }
                            let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL.lastPathComponent
                            let copyPair = try JXLFilesService.coordinateReading(at: url) { coordinatedURL -> (URL, String) in
                                let sourceSize = Int64((try? coordinatedURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                                try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: stageDir)
                                let localCopy = stageDir.appendingPathComponent("src-\(UUID().uuidString.prefix(8))-\(index)-\(logicalName)")
                                do {
                                    try FileManager.default.copyItem(at: coordinatedURL, to: localCopy)
                                    JXLScopedFileAccess.normalizeStagedFile(localCopy)
                                    return (localCopy, logicalName)
                                } catch {
                                    try? FileManager.default.removeItem(at: localCopy)
                                    throw JXLDiskSpace.normalizeWriteError(error)
                                }
                            }
                            copies.append((localURL: copyPair.0, originalName: copyPair.1))
                        }
                        return copies
                    }
                }.value
                guard !stagedCopies.isEmpty else {
                    self.isStitching = false
                    self.problemText = "No readable photos were found."
                    return
                }
                var adoptedPaths = Set<String>()
                defer {
                    for copy in stagedCopies where !adoptedPaths.contains(copy.localURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(copy.localURL)
                    }
                }
                var loaded: [JXLPanoramaSourceFrame] = existing
                for item in stagedCopies {
                    try Task.checkCancellation()
                    let frame = try await JXLPanoramaStitcher.loadSourceFrame(
                        from: item.localURL,
                        preferredFilename: item.originalName,
                        engine: eng
                    )
                    loaded.append(frame)
                }
                let keptPaths = Set(loaded.map { $0.fileURL.standardizedFileURL.path })
                adoptedPaths = keptPaths
                if !append {
                    for old in self.sourceFrames where !keptPaths.contains(old.fileURL.standardizedFileURL.path) {
                        Self.removeSceneFrameStagingFile(old.fileURL)
                    }
                }
                self.sourceFrames = loaded
                if !append {
                    self.clearSavedRows()
                }
                if autoStitch {
                    await self.runStitch(frames: loaded)
                } else {
                    self.isStitching = false
                    self.stitchStatusText = ""
                }
            } catch is CancellationError {
                self.isStitching = false
            } catch {
                self.isStitching = false
                self.stitchStatusText = ""
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
                }
            }
        }
    }

    nonisolated private static func removeOwnedTemporaryImportDirectory(_ dir: URL) {
        let std = dir.resolvingSymlinksInPath().standardizedFileURL
        let tempRootPath = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        let name = std.lastPathComponent
        guard std.deletingLastPathComponent().path == tempRootPath,
              (name.hasPrefix("app.jpegxl.drop-") || name.hasPrefix("app.jpegxl.paste-") || name.hasPrefix("app.jpegxl.pano-capture-")) else {
            return
        }
        try? FileManager.default.removeItem(at: std)
    }

    func importCapturedCameraURLs(_ urls: [URL]) {
        let captureParent = urls.first?.deletingLastPathComponent()
        importFileURLs(urls, append: false, autoStitch: true, cleanupDirectory: captureParent)
    }

    func removeSourceFrame(id: UUID) {
        let removed = sourceFrames.filter { $0.id == id }
        sourceFrames.removeAll { $0.id == id }
        for frame in removed {
            Self.removeSceneFrameStagingFile(frame.fileURL)
        }
        if sourceFrames.isEmpty {
            panorama = nil
            clearSavedRows()
        } else {
            restitchCurrentFrames()
        }
    }

    func moveSourceFrames(from offsets: IndexSet, to destination: Int) {
        sourceFrames.move(fromOffsets: offsets, toOffset: destination)
    }

    func restitchCurrentFrames() {
        guard !sourceFrames.isEmpty else { return }
        stitchTask?.cancel()
        let frames = sourceFrames
        stitchTask = Task { [weak self] in
            await self?.runStitch(frames: frames)
        }
    }

    func startOver() {
        stitchTask?.cancel()
        for frame in sourceFrames {
            Self.removeSceneFrameStagingFile(frame.fileURL)
        }
        sourceFrames = []
        panorama = nil
        isStitching = false
        stitchStatusText = ""
        clearSavedRows()
    }

    private func runStitch(frames: [JXLPanoramaSourceFrame]) async {
        guard !frames.isEmpty else {
            isStitching = false
            stitchStatusText = ""
            return
        }
        isStitching = true
        stitchStatusText = frames.count == 1 ? "Opening panorama" : "Stitching \(frames.count) photos"
        let opts = stitchOptions
        let eng = self.engine

        do {
            let stitched = try await Task.detached(priority: .userInitiated) { [weak self] in
                try await JXLPanoramaStitcher.stitch(
                    frames: frames,
                    options: opts,
                    engine: eng,
                    onProgress: { [weak self] msg in
                        Task { @MainActor [weak self] in
                            self?.stitchStatusText = msg
                        }
                    }
                )
            }.value
            guard !Task.isCancelled else { return }

            // Reflect automatic photo ordering back into sourceFrames
            let lookup = Dictionary(uniqueKeysWithValues: frames.map { ($0.id, $0) })
            let reordered = stitched.orderedFrameIDs.compactMap { lookup[$0] }
            if reordered.count == frames.count {
                self.sourceFrames = reordered
            }

            self.panorama = stitched
            self.isStitching = false
            self.stitchStatusText = ""
        } catch is CancellationError {
            self.isStitching = false
        } catch {
            self.isStitching = false
            self.stitchStatusText = ""
            self.problemText = JXLUserErrorFormatter.plainMessage(for: error)
        }
    }

    // MARK: - Interactive Viewers

    func openLookAround() {
        guard let pano = panorama else { return }
        lookAroundItem = JXLSceneLookAroundItem(
            title: pano.dimensionsText,
            rgbaBytes: pano.rgbaBytes,
            width: pano.width,
            height: pano.height,
            projection: pano.projection
        )
    }

    func openLittlePlanet() {
        guard let pano = panorama else { return }
        littlePlanetItem = JXLSceneLittlePlanetItem(
            titleStem: pano.titleStem,
            rgbaBytes: pano.rgbaBytes,
            width: pano.width,
            height: pano.height,
            projection: pano.projection
        )
    }

    // MARK: - JPEG XL Encoding & Saving

    func saveCurrentPanorama() {
        guard !isSaving, let pano = panorama else { return }
        isSaving = true

        let quality = qualityChoice
        let encodeOpts = quality.encodeOptions(progressive: progressive)
        let filename = "\(pano.titleStem).jxl"
        let rowID = UUID()
        let initialRow = JXLSceneSavedRow(
            id: rowID,
            filename: filename,
            note: "Encoding JPEG XL",
            exportKind: .panorama,
            width: pano.width,
            height: pano.height,
            projection: pano.projection,
            isSaving: true
        )
        savedRows.insert(initialRow, at: 0)

        let eng = self.engine
        let stageDir = self.stagingDirectory
        let pixels = pano.rgbaBytes
        let w = pano.width
        let h = pano.height

        Task { [weak self] in
            guard let self else { return }
            defer { self.isSaving = false }
            do {
                let encoded = try await eng.encodeRGBA8(
                    pixels,
                    width: w,
                    height: h,
                    options: encodeOpts,
                    onProgress: { [weak self] value in
                        let pct = max(0, min(100, Int((value * 100.0).rounded())))
                        Task { @MainActor [weak self] in
                            self?.updateRowNote(id: rowID, note: "Encoding \u{00B7} \(pct)%")
                        }
                    }
                )
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.bytes.count), at: stageDir)
                let outURL = stageDir.appendingPathComponent("\(rowID.uuidString.prefix(8))-\(filename)", isDirectory: false)
                do {
                    try encoded.bytes.write(to: outURL, options: .atomic)
                } catch {
                    try? FileManager.default.removeItem(at: outURL)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }
                let summary = "\(JXLWords.bytes(encoded.bytes.count)) \u{00B7} \(w.formatted()) \u{00D7} \(h.formatted())"
                self.completeRow(id: rowID, note: summary, jxlBytes: encoded.bytes, fileURL: outURL)
            } catch {
                self.markRowFailed(id: rowID, reason: JXLUserErrorFormatter.plainMessage(for: error))
            }
        }
    }

    func saveLittlePlanet(
        from item: JXLSceneLittlePlanetItem,
        spin: Float,
        zoom: Float,
        tilt: Float,
        inverted: Bool
    ) async -> JXLSceneSavedRow? {
        guard !isSaving else { return nil }
        isSaving = true
        defer { isSaving = false }

        let targetSide = min(2048, max(1024, min(item.width, item.height * 2)))
        let quality = qualityChoice
        let encodeOpts = quality.encodeOptions(progressive: progressive)
        let suffix = inverted ? "sky-tunnel" : "little-planet"
        let filename = "\(item.titleStem)-\(suffix).jxl"
        let rowID = UUID()

        let initialRow = JXLSceneSavedRow(
            id: rowID,
            filename: filename,
            note: "Rendering little planet",
            exportKind: .littlePlanet,
            width: targetSide,
            height: targetSide,
            projection: nil,
            isSaving: true
        )
        savedRows.insert(initialRow, at: 0)

        guard let planetRGBA = await JXLSceneGPU.shared.renderLittlePlanetRGBA8(
            sourceRGBA: item.rgbaBytes,
            sourceWidth: item.width,
            sourceHeight: item.height,
            projection: item.projection,
            outputSide: targetSide,
            spin: spin,
            zoom: zoom,
            tilt: tilt,
            inverted: inverted
        ) else {
            markRowFailed(id: rowID, reason: "Could not render little planet.")
            return nil
        }

        do {
            let encoded = try await engine.encodeRGBA8(
                planetRGBA,
                width: targetSide,
                height: targetSide,
                options: encodeOpts,
                onProgress: { [weak self] value in
                    let pct = max(0, min(100, Int((value * 100.0).rounded())))
                    Task { @MainActor [weak self] in
                        self?.updateRowNote(id: rowID, note: "Encoding \u{00B7} \(pct)%")
                    }
                }
            )
            try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.bytes.count), at: stagingDirectory)
            let outURL = stagingDirectory.appendingPathComponent("\(rowID.uuidString.prefix(8))-\(filename)", isDirectory: false)
            do {
                try encoded.bytes.write(to: outURL, options: .atomic)
            } catch {
                try? FileManager.default.removeItem(at: outURL)
                throw JXLDiskSpace.normalizeWriteError(error)
            }
            let summary = "\(JXLWords.bytes(encoded.bytes.count)) \u{00B7} \(targetSide.formatted()) \u{00D7} \(targetSide.formatted())"
            completeRow(id: rowID, note: summary, jxlBytes: encoded.bytes, fileURL: outURL)
            return savedRows.first { $0.id == rowID }
        } catch {
            markRowFailed(id: rowID, reason: JXLUserErrorFormatter.plainMessage(for: error))
            return nil
        }
    }

    func openSavedRow(_ row: JXLSceneSavedRow) {
        guard let bytes = row.jxlBytes else { return }
        let eng = self.engine
        Task { [weak self] in
            guard let self else { return }
            if let media = await JXLMediaViewerLoader.loadJPEGXLData(bytes, fileURL: row.fileURL, engine: eng) {
                let info = try? await eng.inspect(bytes)
                self.openedPreview = JXLSceneOpenedPreview(
                    title: row.filename,
                    image: media.primaryImage,
                    info: info,
                    media: media
                )
                return
            }
            if let decoded = try? await eng.decode(bytes), let ui = decoded.makeUIImage() {
                let info = try? await eng.inspect(bytes)
                self.openedPreview = JXLSceneOpenedPreview(
                    title: row.filename,
                    image: ui,
                    info: info,
                    media: nil
                )
            } else {
                self.problemText = "Could not open \(row.filename)."
            }
        }
    }

    func openLookAround(for row: JXLSceneSavedRow) {
        guard let bytes = row.jxlBytes else { return }
        let eng = self.engine
        let savedProj = row.projection
        Task { [weak self] in
            guard let self else { return }
            if let native = await Task.detached(priority: .userInitiated, operation: {
                Self.decodeJPEGXLWithImageIO(bytes)
            }).value {
                let proj = savedProj ?? JXLPanoramaProjection.detect(
                    width: native.width,
                    height: native.height,
                    isEquirectangularHint: false,
                    rgbaBytes: native.rgba
                )
                self.lookAroundItem = JXLSceneLookAroundItem(
                    title: row.filename,
                    rgbaBytes: native.rgba,
                    width: native.width,
                    height: native.height,
                    projection: proj
                )
                return
            }
            do {
                let decoded = try await eng.decode(bytes)
                let proj = savedProj ?? JXLPanoramaProjection.detect(
                    width: decoded.width,
                    height: decoded.height,
                    isEquirectangularHint: false,
                    rgbaBytes: decoded.rgbaBytes
                )
                self.lookAroundItem = JXLSceneLookAroundItem(
                    title: row.filename,
                    rgbaBytes: decoded.rgbaBytes,
                    width: decoded.width,
                    height: decoded.height,
                    projection: proj
                )
            } catch {
                self.problemText = "Could not open panorama: \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
    }

    func saveRowToPhotos(_ row: JXLSceneSavedRow) async -> Bool {
        guard let fileURL = row.fileURL else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: fileURL,
                preferredFilename: row.filename
            )
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = JXLUserErrorFormatter.plainMessage(for: error)
            return false
        }
    }

    func clearSavedRows() {
        for row in savedRows {
            if let url = row.fileURL {
                try? FileManager.default.removeItem(at: url)
            }
        }
        savedRows.removeAll()
    }

    // MARK: - Debug UI Test Fixture Loading (Test Bundle Only — Never Shipped in App)

    func loadDebugSampleIfRequested() {
        #if DEBUG
        guard !loadedDebugSample else { return }
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-JXLSampleSceneEmpty") {
            loadedDebugSample = true
            return
        }
        guard let dirIdx = args.firstIndex(of: "-JXLSampleSceneDir"),
              dirIdx + 1 < args.count else {
            return
        }
        loadedDebugSample = true
        let folder = URL(fileURLWithPath: args[dirIdx + 1], isDirectory: true)
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: folder,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        let imageURLs = entries
            .filter { ["jpg", "jpeg", "png", "heic", "jxl"].contains($0.pathExtension.lowercased()) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        guard !imageURLs.isEmpty else { return }

        if args.contains("-JXLSampleSceneChoosing") {
            importFileURLs(imageURLs, append: false, autoStitch: false)
            showingSourceSheet = true
        } else {
            importFileURLs(imageURLs, append: false, autoStitch: true)
        }
        #endif
    }

    // MARK: - Private Helpers

    nonisolated private static func decodeJPEGXLWithImageIO(_ bytes: Data) -> (rgba: Data, width: Int, height: Int)? {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let src = CGImageSourceCreateWithData(bytes as CFData, opts as CFDictionary),
              let cg = CGImageSourceCreateImageAtIndex(src, 0, opts as CFDictionary),
              cg.width > 0, cg.height > 0 else {
            return nil
        }
        let rgba = JXLMakerMediaReader.renderCGImageToStraightRGBA8(
            cg,
            targetWidth: cg.width,
            targetHeight: cg.height,
            orientation: 1
        )
        return (rgba, cg.width, cg.height)
    }

    nonisolated private static func expandImageURLs(_ urls: [URL]) -> [URL] {
        let allowed: Set<String> = ["jpg", "jpeg", "png", "heic", "heif", "tif", "tiff", "webp", "dng", "jxl"]
        var out: [URL] = []
        for url in urls {
            let scopeLease = JXLSecurityScopeGate.acquire([url])
            defer { scopeLease.release() }
            let unwrappedTop = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url)
            if unwrappedTop.placeholderURL != nil {
                if allowed.contains(unwrappedTop.logicalURL.pathExtension.lowercased()) {
                    out.append(url)
                }
                continue
            }
            let found: [URL] = (try? JXLFilesService.coordinateReading(at: url, forMetadataOnly: true) { coordinatedURL in
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir), isDir.boolValue {
                    if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: false) {
                        return children
                            .filter {
                                let ext = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.pathExtension.lowercased()
                                return allowed.contains(ext)
                            }
                            .sorted {
                                let lhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.lastPathComponent
                                let rhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($1).logicalURL.lastPathComponent
                                return lhs < rhs
                            }
                    }
                    return []
                }
                return [coordinatedURL]
            }) ?? []
            out.append(contentsOf: found)
        }
        return out
    }

    private func updateRowNote(id: UUID, note: String) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].note = note
    }

    private func completeRow(id: UUID, note: String, jxlBytes: Data, fileURL: URL) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].note = note
        savedRows[idx].isSaving = false
        savedRows[idx].jxlBytes = jxlBytes
        savedRows[idx].fileURL = fileURL
    }

    private func markRowFailed(id: UUID, reason: String) {
        guard let idx = savedRows.firstIndex(where: { $0.id == id }) else { return }
        savedRows[idx].filename = "Not saved"
        savedRows[idx].note = reason
        savedRows[idx].isSaving = false
    }
}
