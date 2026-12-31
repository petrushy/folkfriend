import AVFoundation
import Foundation

// Encodes stored recording pieces (ADTS AAC, see AACSegments.swift) again at a
// lower rate. Each piece comes back with exactly as many frames as it had, and
// every sound where it was, so the recording's timeline and the tunes marked on
// it stay right. One run of pieces that follow each other goes through ONE
// decoder and ONE encoder, so no gap or click appears between them.
//
// Not thread-safe: one owner queue.
final class AACResampler {
    enum Failure: LocalizedError {
        case damaged, incomplete
        var errorDescription: String? {
            switch self {
            case .damaged: return "part of the recording is damaged"
            case .incomplete: return "part of the recording could not be converted"
            }
        }
    }

    private static let framesPerPacket = AACSegment.framesPerPacket
    // Apple's encoder puts sound 2112 frames late. This much silence first makes
    // that three whole packets, which are then thrown away.
    private static let padding: AVAudioFrameCount = 960
    private static let latePackets = 3

    let folder: URL
    private let bitRate: Int
    private var channels = 0
    private var decoder: AVAudioConverter?
    private var encoder: AVAudioConverter?
    private var pcm: AVAudioPCMBuffer?
    private var output: AVAudioCompressedBuffer?
    private var dropped = 0
    private var wanted: [Int] = []      // frames in each piece not yet written
    private var piece = Data()
    private var pieceFrames = 0
    private(set) var written: [URL] = []

