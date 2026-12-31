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

#if DEBUG
extension NativeDetector.Result {
    // A held pitch can score 1.0 against a short contour. Suppress it in
    // the prototype without changing the engine or the web ranking.
    var acceptedMatch: Match? {
        guard contour.count >= 12, Set(contour).count >= 3,
              let best = results.first, best.score >= 0.6 else { return nil }
        return best
    }

    // Enough for the app's previous-tune bias (a gap of 0.15) and its list of
    // alternatives. Every checkpoint rewrites the journal, so it stays short.
    var candidates: [RecordingJournal.Candidate] {
        results.prefix(5).filter { $0.score >= results[0].score - 0.15 }.map {
            .init(tuneID: $0.setting.tune_id, settingID: $0.setting_id, title: $0.display_name, score: $0.score)
        }
    }
}
#endif
