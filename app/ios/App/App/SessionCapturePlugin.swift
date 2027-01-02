import AVFoundation
import Capacitor
import UIKit

final class FolkFriendBridge: CAPBridgeViewController {
    #if DEBUG
    // `--page-test <script>` runs a script in the page and writes what it
    // returns to Documents/page-test.json. See ios/test/page-test.js.
    private func runPageTest() {
        let arguments = ProcessInfo.processInfo.arguments
        guard let at = arguments.firstIndex(of: "--page-test"), at + 1 < arguments.count else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            guard let self, let page = self.webView else { return }
            if page.isLoading { return self.runPageTest() }
            let script = (try? String(contentsOfFile: arguments[at + 1], encoding: .utf8)) ?? "throw new Error('no script')"
            page.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                let text: String
                switch result {
                case .success(let value): text = value as? String ?? "null"
                case .failure(let error): text = "{\"fatal\":\"\(type(of: error))\"}"; print("page test: \(error)")
                }
                let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
                try? text.write(to: folder.appendingPathComponent("page-test.json"), atomically: true, encoding: .utf8)
            }
        }
    }
    #endif

    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(SessionCapturePlugin())
        bridge?.registerPluginInstance(WebLoginPlugin())
        bridge?.registerPluginInstance(AudioShrinkPlugin())
        #if DEBUG
        bridge?.registerPluginInstance(NativeRecordingPlugin())
        runPageTest()
        #endif
    }
}