    init(folder: URL, bitRate: Int) throws {
        self.folder = folder
        self.bitRate = bitRate
        try? FileManager.default.removeItem(at: folder)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    // One stored piece. Its result is complete once the next has been given, or
    // the run has ended.
    func append(_ data: Data) throws {
        let whole = AACSegment.wholeFrames(data)
        guard whole.count > 0, whole.bytes == data.count, [1, 2].contains(whole.channels) else { throw Failure.damaged }
        if decoder == nil { try open(channels: whole.channels) }
        guard whole.channels == channels else { throw Failure.damaged }
        wanted.append(whole.count)
        try data.withUnsafeBytes { raw in
            let b = raw.bindMemory(to: UInt8.self)
            var at = 0
            while at < b.count {
                let length = Int(b[at + 3] & 3) << 11 | Int(b[at + 4]) << 3 | Int(b[at + 5]) >> 5
                let header = b[at + 1] & 1 == 1 ? 7 : 9
                // AAC-LC at 48 kHz, one block per frame: all the recorder writes.
                guard b[at + 2] & 0xFC == 0x4C, b[at + 6] & 3 == 0, length > header else { throw Failure.damaged }
                try autoreleasepool {
                    try decode(UnsafeRawBufferPointer(rebasing: raw[(at + header)..<(at + length)]))
                }
                at += length
            }
        }
    }

    // The end of a run of pieces. The next piece starts a new one.
    func endRun() throws {
        guard decoder != nil else { return }
        // Pushes the last sound out of both the decoder and the encoder.
        let silence = try buffer(AVAudioFrameCount(Self.framesPerPacket * (Self.latePackets + 1)))
        try encode(silence)
        try encode(nil)
        guard wanted.isEmpty, piece.isEmpty else { throw Failure.incomplete }
        decoder = nil
        encoder = nil
    }

    private func open(channels: Int) throws {
        var description = AudioStreamBasicDescription(
            mSampleRate: Double(AACSegment.sampleRate), mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: 0,
            mBytesPerPacket: 0, mFramesPerPacket: UInt32(Self.framesPerPacket), mBytesPerFrame: 0,
            mChannelsPerFrame: UInt32(channels), mBitsPerChannel: 0, mReserved: 0)
        guard let aac = AVAudioFormat(streamDescription: &description),
              let plain = AVAudioFormat(standardFormatWithSampleRate: Double(AACSegment.sampleRate),
                                        channels: AVAudioChannelCount(channels)),
              let decoder = AVAudioConverter(from: aac, to: plain),
              let encoder = AVAudioConverter(from: plain, to: aac) else { throw CocoaError(.featureUnsupported) }
        // Without this the first packet's worth is swallowed.
        decoder.primeMethod = .none
        encoder.bitRateStrategy = AVAudioBitRateStrategy_Constant
        let allowed = encoder.applicableEncodeBitRates?.map(\.intValue) ?? []
        encoder.bitRate = allowed.filter { $0 <= bitRate }.max() ?? allowed.min() ?? bitRate
        self.channels = channels
        self.decoder = decoder
        self.encoder = encoder
        pcm = AVAudioPCMBuffer(pcmFormat: plain, frameCapacity: 4096)
        output = AVAudioCompressedBuffer(format: aac, packetCapacity: 16,
                                         maximumPacketSize: encoder.maximumOutputPacketSize)
        dropped = 0
        wanted = []
        piece = Data()
        pieceFrames = 0
        try encode(try buffer(Self.padding))
    }

    private func buffer(_ frames: AVAudioFrameCount) throws -> AVAudioPCMBuffer {
        guard let encoder, let buffer = AVAudioPCMBuffer(pcmFormat: encoder.inputFormat, frameCapacity: frames),
              let channelData = buffer.floatChannelData else { throw CocoaError(.featureUnsupported) }
        buffer.frameLength = frames
        for c in 0..<channels { channelData[c].update(repeating: 0, count: Int(frames)) }
        return buffer
    }

    private func decode(_ frame: UnsafeRawBufferPointer) throws {
        guard let decoder, let pcm, let base = frame.baseAddress else { throw Failure.damaged }
        let input = AVAudioCompressedBuffer(format: decoder.inputFormat, packetCapacity: 1,
                                            maximumPacketSize: frame.count)
        input.data.copyMemory(from: base, byteCount: frame.count)
        input.byteLength = UInt32(frame.count)
        input.packetCount = 1
        input.packetDescriptions?.pointee = AudioStreamPacketDescription(
            mStartOffset: 0, mVariableFramesInPacket: 0, mDataByteSize: UInt32(frame.count))
        var pending: AVAudioCompressedBuffer? = input
        while true {
            var error: NSError?
            let status = decoder.convert(to: pcm, error: &error) { _, outStatus in
                guard let next = pending else { outStatus.pointee = .noDataNow; return nil }
                pending = nil
                outStatus.pointee = .haveData
                return next
            }
            if status == .error { throw error ?? Failure.damaged }
            if pcm.frameLength > 0 { try encode(pcm) }
            if status != .haveData { return }
        }
    }

    private func encode(_ buffer: AVAudioPCMBuffer?) throws {
        guard let encoder, let output else { throw Failure.incomplete }
        var pending = buffer
        while true {
            output.byteLength = 0
            output.packetCount = 0
            var error: NSError?
            let status = encoder.convert(to: output, error: &error) { _, outStatus in
                if let next = pending {
                    pending = nil
                    outStatus.pointee = .haveData
                    return next
                }
                outStatus.pointee = buffer == nil ? .endOfStream : .noDataNow
                return nil
            }
            if status == .error { throw error ?? Failure.incomplete }
            if output.packetCount > 0 { try collect(output) }
            if status != .haveData { return }
        }
    }

    private func collect(_ output: AVAudioCompressedBuffer) throws {
        guard let descriptions = output.packetDescriptions else { throw Failure.incomplete }
        for i in 0..<Int(output.packetCount) {
            if dropped < Self.latePackets { dropped += 1; continue }
            // Past the end of the run: the silence that pushed the rest out.
            guard let count = wanted.first else { return }
            let size = Int(descriptions[i].mDataByteSize)
            piece.append(AACSegment.header(size, channels: channels))
            piece.append(output.data.advanced(by: Int(descriptions[i].mStartOffset))
                .assumingMemoryBound(to: UInt8.self), count: size)
            pieceFrames += 1
            guard pieceFrames == count else { continue }
            let url = folder.appendingPathComponent(String(format: "%06d.aac", written.count))
            try piece.write(to: url)
            written.append(url)
            wanted.removeFirst()
            piece = Data()
            pieceFrames = 0
        }
    }
}
