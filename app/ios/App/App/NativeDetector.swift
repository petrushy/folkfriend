import Foundation

final class NativeDetector {
    struct Result: Decodable {
        struct Match: Decodable {
            let setting_id: String
            let display_name: String
            let score: Float
            let setting: Setting

            struct Setting: Decodable {
                let tune_id: String
            }
        }

        let contour: String
        let results: [Match]
    }

    private let handle: OpaquePointer

    init?(index: Data) {
        guard let handle = index.withUnsafeBytes({ bytes in
            ff_detector_create(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count)
        }) else { return nil }
        self.handle = handle
    }

    deinit {
        ff_detector_destroy(handle)
    }

    func query(_ samples: [Float], rate: UInt32) throws -> Result {
        guard let response = samples.withUnsafeBufferPointer({ buffer in
            ff_detector_query(handle, buffer.baseAddress, buffer.count, rate)
        }) else { throw CocoaError(.coderInvalidValue) }
        defer { ff_detector_free_result(response) }
        return try JSONDecoder().decode(Result.self, from: Data(bytes: response, count: strlen(response)))
    }
}

extension NativeDetector.Result {
    // A held pitch can score 1.0 against a short contour. Suppress it in
    // the prototype without changing the engine or the web ranking.
    var acceptedMatch: Match? {
        guard contour.count >= 12, Set(contour).count >= 3,
              let best = results.first, best.score >= 0.6 else { return nil }
        return best
    }
}