// The page's side of SessionCapture. See src/services/nativeCapture.js.
@objc(SessionCapturePlugin)
final class SessionCapturePlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "SessionCapturePlugin"
    let jsName = "SessionCapture"
    let pluginMethods: [CAPPluginMethod] = [
        "status", "start", "stop", "retry", "beginSession", "endSession", "startRecording", "stopRecording",
        "setMuted", "windows", "journal", "segments", "releaseSegment", "storedSessions", "forget",
        "beginIndex", "appendIndex", "commitIndex", "preferTunes", "rejectTune", "recentAudio", "stream"
    ].map { CAPPluginMethod(name: $0, returnType: CAPPluginReturnPromise) }

    private let capture = SessionCapture.shared

    // A tap on the Lock Screen. It can come before the page, or this, exists.
    @MainActor private static weak var loaded: SessionCapturePlugin?
    @MainActor private static var liveViewWanted = false

    @MainActor static func openLiveView() {
        guard let loaded else { liveViewWanted = true; return }
        liveViewWanted = false
        loaded.notifyListeners("openLiveView", data: [:], retainUntilConsumed: true)
    }

    override func load() {
        let capture = self.capture
        DispatchQueue.main.async {
            Self.loaded = self
            if Self.liveViewWanted { Self.openLiveView() }
        }
        capture.queue.async { [weak self] in
            capture.onEvent = { name, data in
                DispatchQueue.main.async { self?.notifyListeners(name, data: data) }
            }
        }
        if #available(iOS 16.2, *) {
            // Left on the Lock Screen by an app that was killed.
            capture.queue.async {
                if self.capture.status()["running"] as? Bool != true { RecordingActivity.endAll() }
            }
        }
    }

    private func run(_ call: CAPPluginCall, _ body: @escaping (SessionCapture) throws -> [String: Any]?) {
        capture.queue.async {
            do {
                if let result = try body(self.capture) { call.resolve(result) } else { call.resolve() }
            } catch {
                call.reject(error.localizedDescription, (error as? SessionCapture.Failure).map { "\($0)" })
            }
        }
    }

    private func json<T: Encodable>(_ value: T) throws -> Any {
        try JSONSerialization.jsonObject(with: JSONEncoder().encode(value))
    }

    @objc func status(_ call: CAPPluginCall) { run(call) { $0.status() } }

    @objc func start(_ call: CAPPluginCall) {
        let window = call.getDouble("windowSeconds") ?? 10, step = call.getDouble("stepSeconds") ?? 5
        let keep = call.getBool("keep") ?? false
        let open: (Bool) -> Void = { granted in
            DispatchQueue.main.async {
                let orientation: AVAudioSession.StereoOrientation
                switch self.bridge?.viewController?.view.window?.windowScene?.interfaceOrientation {
                case .landscapeLeft: orientation = .landscapeLeft
                case .landscapeRight: orientation = .landscapeRight
                case .portraitUpsideDown: orientation = .portraitUpsideDown
                default: orientation = .portrait
                }
                self.run(call) {
                    guard granted else { throw SessionCapture.Failure.denied }
                    try $0.start(windowSeconds: window, stepSeconds: step, orientation: orientation, keep: keep)
                    return $0.status()
                }
            }
        }
        #if DEBUG
        if SessionCapture.testFile != nil { return open(true) }
        #endif
        AVAudioSession.sharedInstance().requestRecordPermission(open)
    }

    @objc func stop(_ call: CAPPluginCall) { run(call) { $0.stop(); return nil } }

    @objc func retry(_ call: CAPPluginCall) { run(call) { $0.retry(); return $0.status() } }

    @objc func beginSession(_ call: CAPPluginCall) {
        let id = call.getString("sessionId") ?? "", at = call.getDouble("seconds") ?? 0
        run(call) { try $0.beginSession(id, at: at); return $0.status() }
    }

    @objc func endSession(_ call: CAPPluginCall) { run(call) { $0.endSession(); return $0.status() } }

    @objc func startRecording(_ call: CAPPluginCall) {
        let track = call.getInt("trackIndex") ?? 0, at = call.getDouble("startSeconds") ?? 0
        let bitRate = call.getInt("bitsPerSecond") ?? 128_000, limit = call.getDouble("limitSeconds")
        let muted = call.getBool("muted") ?? false
        run(call) {
            try $0.startRecording(track: track, at: at, bitRate: bitRate, muted: muted, limit: limit)
            return $0.status()
        }
    }

    @objc func stopRecording(_ call: CAPPluginCall) {
        run(call) { $0.stopRecording().map { ["endSeconds": $0] } ?? [:] }
    }

    @objc func setMuted(_ call: CAPPluginCall) {
        let muted = call.getBool("muted") ?? false
        run(call) { $0.setMuted(muted); return $0.status() }
    }

    @objc func windows(_ call: CAPPluginCall) {
        let after = call.getInt("after") ?? 0
        run(call) { ["windows": try self.json($0.windows(after: after)), "status": $0.status()] }
    }

    @objc func journal(_ call: CAPPluginCall) {
        let id = call.getString("sessionId") ?? "", after = call.getInt("after") ?? 0
        run(call) { ["windows": try self.json($0.journal(id, after: after)), "status": $0.status()] }
    }

    @objc func segments(_ call: CAPPluginCall) {
        let id = call.getString("sessionId") ?? ""
        run(call) { capture in
            ["segments": try capture.segments(id).map { segment -> [String: Any] in
                ["name": segment.url.lastPathComponent, "path": segment.url.path, "bytes": segment.bytes,
                 "trackIndex": segment.track, "trackStartSeconds": segment.trackStartSeconds,
                 "startSeconds": segment.startSeconds, "durationSeconds": segment.durationSeconds,
                 "channels": segment.channels]
            }]
        }
    }

    @objc func releaseSegment(_ call: CAPPluginCall) {
        let id = call.getString("sessionId") ?? "", name = call.getString("name") ?? ""
        run(call) { try $0.releaseSegment(id, name: name); return nil }
    }

    @objc func storedSessions(_ call: CAPPluginCall) { run(call) { ["ids": try $0.storedSessions()] } }

    @objc func forget(_ call: CAPPluginCall) {
        let id = call.getString("sessionId") ?? "", audio = call.getBool("audio") ?? false
        run(call) { try $0.forget(id, audio: audio); return nil }
    }

    @objc func beginIndex(_ call: CAPPluginCall) { run(call) { try $0.beginIndex(); return nil } }

    @objc func appendIndex(_ call: CAPPluginCall) {
        let text = call.getString("text") ?? ""
        run(call) { try $0.appendIndex(text); return nil }
    }

    @objc func commitIndex(_ call: CAPPluginCall) {
        let signature = call.getString("signature") ?? ""
        capture.queue.async {
            self.capture.commitIndex(signature) { error in
                if let error { call.reject(error.localizedDescription) } else { call.resolve() }
            }
        }
    }

    @objc func preferTunes(_ call: CAPPluginCall) {
        let ids = call.getString("ids") ?? ""
        run(call) { $0.prefer(ids.split(separator: ",").map(String.init)); return nil }
    }

    @objc func rejectTune(_ call: CAPPluginCall) {
        let id = call.getString("tuneId") ?? ""
        run(call) { $0.reject(id); return nil }
    }

    // The last of it is sent before this resolves.
    @objc func stream(_ call: CAPPluginCall) {
        let on = call.getBool("on") ?? false
        run(call) { $0.stream(on); return nil }
    }

    @objc func recentAudio(_ call: CAPPluginCall) {
        run(call) { ["pcm": $0.recentAudio().base64EncodedString(), "sampleRate": AACSegment.sampleRate] }
    }
}
