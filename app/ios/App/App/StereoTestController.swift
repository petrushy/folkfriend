#if DEBUG
import AVFoundation
import UIKit

// Standalone device check. Never opens a second microphone alongside the web app.
final class StereoTestController: UIViewController, AVAudioRecorderDelegate {
    private let session = AVAudioSession.sharedInstance()
    private var live: LiveCapture?
    private var activity: RecordingActivityUpdates?
    private var detector: NativeDetector?
    private var recorder: AVAudioRecorder?
    private var recording: URL?
    private let status = UILabel()
    private let record = UIButton(type: .system)
    private let share = UIButton(type: .system)

    private let liveTest: Bool

    init(liveTest: Bool) {
        self.liveTest = liveTest
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { nil }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        status.numberOfLines = 0
        status.textAlignment = .center
        status.text = "Built-in stereo microphone\n24-bit PCM · 48 kHz\nKeep the device in the same orientation."
        record.setTitle("Record", for: .normal)
        record.addTarget(self, action: #selector(toggle), for: .touchUpInside)
        share.setTitle("Share recording", for: .normal)
        share.isEnabled = false
        share.addTarget(self, action: #selector(exportFile), for: .touchUpInside)
        let stack = UIStackView(arrangedSubviews: [status, record, share])
        stack.axis = .vertical
        stack.spacing = 24
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
            stack.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor, constant: -24)
        ])
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("--activity-test") {
            record.isEnabled = false
            status.text = "Lock Screen preview"
            return
        }
        #endif
        if liveTest {
            NotificationCenter.default.addObserver(self, selector: #selector(interrupted(_:)),
                name: AVAudioSession.interruptionNotification, object: session)
            loadIndex()
        }
    }

    #if targetEnvironment(simulator)
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard ProcessInfo.processInfo.arguments.contains("--activity-test"), activity == nil,
              #available(iOS 16.2, *), let preview = RecordingActivity() else { return }
        activity = preview
        preview.update(title: "The Golden Keyboard")
        status.text = "The Golden Keyboard"
        record.setTitle("End preview", for: .normal)
        record.isEnabled = true
    }
    #endif

    private func loadIndex() {
        record.isEnabled = false
        status.text = "Loading The Session tune index…"
        let url = URL(string: "https://folkfriend-data.web.app/thesession.json")!
        URLSession.shared.dataTask(with: url) { [weak self] data, response, _ in
            let index = (response as? HTTPURLResponse)?.statusCode == 200 ? data : nil
            let detector = index.flatMap { NativeDetector(index: $0) }
            DispatchQueue.main.async {
                guard let self else { return }
                self.detector = detector
                self.record.isEnabled = detector != nil
                self.status.text = detector == nil
                    ? "Could not load The Session. Check the connection and restart the test."
                    : "Stereo recording and live recognition ready. Lock the screen during a tune."
            }
        }.resume()
    }

    @objc private func toggle() {
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.arguments.contains("--activity-test") {
            activity?.end()
            status.text = "Preview ended"
            record.isEnabled = false
            return
        }
        #endif
        if live != nil {
            stopLive()
            return
        }
        if let recorder {
            record.isEnabled = false
            recorder.stop()
            return
        }
        record.isEnabled = false
        session.requestRecordPermission { [weak self] granted in
            DispatchQueue.main.async {
                guard let self else { return }
                self.record.isEnabled = true
                guard granted else {
                    self.status.text = "Allow microphone access in Settings."
                    return
                }
                do {
                    try self.start()
                } catch {
                    try? self.session.setActive(false)
                    self.status.text = error.localizedDescription
                }
            }
        }
    }

    private func start() throws {
        try session.setCategory(.record, mode: .default)
        try session.setPreferredSampleRate(48000)
        try session.setActive(true)
        guard let mic = session.availableInputs?.first(where: { $0.portType == .builtInMic }),
              let source = mic.dataSources?.first(where: {
                  $0.orientation == .front && $0.supportedPolarPatterns?.contains(.stereo) == true
              }) ?? mic.dataSources?.first(where: { $0.supportedPolarPatterns?.contains(.stereo) == true })
        else { throw CaptureError.stereoUnavailable }
        try source.setPreferredPolarPattern(.stereo)
        try mic.setPreferredDataSource(source)
        try session.setPreferredInput(mic)
        switch view.window?.windowScene?.interfaceOrientation {
        case .landscapeLeft: try session.setPreferredInputOrientation(.landscapeLeft)
        case .landscapeRight: try session.setPreferredInputOrientation(.landscapeRight)
        case .portraitUpsideDown: try session.setPreferredInputOrientation(.portraitUpsideDown)
        default: try session.setPreferredInputOrientation(.portrait)
        }
        guard session.maximumInputNumberOfChannels >= 2 else { throw CaptureError.stereoUnavailable }
        try session.setPreferredInputNumberOfChannels(2)
        guard session.inputNumberOfChannels == 2,
              session.currentRoute.inputs.first?.selectedDataSource?.selectedPolarPattern == .stereo
        else { throw CaptureError.stereoUnavailable }

        if let detector {
            let capture = LiveCapture(detector: detector, onResult: { [weak self] seconds, title in
                guard let self, self.live != nil else { return }
                self.status.text = "\(seconds) s · \(title ?? "Listening")"
                self.activity?.update(title: title)
            }, onFailure: { [weak self] _ in self?.stopLive() })
            try capture.start()
            live = capture
            if #available(iOS 16.2, *) {
                activity = RecordingActivity()
            }
            share.isEnabled = false
            record.setTitle("Stop", for: .normal)
            status.text = "Recording stereo · Listening…"
            return
        }
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".caf")
        let audio = try AVAudioRecorder(url: url, settings: [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: session.sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 24,
            AVLinearPCMIsFloatKey: false
        ])
        audio.delegate = self
        guard audio.record() else { throw CaptureError.startFailed }
        recorder = audio
        share.isEnabled = false
        record.setTitle("Stop", for: .normal)
        status.text = "Recording · \(source.dataSourceName)\nStereo · \(Int(session.sampleRate)) Hz · 24-bit PCM\nLock the screen to test background capture."
    }

    @objc private func interrupted(_ notification: Notification) {
        guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              AVAudioSession.InterruptionType(rawValue: raw) == .began else { return }
        DispatchQueue.main.async { [weak self] in
            self?.stopLive(reason: "Recording interrupted. Share the partial recording.")
        }
    }

    private func stopLive(reason: String? = nil) {
        guard let capture = live else { return }
        live = nil
        activity?.end()
        activity = nil
        record.isEnabled = false
        capture.stop { [weak self] error in
            guard let self else { return }
            try? self.session.setActive(false)
            self.record.isEnabled = true
            self.record.setTitle("Record", for: .normal)
            self.recording = capture.url
            self.share.isEnabled = true
            self.status.text = error ?? reason ?? "Recording saved in temporary storage."
        }
    }

    func audioRecorderDidFinishRecording(_ recorder: AVAudioRecorder, successfully flag: Bool) {
        self.recorder = nil
        try? session.setActive(false)
        record.isEnabled = true
        record.setTitle("Record", for: .normal)
        recording = flag ? recorder.url : nil
        share.isEnabled = flag
        status.text = flag ? "Recording saved in temporary storage." : "Recording interrupted."
    }

    @objc private func exportFile() {
        guard let recording else { return }
        let controller = UIActivityViewController(activityItems: [recording], applicationActivities: nil)
        controller.popoverPresentationController?.sourceView = share
        present(controller, animated: true)
    }

    private enum CaptureError: LocalizedError {
        case stereoUnavailable, startFailed
        var errorDescription: String? {
            switch self {
            case .stereoUnavailable: return "The current microphone route does not support stereo."
            case .startFailed: return "Could not start recording."
            }
        }
    }
}
#endif
