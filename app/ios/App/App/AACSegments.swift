import AVFoundation
import Foundation

// Stereo AAC written as ADTS: frames that each carry their own header, so any
// run of whole frames is a playable file. A recording can then be stored in
// one-minute pieces cut from ONE continuous encoder, with no gap between them,
// and a piece the app died in the middle of is good up to its last whole frame.
//
// The file name is the only metadata, so nothing can disagree with the audio:
//   t<track>-<first packet>-<track start, ms>.aac      closed
//   ….aac.part                                         being written
struct AACSegment {
    static let framesPerPacket = 1024
    static let sampleRate = 48000

    let url: URL
    let track: Int
    let firstPacket: Int
    let trackStartSeconds: Double
    let packets: Int
    let bytes: Int
    let channels: Int

    static func seconds(_ packets: Int) -> Double {
        Double(packets * framesPerPacket) / Double(sampleRate)
    }

    var startSeconds: Double { trackStartSeconds + Self.seconds(firstPacket) }
    var durationSeconds: Double { Self.seconds(packets) }
    var endSeconds: Double { startSeconds + durationSeconds }

    static func name(track: Int, firstPacket: Int, trackStartSeconds: Double) -> String {
        String(format: "t%04d-%08d-%010d.aac", track, firstPacket, Int((trackStartSeconds * 1000).rounded()))
    }

    init?(url: URL) {
        let name = url.lastPathComponent.replacingOccurrences(of: ".part", with: "")
            .replacingOccurrences(of: ".aac", with: "")
        let fields = name.dropFirst().split(separator: "-").compactMap { Int($0) }
        guard name.hasPrefix("t"), fields.count == 3, let data = try? Data(contentsOf: url) else { return nil }
        let frames = Self.wholeFrames(data)
        self.url = url
        track = fields[0]
        firstPacket = fields[1]
        trackStartSeconds = Double(fields[2]) / 1000
        packets = frames.count
        bytes = frames.bytes
        channels = frames.channels
    }

    // What goes in front of an encoded frame of `size` bytes.
    static func header(_ size: Int, channels: Int) -> Data {
        let length = size + 7
        // MPEG-4, no CRC; AAC-LC; 48 kHz is index 3.
        return Data([
            0xFF, 0xF1,
            UInt8(1 << 6 | 3 << 2 | channels >> 2),
            UInt8((channels & 3) << 6 | length >> 11),
            UInt8(length >> 3 & 0xFF),
            UInt8((length & 7) << 5 | 0x1F),
            0xFC
        ])
    }

    // How much of `data` is whole ADTS frames.
    static func wholeFrames(_ data: Data) -> (count: Int, bytes: Int, channels: Int) {
        data.withUnsafeBytes { raw in
            let b = raw.bindMemory(to: UInt8.self)
            var at = 0, count = 0, channels = 0
            while at + 7 <= b.count, b[at] == 0xFF, b[at + 1] & 0xF6 == 0xF0 {
                let length = Int(b[at + 3] & 3) << 11 | Int(b[at + 4]) << 3 | Int(b[at + 5]) >> 5
                guard length > 7, at + length <= b.count else { break }
                if count == 0 { channels = Int(b[at + 2] & 1) << 2 | Int(b[at + 3]) >> 6 }
                at += length
                count += 1
            }
            return (count, at, channels)
        }
    }

    // Closed segments never change, and reading one means reading all of it.
    // After hours with the phone locked there are hundreds waiting, and the
    // page asks again and again while it stores them.
    private final class Known { let segment: AACSegment; init(_ segment: AACSegment) { self.segment = segment } }
    private static let known = NSCache<NSString, Known>()

    private static func closed(_ url: URL) -> AACSegment? {
        let key = url.path as NSString
        if let known = known.object(forKey: key) { return known.segment }
        guard let segment = AACSegment(url: url) else { return nil }
        known.setObject(Known(segment), forKey: key)
        return segment
    }

    // The closed segments in `folder`, oldest first. A `.part` that nothing is
    // writing was left by an app that died: cut it at its last whole frame and
    // keep it.
    static func list(in folder: URL, writing: URL?) -> [AACSegment] {
        let files = (try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)) ?? []
        return files.compactMap { file -> AACSegment? in
            if file.lastPathComponent == writing?.lastPathComponent { return nil }
            if file.pathExtension == "aac" { return closed(file) }
            guard file.pathExtension == "part", let found = AACSegment(url: file) else { return nil }
            guard found.packets > 0 else {
                try? FileManager.default.removeItem(at: file)
                return nil
            }
            let closed = file.deletingPathExtension()
            do {
                let handle = try FileHandle(forWritingTo: file)
                try handle.truncate(atOffset: UInt64(found.bytes))
                try handle.close()
                try FileManager.default.moveItem(at: file, to: closed)
            } catch { return nil }
            return Self.closed(closed)
        }.sorted { ($0.track, $0.firstPacket) < ($1.track, $1.firstPacket) }
    }
}

