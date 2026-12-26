import Metal
import QuartzCore
import SwiftUI

struct OpusHandleLight: UIViewRepresentable {
    struct Scene: Equatable, Sendable {
        var glass: SIMD4<Float>
        var lamp: SIMD4<Float>
        var rail: SIMD4<Float>
        var sheet: SIMD2<Float>
        var on: Float
        var pixel: Float = 1

        static func around(_ middle: CGPoint, _ size: CGSize, on: Double, rail: ClosedRange<CGFloat>, kept: ClosedRange<CGFloat>,
                           sheet width: CGFloat) -> (scene: Scene, center: CGPoint) {
            let lamp = CGPoint(x: width / 2, y: middle.y - 32)
            let away = CGVector(dx: middle.x - lamp.x, dy: middle.y - lamp.y), far = max(1, hypot(away.dx, away.dy))
            let center = CGPoint(x: middle.x + away.dx / far * 25, y: middle.y + away.dy / far * 25)
            let corner = CGPoint(x: center.x - side / 2, y: center.y - side / 2)
            return (Scene(
                glass: SIMD4(Float(middle.x - corner.x), Float(middle.y - corner.y), Float(size.width / 2), Float(size.height / 2)),
                lamp: SIMD4(Float(lamp.x - corner.x), Float(lamp.y - corner.y), 64, 0.43),
                rail: SIMD4([rail.lowerBound, rail.upperBound, kept.lowerBound, kept.upperBound].map { Float($0 - corner.x) }),
                sheet: SIMD2(Float(-corner.x), Float(width - corner.x)), on: Float(on)), center)
        }
    }

    nonisolated static let side: CGFloat = 240
    let scene: Scene

    func makeUIView(context: Context) -> OpusLightView { OpusLightView() }
    func updateUIView(_ view: OpusLightView, context: Context) { view.show(scene) }
}

final class OpusLightView: UIView {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    private var scene: OpusHandleLight.Scene?
    private var shown: OpusHandleLight.Scene?

    init() {
        super.init(frame: .zero)
        isOpaque = false
        isUserInteractionEnabled = false
        guard let layer = layer as? CAMetalLayer else { return }
        layer.pixelFormat = .bgra8Unorm
        layer.colorspace = CGColorSpace(name: CGColorSpace.sRGB)
        layer.presentsWithTransaction = true
    }

    @available(*, unavailable) required init?(coder: NSCoder) { nil }

    func show(_ scene: OpusHandleLight.Scene) {
        self.scene = scene
        draw()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        draw()
    }

    private func draw() {
        guard window != nil, var scene, let lamp = OpusLamp.shared, let layer = layer as? CAMetalLayer else { return }
        scene.pixel = 1 / Float(traitCollection.displayScale)
        guard scene != shown else { return }
        let pixels = (OpusHandleLight.side * traitCollection.displayScale).rounded()
        layer.device = lamp.device
        layer.drawableSize = CGSize(width: pixels, height: pixels)
        guard let drawable = layer.nextDrawable(), let work = lamp.draw(scene, into: drawable.texture) else { return }
        shown = scene
        work.commit()
        work.waitUntilScheduled()
        drawable.present()
    }
}

@MainActor
final class OpusLamp {
    static let shared = Log.ui.catching("prepare the light in the handles") { try OpusLamp() }

    private struct Missing: Error {}
    private static let across = 48, along = 64, rays = 28, fine = 2

    let device: any MTLDevice
    private let queue: any MTLCommandQueue
    private let send: any MTLRenderPipelineState
    private let paint: any MTLRenderPipelineState
    private let net: any MTLBuffer
    private let gathering: any MTLTexture
    private let fallen: any MTLTexture

    init() throws {
        guard let device = MTLCreateSystemDefaultDevice(), let queue = device.makeCommandQueue(), let library = device.makeDefaultLibrary() else { throw Missing() }
        let rays = MTLRenderPipelineDescriptor()
        rays.vertexFunction = library.makeFunction(name: "opusLightNode")
        rays.fragmentFunction = library.makeFunction(name: "opusLightMesh")
        rays.rasterSampleCount = 4
        rays.colorAttachments[0].pixelFormat = .rgba16Float
        rays.colorAttachments[0].isBlendingEnabled = true
        rays.colorAttachments[0].destinationRGBBlendFactor = .one
        rays.colorAttachments[0].destinationAlphaBlendFactor = .one
        let page = MTLRenderPipelineDescriptor()
        page.vertexFunction = library.makeFunction(name: "opusLightWhole")
        page.fragmentFunction = library.makeFunction(name: "opusLightPaint")
        page.colorAttachments[0].pixelFormat = .bgra8Unorm

        let square = MTLTextureDescriptor.texture2DDescriptor(
            pixelFormat: .rgba16Float, width: Int(OpusHandleLight.side) * Self.fine, height: Int(OpusHandleLight.side) * Self.fine, mipmapped: false)
        square.storageMode = .private
        square.usage = [.renderTarget, .shaderRead]
        guard let fallen = device.makeTexture(descriptor: square) else { throw Missing() }
        square.textureType = .type2DMultisample
        square.sampleCount = 4
        square.usage = .renderTarget
        var corners: [UInt16] = []
        for y in 0..<Self.along {
            for x in 0..<Self.across {
                let a = UInt16(y * (Self.across + 1) + x), b = a + UInt16(Self.across + 1)
                corners += [a, a + 1, b, b, a + 1, b + 1]
            }
        }
        guard let gathering = device.makeTexture(descriptor: square),
              let net = device.makeBuffer(bytes: corners, length: corners.count * MemoryLayout<UInt16>.stride) else { throw Missing() }
        (self.device, self.queue, self.net, self.gathering, self.fallen) = (device, queue, net, gathering, fallen)
        send = try device.makeRenderPipelineState(descriptor: rays)
        paint = try device.makeRenderPipelineState(descriptor: page)
    }

    func draw(_ scene: OpusHandleLight.Scene, into target: any MTLTexture) -> (any MTLCommandBuffer)? {
        var scene = scene
        let rays = MTLRenderPassDescriptor(), page = MTLRenderPassDescriptor()
        rays.colorAttachments[0].texture = gathering
        rays.colorAttachments[0].resolveTexture = fallen
        rays.colorAttachments[0].loadAction = .clear
        rays.colorAttachments[0].storeAction = .multisampleResolve
        page.colorAttachments[0].texture = target
        page.colorAttachments[0].loadAction = .dontCare
        page.colorAttachments[0].storeAction = .store
        guard let work = queue.makeCommandBuffer() else { return nil }
        if scene.on > 0 {
            guard let first = work.makeRenderCommandEncoder(descriptor: rays) else { return nil }
            first.setRenderPipelineState(send)
            first.setVertexBytes(&scene, length: MemoryLayout<OpusHandleLight.Scene>.stride, index: 0)
            first.drawIndexedPrimitives(
                type: .triangle, indexCount: Self.across * Self.along * 6, indexType: .uint16, indexBuffer: net, indexBufferOffset: 0, instanceCount: Self.rays)
            first.endEncoding()
        }
        guard let second = work.makeRenderCommandEncoder(descriptor: page) else { return nil }
        second.setRenderPipelineState(paint)
        second.setFragmentBytes(&scene, length: MemoryLayout<OpusHandleLight.Scene>.stride, index: 0)
        second.setFragmentTexture(fallen, index: 0)
        second.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
        second.endEncoding()
        return work
    }
}
