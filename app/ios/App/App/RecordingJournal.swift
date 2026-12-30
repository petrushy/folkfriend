#if DEBUG
import Foundation

// A checkpoint is a snapshot of one recording. Times refer to the audio
// sample clock, so a delayed query can still be located in the original CAF.
struct RecordingJournal: Codable {
    struct Window: Codable {
        let startFrame: Int
        let endFrame: Int
        let completedAt: Date
        let tuneID: String?
        let settingID: String?
        let title: String?
        let score: Float?
        // What the search returned, before the test screen's display rule. The
        // app applies its own rules to these on import. Absent in early takes.
        var contour: String? = nil
        var candidates: [Candidate]? = nil
    }

    struct Candidate: Codable {
        let tuneID: String
        let settingID: String
        let title: String
        let score: Float
    }

    var version = 1
    let startedAt: Date
    let sampleRate: Int
    var windows: [Window] = []
    var finalFrame: Int?
    var interruption: String?

    static func directory() throws -> URL {
        let manager = FileManager.default
        let support = try manager.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                      appropriateFor: nil, create: true)
        var folder = support.appendingPathComponent("LiveTests", isDirectory: true)
        try manager.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        return folder
    }

    static func history(for audio: URL) -> URL {
        audio.deletingPathExtension().appendingPathExtension("json")
    }

    func checkpoint(for audio: URL) throws {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .iso8601
        try encoder.encode(self).write(to: Self.history(for: audio), options: .atomic)
    }

    static func latestRecording() throws -> URL? {
        let files = try FileManager.default.contentsOfDirectory(
            at: directory(), includingPropertiesForKeys: [.creationDateKey, .fileSizeKey])
        return files.filter { file in
            guard file.pathExtension == "caf",
                  let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize else { return false }
            return size > 0
        }.max { first, second in
            let a = try? first.resourceValues(forKeys: [.creationDateKey]).creationDate
            let b = try? second.resourceValues(forKeys: [.creationDateKey]).creationDate
            return (a ?? .distantPast) < (b ?? .distantPast)
        }
    }
}
#endif
