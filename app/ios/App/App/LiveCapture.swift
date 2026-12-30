#if DEBUG
import AVFoundation

// The debug recorder owns the microphone for the entire take. Disk writes and
// recognition use separate queues, so a slow query cannot stall the recorder.
final class LiveCapture {
    private let engine = AVAudioEngine()
    private let writer = DispatchQueue(label: "folkfriend.stereo")
    private let analysis = DispatchQueue(label: "folkfriend.recognition", qos: .userInitiated)
    private let available = DispatchSemaphore(value: 16)
    private let detector: NativeDetector
    private var file: AVAudioFile?
    private var samples: [Float] = []
    private var frames = 0
    private var nextQuery = 0
    private var pendingQuery = DispatchSemaphore(value: 1)
    private var failure: String?
    private let onResult: (String) -> Void
    private let onFailure: (String) -> Void
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")

    init(detector: NativeDetector, onResult: @escaping (String) -> Void,
         onFailure: @escaping (String) -> Void) {
        self.detector = detector
        self.onResult = onResult
        self.onFailure = onFailure
    }

    func start() throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        guard format.channelCount == 2, format.commonFormat == .pcmFormatFloat32,
              !format.isInterleaved, format.sampleRate > 0 else {
            throw CocoaError(.featureUnsupported)
        }
        let rate = Int(format.sampleRate)
        nextQuery = 5 * rate
        samples.reserveCapacity(10 * rate)
        file = try AVAudioFile(forWriting: url, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: format.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false
        ])
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            self?.enqueue(buffer, rate: rate)
        }
        do {
            try engine.start()
        } catch {
            input.removeTap(onBus: 0)
            throw error
        }
    }

    private func enqueue(_ buffer: AVAudioPCMBuffer, rate: Int) {
        guard available.wait(timeout: .now()) == .success else {
            writer.async { self.fail("Audio writer fell behind.") }
            return
        }
        // The tap's memory is only valid for the duration of this callback.
        guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength),
              let src = buffer.floatChannelData, let dst = copy.floatChannelData else {
            available.signal()
            writer.async { self.fail("Could not copy stereo audio.") }
            return
        }
        copy.frameLength = buffer.frameLength
        for channel in 0..<2 {
            dst[channel].update(from: src[channel], count: Int(buffer.frameLength))
        }
        writer.async {
            defer { self.available.signal() }
            guard let file = self.file, self.failure == nil else { return }
            do {
                try file.write(from: copy)
                self.analyze(copy, rate: rate)
            } catch {
                self.fail(error.localizedDescription)
            }
        }
    }

    private func fail(_ message: String) {
        guard failure == nil else { return }
        failure = message
        DispatchQueue.main.async { self.onFailure(message) }
    }

    private func analyze(_ buffer: AVAudioPCMBuffer, rate: Int) {
        guard let channels = buffer.floatChannelData else { return }
        for i in 0..<Int(buffer.frameLength) {
            samples.append((channels[0][i] + channels[1][i]) * 0.5)
        }
        frames += Int(buffer.frameLength)
        guard frames >= nextQuery else { return }
        let end = samples.count - (frames - nextQuery)
        let start = max(0, end - 10 * rate)
        let window = Array(samples[start..<end])
        samples.removeFirst(start)
        let seconds = nextQuery / rate
        nextQuery += 5 * rate
        guard pendingQuery.wait(timeout: .now()) == .success else { return }
        analysis.async {
            defer { self.pendingQuery.signal() }
            do {
                let result = try self.detector.query(window, rate: UInt32(rate))
                let name = result.title ?? "Listening"
                DispatchQueue.main.async { self.onResult("\(seconds) s · \(name)") }
            } catch {
                self.writer.async { self.fail(error.localizedDescription) }
            }
        }
    }

    func stop(completion: @escaping (String?) -> Void) {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        writer.async {
            self.file = nil
            let error = self.failure
            DispatchQueue.main.async { completion(error) }
        }
    }
}
#endif
