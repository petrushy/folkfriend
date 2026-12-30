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

    func exportWAV(maxBytes: Int) throws -> URL {
        let input = try AVAudioFile(forReading: audio)
        guard let frames = history.finalFrame, input.length == frames, input.fileFormat.channelCount == 2,
              input.fileFormat.sampleRate == Double(history.sampleRate) else {
            throw CocoaError(.fileReadCorruptFile)
        }
        // Stereo 24-bit PCM costs six bytes per frame. Leave room for the header.
        guard maxBytes > 4096, input.length <= (maxBytes - 4096) / 6 else {
            throw CocoaError(.fileReadTooLarge)
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".wav")
        do {
            let output = try AVAudioFile(forWriting: url, settings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: input.fileFormat.sampleRate,
                AVNumberOfChannelsKey: 2,
                AVLinearPCMBitDepthKey: 24,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false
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
}
#endif
