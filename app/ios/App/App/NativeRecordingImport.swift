#if DEBUG
import AVFoundation
import Foundation

// Only finished takes with a matching audio duration can enter Past Sessions.
struct NativeRecordingImport {
    let audio: URL
    let history: RecordingJournal

    init(id: String) throws {
        guard let uuid = UUID(uuidString: id) else { throw CocoaError(.fileReadInvalidFileName) }
        audio = try RecordingJournal.directory().appendingPathComponent(uuid.uuidString + ".caf")
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .iso8601
        history = try decoder.decode(RecordingJournal.self, from: Data(contentsOf: RecordingJournal.history(for: audio)))
        guard history.version == 1, let length = history.finalFrame, length > 0,
              history.sampleRate > 0, history.sampleRate <= 192000 else {
            throw CocoaError(.fileReadCorruptFile)
        }
    }

    // Stereo AAC as a stream of independent frames (ADTS). The app can play and
    // back up such a file in pieces, which it cannot do with WAV or M4A, and an
    // evening fits its import limit. The original PCM stays in the CAF.
    func exportAAC(maxBytes: Int) throws -> URL {
        let input = try AVAudioFile(forReading: audio)
        guard let frames = history.finalFrame, input.length == frames, input.fileFormat.channelCount == 2,
              input.fileFormat.sampleRate == Double(history.sampleRate) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // The encoder's rate varies a little around the target.
        let seconds = Double(frames) / input.fileFormat.sampleRate
        guard let bitRate = [256000, 192000, 128000].first(where: {
            Double($0) / 8 * seconds * 1.05 + 4096 <= Double(maxBytes)
        }) else { throw ImportError.tooLong }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".aac")
        do {
            let output = try AVAudioFile(forWriting: url, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC,
                AVSampleRateKey: input.fileFormat.sampleRate,
                AVNumberOfChannelsKey: 2,
                AVEncoderBitRateKey: bitRate
            ])
            guard let buffer = AVAudioPCMBuffer(pcmFormat: input.processingFormat, frameCapacity: 32768)
            else { throw CocoaError(.fileReadCorruptFile) }
            while input.framePosition < input.length {
                try input.read(into: buffer)
                guard buffer.frameLength > 0 else { throw CocoaError(.fileReadCorruptFile) }
                try output.write(from: buffer)
            }
            return url
        } catch {
            try? FileManager.default.removeItem(at: url)
            throw error
        }
    }

    private enum ImportError: LocalizedError {
        case tooLong
        var errorDescription: String? { "There is not enough room in the app for a recording this long." }
    }
}
#endif
