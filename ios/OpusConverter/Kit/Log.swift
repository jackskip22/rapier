// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import os

struct Log: Sendable {
    static let subsystem = "app.opusconverter"
    static let io = Log("io")
    static let bridge = Log("bridge")
    static let engine = Log("engine")
    static let ui = Log("ui")

    let category: String
    private let logger: Logger

    init(_ category: String) {
        self.category = category
        self.logger = Logger(subsystem: Self.subsystem, category: category)
    }

    func dropped(_ what: StaticString, _ error: any Error) {
        let action = what.withUTF8Buffer { String(decoding: $0, as: UTF8.self) }
        let fault = String(describing: error)
        logger.error("dropped \(action, privacy: .public): \(fault, privacy: .private)")
    }

    @discardableResult
    func catching<T>(_ what: StaticString, _ work: () throws -> T) -> T? {
        do {
            return try work()
        } catch {
            dropped(what, error)
            return nil
        }
    }

    func catchingOptional<T>(_ what: StaticString, _ work: () throws -> T?) -> T? {
        do {
            return try work()
        } catch {
            dropped(what, error)
            return nil
        }
    }

    @discardableResult
    func catchingAsync<T>(_ what: StaticString, _ work: () async throws -> T, isolation: isolated (any Actor)? = #isolation) async -> T? {
        do {
            return try await work()
        } catch {
            dropped(what, error)
            return nil
        }
    }

    func catchingAsyncOptional<T>(_ what: StaticString, _ work: () async throws -> T?, isolation: isolated (any Actor)? = #isolation) async -> T? {
        do {
            return try await work()
        } catch {
            dropped(what, error)
            return nil
        }
    }
}
