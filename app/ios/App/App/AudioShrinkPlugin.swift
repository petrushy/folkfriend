import Capacitor
import UIKit

// The page's side of AACResampler. See src/services/shrinkRecording.js.
@objc(AudioShrinkPlugin)
final class AudioShrinkPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "AudioShrinkPlugin"
    let jsName = "AudioShrink"
    let pluginMethods: [CAPPluginMethod] = ["begin", "append", "end"]
        .map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    // Below the capture's own work.
    private let queue = DispatchQueue(label: "folkfriend.shrink", qos: .utility)
    private var resampler: AACResampler?

    private static var folder: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("Shrink", isDirectory: true)
    }

    private func run(_ call: CAPPluginCall, _ body: @escaping () throws -> [String: Any]) {
        queue.async {
            do { call.resolve(try body()) } catch { call.reject(error.localizedDescription) }
        }
    }

    // With the screen off the page stops, and this with it.
    private func keepAwake(_ on: Bool) {
        DispatchQueue.main.async { UIApplication.shared.isIdleTimerDisabled = on }
    }

    @objc func begin(_ call: CAPPluginCall) {
        let rate = call.getInt("bitsPerSecond") ?? 128_000
        keepAwake(true)
        run(call) {
            self.resampler = try AACResampler(folder: Self.folder, bitRate: rate)
            return [:]
        }
    }

    // One piece, base64; `endRun` when the next does not follow on from it.
    // Resolves to the finished files so far.
    @objc func append(_ call: CAPPluginCall) {
        let data = call.getString("data").flatMap { Data(base64Encoded: $0) }, endRun = call.getBool("endRun") ?? false
        run(call) {
            guard let resampler = self.resampler, let data else { throw AACResampler.Failure.damaged }
            try resampler.append(data)
            if endRun { try resampler.endRun() }
            return ["paths": resampler.written.map(\.path)]
        }
    }

    // Done with, or given up: the files go.
    @objc func end(_ call: CAPPluginCall) {
        keepAwake(false)
        run(call) {
            self.resampler = nil
            try? FileManager.default.removeItem(at: Self.folder)
            return [:]
        }
    }
}
