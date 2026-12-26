import UIKit

struct JXLImageMemoryCache<Key: Hashable & Sendable>: Sendable {
    private struct Entry: Sendable {
        let image: UIImage
        let cost: Int
    }

    let maxCount: Int
    let maxCostBytes: Int
    private var entries: [Key: Entry] = [:]
    private var order: [Key] = []
    private(set) var totalCostBytes: Int = 0

    init(maxCount: Int, maxCostBytes: Int) {
        self.maxCount = max(1, maxCount)
        self.maxCostBytes = max(4_096, maxCostBytes)
    }

    var count: Int { entries.count }

    func contains(_ key: Key) -> Bool {
        entries[key] != nil
    }

    static func bitmapCostBytes(for image: UIImage) -> Int {
        if let cg = image.cgImage {
            return max(1, cg.bytesPerRow * cg.height)
        }
        let w = Int(ceil(image.size.width * image.scale))
        let h = Int(ceil(image.size.height * image.scale))
        return max(1, w * h * 4)
    }

    mutating func value(forKey key: Key) -> UIImage? {
        guard let entry = entries[key] else { return nil }
        if order.last != key {
            if let idx = order.firstIndex(of: key) {
                order.remove(at: idx)
            }
            order.append(key)
        }
        return entry.image
    }

    mutating func insert(_ image: UIImage, forKey key: Key) {
        let cost = Self.bitmapCostBytes(for: image)
        guard cost <= maxCostBytes else { return }

        if let old = entries.removeValue(forKey: key) {
            totalCostBytes = max(0, totalCostBytes - old.cost)
            if let idx = order.firstIndex(of: key) {
                order.remove(at: idx)
            }
        }
        entries[key] = Entry(image: image, cost: cost)
        order.append(key)
        totalCostBytes += cost

        while entries.count > maxCount || totalCostBytes > maxCostBytes {
            guard !order.isEmpty else { break }
            let victim = order.removeFirst()
            if let removed = entries.removeValue(forKey: victim) {
                totalCostBytes = max(0, totalCostBytes - removed.cost)
            }
        }
    }

    mutating func removeAll() {
        entries.removeAll()
        order.removeAll()
        totalCostBytes = 0
    }

    mutating func removeKeys(where predicate: (Key) -> Bool) {
        var removedAny = false
        for key in order where predicate(key) {
            if let removed = entries.removeValue(forKey: key) {
                totalCostBytes = max(0, totalCostBytes - removed.cost)
                removedAny = true
            }
        }
        if removedAny {
            order.removeAll(where: predicate)
        }
    }
}
