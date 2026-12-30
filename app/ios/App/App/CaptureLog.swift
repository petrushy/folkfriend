import Foundation
import UIKit

// What happened to the microphone, on the phone, in plain text: the only way to
// tell afterwards whether an evening with the phone locked had holes in it.
// No tune names and nothing that was heard. Never leaves the device by itself.
//
// Captures/capture-log.txt, and the one before it as capture-log-old.txt.
final class CaptureLog {
    private static let limit = 300_000
    private let queue = DispatchQueue(label: "folkfriend.capture-log", qos: .utility)
    private var handle: FileHandle?
    private let time: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH:mm:ss"
        return format
    }()

    func write(_ text: String, battery: Bool = false) {
        let at = Date()
        guard battery else { return add(text, at) }
        DispatchQueue.main.async {
            let device = UIDevice.current
            device.isBatteryMonitoringEnabled = true
            let level = device.batteryLevel < 0 ? "?" : "\(Int((device.batteryLevel * 100).rounded()))%"
            let power = device.batteryState == .unplugged ? "" : " charging"
            let heat = ["normal", "fair", "serious", "critical"][min(3, ProcessInfo.processInfo.thermalState.rawValue)]
            self.add("\(text), battery \(level)\(power), heat \(heat)", at)
        }
    }

    private func add(_ text: String, _ at: Date) {
        queue.async {
            do {
                if try (self.handle?.offset() ?? .max) > Self.limit { try self.open() }
                try self.handle?.write(contentsOf: Data("\(self.time.string(from: at)) \(text)\n".utf8))
            } catch {
                // Diagnostics only: never worth disturbing a capture for.
                self.handle = nil
            }
        }
    }

    private func open() throws {
        try? handle?.close()
        handle = nil
        let files = FileManager.default
        let folder = try SessionCapture.root()
        let url = folder.appendingPathComponent("capture-log.txt")
        let size = (try? files.attributesOfItem(atPath: url.path)[.size] as? Int) ?? 0
        if size > Self.limit {
            let old = folder.appendingPathComponent("capture-log-old.txt")
            try? files.removeItem(at: old)
            try files.moveItem(at: url, to: old)
        }
        if !files.fileExists(atPath: url.path) { files.createFile(atPath: url.path, contents: nil) }
        let opened = try FileHandle(forWritingTo: url)
        try opened.seekToEnd()
        handle = opened
    }
}
