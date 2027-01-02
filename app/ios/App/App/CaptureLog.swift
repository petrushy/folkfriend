import Foundation
import MetricKit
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

    // For a line that must be on disk before the app goes.
    func flush() { queue.sync {} }

    // What iOS counts against the app's memory limit. The page's own process
    // is not part of it.
    static func memory() -> String {
        var info = task_vm_info_data_t()
        var count = mach_msg_type_number_t(MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
        let result = withUnsafeMutablePointer(to: &info) {
            $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
                task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
            }
        }
        return result == KERN_SUCCESS ? "\(info.phys_footprint / 1_048_576) MB" : "? MB"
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

// Why the app ended, as iOS saw it. An app that is killed cannot say so itself.
// iOS hands these over at some later launch, usually once a day, so a line here
// is about the period it names and not about the time it was written.
final class SystemReports: NSObject, MXMetricManagerSubscriber {
    private let log: CaptureLog
    private let time: DateFormatter = {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.dateFormat = "yyyy-MM-dd HH:mm"
        return format
    }()

    init(_ log: CaptureLog) {
        self.log = log
        super.init()
        MXMetricManager.shared.add(self)
    }

    private func period(_ begin: Date, _ end: Date) -> String {
        "iOS reports for \(time.string(from: begin)) to \(time.string(from: end))"
    }

    func didReceive(_ payloads: [MXMetricPayload]) {
        for payload in payloads {
            var facts: [String] = []
            if let exits = payload.applicationExitMetrics {
                let back = exits.backgroundExitData, front = exits.foregroundExitData
                let counts: [(String, Int)] = [
                    ("normal", back.cumulativeNormalAppExitCount),
                    ("over the memory limit", back.cumulativeMemoryResourceLimitExitCount),
                    ("memory needed by others", back.cumulativeMemoryPressureExitCount),
                    ("over the processor limit", back.cumulativeCPUResourceLimitExitCount),
                    ("watchdog", back.cumulativeAppWatchdogExitCount),
                    ("background task too long", back.cumulativeBackgroundTaskAssertionTimeoutExitCount),
                    ("file locked while suspended", back.cumulativeSuspendedWithLockedFileExitCount),
                    ("bad access", back.cumulativeBadAccessExitCount),
                    ("illegal instruction", back.cumulativeIllegalInstructionExitCount),
                    ("abnormal", back.cumulativeAbnormalExitCount),
                    ("on screen: normal", front.cumulativeNormalAppExitCount),
                    ("on screen: over the memory limit", front.cumulativeMemoryResourceLimitExitCount),
                    ("on screen: watchdog", front.cumulativeAppWatchdogExitCount),
                    ("on screen: bad access", front.cumulativeBadAccessExitCount),
                    ("on screen: illegal instruction", front.cumulativeIllegalInstructionExitCount),
                    ("on screen: abnormal", front.cumulativeAbnormalExitCount)
                ]
                let some = counts.filter { $0.1 > 0 }.map { "\($0.0) \($0.1)" }
                facts.append("app ended: " + (some.isEmpty ? "never" : some.joined(separator: ", ")))
            }
            if let memory = payload.memoryMetrics {
                facts.append(String(format: "peak memory %.0f MB", memory.peakMemoryUsage.converted(to: .megabytes).value))
            }
            if let disk = payload.diskIOMetrics {
                facts.append(String(format: "%.0f MB written", disk.cumulativeLogicalWrites.converted(to: .megabytes).value))
            }
            if let cpu = payload.cpuMetrics {
                facts.append(String(format: "%.0f s of processor time", cpu.cumulativeCPUTime.converted(to: .seconds).value))
            }
            if !facts.isEmpty {
                log.write("\(period(payload.timeStampBegin, payload.timeStampEnd)): \(facts.joined(separator: "; "))")
            }
        }
    }

    func didReceive(_ payloads: [MXDiagnosticPayload]) {
        for payload in payloads {
            let when = period(payload.timeStampBegin, payload.timeStampEnd)
            for crash in payload.crashDiagnostics ?? [] {
                log.write("\(when): crash in version \(crash.applicationVersion), signal \(crash.signal?.stringValue ?? "?"), "
                    + "exception \(crash.exceptionType?.stringValue ?? "?"), \(crash.terminationReason ?? "no reason given")")
            }
            for hang in payload.hangDiagnostics ?? [] {
                log.write(String(format: "%@: did not respond for %.1f s", when, hang.hangDuration.converted(to: .seconds).value))
            }
            for cpu in payload.cpuExceptionDiagnostics ?? [] {
                log.write(String(format: "%@: too much processor time, %.0f s", when, cpu.totalCPUTime.converted(to: .seconds).value))
            }
            for disk in payload.diskWriteExceptionDiagnostics ?? [] {
                log.write(String(format: "%@: too much written, %.0f MB", when, disk.totalWritesCaused.converted(to: .megabytes).value))
            }
        }
    }
}