// One continuous track. Not thread-safe: one owner queue.
final class AACTrackWriter {
    let track: Int
    let startSeconds: Double
    let channels: Int
    private(set) var framesIn = 0
    private(set) var current: URL?

    private let folder: URL
    private let converter: AVAudioConverter
    private let output: AVAudioCompressedBuffer
    private let packetsPerSegment: Int
    private var handle: FileHandle?
    private var packets = 0
    private var segmentStart = 0

    init(folder: URL, format: AVAudioFormat, track: Int, startSeconds: Double, bitRate: Int,
         segmentSeconds: Double = 60) throws {
        var description = AudioStreamBasicDescription(
            mSampleRate: Double(AACSegment.sampleRate), mFormatID: kAudioFormatMPEG4AAC, mFormatFlags: 0,
            mBytesPerPacket: 0, mFramesPerPacket: UInt32(AACSegment.framesPerPacket), mBytesPerFrame: 0,
            mChannelsPerFrame: format.channelCount, mBitsPerChannel: 0, mReserved: 0)
        guard format.sampleRate == Double(AACSegment.sampleRate),
              let aac = AVAudioFormat(streamDescription: &description),
              let converter = AVAudioConverter(from: format, to: aac) else { throw CocoaError(.featureUnsupported) }
        // A raw AAC file carries no length, so WebKit works it out, and where to
        // seek to, from the byte rate. A varying one put both seconds off.
        converter.bitRateStrategy = AVAudioBitRateStrategy_Constant
        let wanted = bitRate
        let allowed = converter.applicableEncodeBitRates?.map(\.intValue) ?? []
        converter.bitRate = allowed.filter { $0 <= wanted }.max() ?? allowed.min() ?? wanted
        self.converter = converter
        self.folder = folder
        self.track = track
        self.startSeconds = startSeconds
        channels = Int(format.channelCount)
        output = AVAudioCompressedBuffer(format: aac, packetCapacity: 16,
                                         maximumPacketSize: converter.maximumOutputPacketSize)
        packetsPerSegment = Int((segmentSeconds / AACSegment.seconds(1)).rounded())
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    var bitRate: Int { converter.bitRate }

    // The recording's clock: how much audio has gone in.
    var seconds: Double { startSeconds + Double(framesIn) / Double(AACSegment.sampleRate) }

    // Returns true when a segment was closed.
    @discardableResult
    func append(_ buffer: AVAudioPCMBuffer) throws -> Bool {
        framesIn += Int(buffer.frameLength)
        return try encode(buffer)
    }

    // Flushes the encoder and closes the last segment.
    func finish() throws {
        try encode(nil)
        try close()
    }

    @discardableResult
    private func encode(_ buffer: AVAudioPCMBuffer?) throws -> Bool {
        var pending = buffer
        var closed = false
        while true {
            output.byteLength = 0
            output.packetCount = 0
            var error: NSError?
            let status = converter.convert(to: output, error: &error) { _, outStatus in
                if let next = pending {
                    pending = nil
                    outStatus.pointee = .haveData
                    return next
                }
                outStatus.pointee = buffer == nil ? .endOfStream : .noDataNow
                return nil
            }
            if status == .error { throw error ?? CocoaError(.fileWriteUnknown) }
            if output.packetCount > 0 { closed = try write() || closed }
            if status != .haveData { return closed }
        }
    }

    private func write() throws -> Bool {
        guard let descriptions = output.packetDescriptions else { throw CocoaError(.fileWriteUnknown) }
        var closed = false
        for i in 0..<Int(output.packetCount) {
            let size = Int(descriptions[i].mDataByteSize)
            var frame = AACSegment.header(size, channels: channels)
            frame.append(output.data.advanced(by: Int(descriptions[i].mStartOffset))
                .assumingMemoryBound(to: UInt8.self), count: size)
            if handle == nil { try open() }
            try handle?.write(contentsOf: frame)
            packets += 1
            if packets - segmentStart >= packetsPerSegment {
                try close()
                closed = true
            }
        }
        return closed
    }

    private func open() throws {
        segmentStart = packets
        let url = folder.appendingPathComponent(
            AACSegment.name(track: track, firstPacket: packets, trackStartSeconds: startSeconds) + ".part")
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else {
            throw CocoaError(.fileWriteUnknown)
        }
        handle = try FileHandle(forWritingTo: url)
        current = url
    }

    private func close() throws {
        guard let url = current else { return }
        try handle?.close()
        handle = nil
        current = nil
        try FileManager.default.moveItem(at: url, to: url.deletingPathExtension())
    }
}
