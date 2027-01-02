import Accelerate
import AVFoundation
import UIKit

// The app's microphone for as long as anything listens continuously: a Session
// Capture, the live view, or both. It records and identifies on its own, since
// the page is suspended while the phone is locked and may be discarded.
//
// Nothing here decides the tune list. Every analysed window is stamped on the
// sample clock and kept until the page has read it (`windows`, and for a
// session also windows.jsonl on disk), and every closed piece of audio stays on
// disk until the page says it has stored it. So the page can be asleep, killed
// or reloaded at any point and lose nothing.
//
// All state belongs to `queue`. Recognition has a queue of its own, so a slow
// query never holds up the recorder.
final class SessionCapture: @unchecked Sendable {
    static let shared = SessionCapture()

    struct Window: Codable {
        struct Match: Codable {
            let settingID: String
            let tuneID: String
            let title: String
            let score: Double
        }
        // Position among this run's windows, and among the session's.
        var seq: Int
        var n: Int?
        // Where the window ENDS: since listening began, in the session's
        // listening time, and in the session's recording.
        let seconds: Double
        let sessionID: String?
        let sessionSeconds: Double?
        let audioSeconds: Double?
        let atMs: Double
        let windowSeconds: Double
        let stepSeconds: Double
        let contour: String
        let results: [Match]
    }

    enum Failure: LocalizedError {
        case denied, noMicrophone, notCapturing, storage, badSession
        var errorDescription: String? {
            switch self {
            case .denied: return "Allow FolkFriend to use the microphone in the Settings app."
            case .noMicrophone: return "The microphone could not be opened."
            case .notCapturing: return "No session is being captured."
            case .storage: return "Not enough free storage to record audio."
            case .badSession: return "That session cannot be captured."
            }
        }
    }

    // Set once by the plugin. Called on `queue`.
    var onEvent: ((String, [String: Any]) -> Void)?

    private static let rate = Double(AACSegment.sampleRate)
    private static let storageReserve: Int64 = 200 * 1024 * 1024

    let queue = DispatchQueue(label: "folkfriend.capture", qos: .userInitiated)
    // No class of its own: each query says how urgent it is.
    private let analysis = DispatchQueue(label: "folkfriend.recognition")
    private let session = AVAudioSession.sharedInstance()

    // ---- listening
    private var running = false
    // Wanted by the live view or a session: identify tunes, go on in the
    // background and show the tune on the Lock Screen. Without it the
    // microphone is only open for something on screen (a search, practising).
    private var keep = false
    private var kept: Bool { keep || sessionID != nil }
    // A live view left open in a pocket, with no session and no music.
    private var dozing = false
    private var lastTuneAt = Date()
    private static let dozeAfter = 30.0 * 60
    private var engine: AVAudioEngine?
    private var format: AVAudioFormat?
    private var converter: AVAudioConverter?
    // Buffers copied but not yet handled. Bounded, so a stall cannot grow
    // without limit.
    private let backlog = DispatchSemaphore(value: 200)
    private var watchdog: DispatchSourceTimer?
    private var lastBufferAt = Date()
    private var silentFrames = 0
    private var silenceLimit = 10.0
    private var problem: String?
    private var frames = 0
    private var orientation = AVAudioSession.StereoOrientation.portrait
    private var inBackground = false
    private var rmsSum = 0.0
    private var rmsCount = 0
    private var peak: Float = 0
    private var lastLevelFrame = 0
    #if DEBUG
    private var fileSource: DispatchSourceTimer?
    #endif

    // ---- what went wrong, for the log on the phone
    private let log = CaptureLog()
    private lazy var reports = SystemReports(log)
    private var pageLoads = 0
    private var startedAt = Date()
    private var checkedAt = Date()
    private var reportedAt = Date()
    private var lostAt: Date?
    private var lastRefusal: String?
    private var nextSample: AVAudioFramePosition?
    private var gaps = 0
    private var gapSeconds = 0.0
    private var extraTime = UIBackgroundTaskIdentifier.invalid

    // ---- recognition
    private var detector: NativeDetector?
    private var loadedSignature: String?
    private var mono: [Float] = []
    private var windowSeconds = 10.0
    private var stepSeconds = 5.0
    private var nextQuery = 0
    private var analysing = false
    private var latency: Double?
    private var seq = 0
    private var windows: [Window] = []

    // ---- the session being captured
    private var sessionID: String?
    private var sessionStartFrame = 0
    private var sessionStartSeconds = 0.0
    private var journal: FileHandle?
    private var journalCount = 0
    private var confirmer = TuneConfirmer()
    private var activity: AnyObject?
    private var activityStarting = false
    private var listeningSince = Date()
    private var streaming: [Float]?

    // ---- its recording
    private var writer: AACTrackWriter?
    private var recordingLimit: Double?
    private var muted = false
    // Why the last recording ended by itself. Kept, because the page may have
    // been asleep when it did.
    private var lastStop: [String: Any]?

    private init() {
        let center = NotificationCenter.default
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: nil) { [weak self] note in
            let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt
            let began = raw == AVAudioSession.InterruptionType.began.rawValue
            self?.queue.async {
                guard let self else { return }
                if began { return self.lost("Another app is using the microphone.") }
                self.log.write("interruption over")
                // The watchdog may have been first. Opening again would only make a hole.
                if self.problem != nil || self.engine?.isRunning != true { self.reopen() }
            }
        }
        center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification, object: session, queue: nil) { [weak self] _ in
            self?.queue.async {
                self?.log.write("media services were reset")
                self?.reopen()
            }
        }
        center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: nil) { [weak self] note in
            let changed = note.object as AnyObject?
            self?.queue.async {
                guard let self, self.engine === changed, self.engine?.isRunning == false else { return }
                self.log.write("audio route changed")
                self.reopen()
            }
        }
        center.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: nil) { [weak self] _ in
            self?.queue.async { self?.movedToBackground(true) }
        }
        center.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: nil) { [weak self] _ in
            self?.queue.async { self?.movedToBackground(false) }
        }
        center.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: nil) { [weak self] _ in
            self?.log.write("iOS is short of memory, the app has \(CaptureLog.memory())")
        }
        // Not sent when iOS or a fault ends the app. So a start in the log with
        // neither this nor "microphone closed" before it means it was killed.
        center.addObserver(forName: UIApplication.willTerminateNotification, object: nil, queue: nil) { [weak self] _ in
            self?.log.write("the app was closed")
            self?.log.flush()
        }
    }

    // Once, when the app starts.
    @MainActor func launched() {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?", build = info?["CFBundleVersion"] as? String ?? "?"
        log.write("app started, version \(version) (\(build)), iOS \(UIDevice.current.systemVersion)", battery: true)
        _ = reports
    }

    // The page has its own process, which iOS can end without ending the app.
    func pageLoaded() {
        pageLoads += 1
        log.write(pageLoads == 1 ? "page loaded" : "page loaded again (\(pageLoads)), the app went on\(running ? " listening" : "")")
    }

    // MARK: - Files

    static func root() throws -> URL {
        let support = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask,
                                                  appropriateFor: nil, create: true)
        var folder = support.appendingPathComponent("Captures", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
        return folder
    }

    // The id comes from the page and becomes a folder name.
    static func folder(for sessionID: String) throws -> URL {
        guard !sessionID.isEmpty, sessionID.count <= 200,
              sessionID.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { throw Failure.badSession }
        return try root().appendingPathComponent(sessionID, isDirectory: true)
    }

    private static func journalURL(_ folder: URL) -> URL { folder.appendingPathComponent("windows.jsonl") }

    private static func freeBytes() -> Int64? {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        return (try? home.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage
    }

    // MARK: - Listening

    func start(windowSeconds: Double, stepSeconds: Double, orientation: AVAudioSession.StereoOrientation, keep: Bool) throws {
        self.orientation = orientation
        if running { return setKeep(keep, windowSeconds, stepSeconds) }
        frames = 0
        lastLevelFrame = 0
        silentFrames = 0
        mono = []
        seq = 0
        windows = []
        latency = nil
        silenceLimit = 10
        problem = nil
        running = true
        startedAt = Date()
        checkedAt = startedAt
        reportedAt = startedAt
        gaps = 0
        gapSeconds = 0
        do {
            try open()
        } catch {
            running = false
            close()
            throw error
        }
        setKeep(keep, windowSeconds, stepSeconds)
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now() + 2, repeating: 2)
        timer.setEventHandler { [weak self] in self?.check() }
        timer.resume()
        watchdog = timer
    }

    private func setKeep(_ wanted: Bool, _ windowSeconds: Double, _ stepSeconds: Double) {
        guard wanted != keep else { return }
        keep = wanted
        if wanted {
            self.windowSeconds = min(10, max(5, windowSeconds))
            self.stepSeconds = max(2, stepSeconds)
            windows = []
            confirmer = TuneConfirmer()
            listeningSince = Date()
            lastTuneAt = Date()
            nextQuery = frames + max(0, Int(5 * Self.rate) - mono.count)
            loadIndex()
            startActivity()
        } else if sessionID == nil {
            stoppedListening()
        }
    }

    private func stoppedListening() {
        dozing = false
        windows = []
        endActivity()
        // Tens of megabytes that nothing needs until the next time.
        analysis.async { self.detector = nil; self.loadedSignature = nil }
    }

    func stop() {
        guard running else { return }
        endSession()
        report("microphone closed")
        lostAt = nil
        endExtraTime()
        keep = false
        running = false
        streaming = nil
        watchdog?.cancel()
        watchdog = nil
        close()
        try? session.setActive(false, options: .notifyOthersOnDeactivation)
        stoppedListening()
    }

    func retry() { if running { reopen() } }

    // Out of sight, only a session or the live view may use the microphone.
    private var mayListen: Bool { running && !(inBackground && (dozing || !kept)) }

    private func open() throws {
        #if DEBUG
        if let path = Self.testFile {
            try openFile(path)
            return
        }
        #endif
        // Playback has to keep working beside a capture, and must not end it.
        try session.setCategory(.playAndRecord, mode: .default,
                                options: [.mixWithOthers, .defaultToSpeaker, .allowBluetoothA2DP])
        try session.setPreferredSampleRate(Self.rate)
        try session.setActive(true)
        chooseMicrophone()
        let engine = AVAudioEngine()
        self.engine = engine
        var failure: Error?
        let raised = FFCatching {
            do {
                let input = engine.inputNode
                let native = input.outputFormat(forBus: 0)
                guard native.sampleRate > 0, native.channelCount > 0 else { throw Failure.noMicrophone }
                try self.accept(native)
                input.installTap(onBus: 0, bufferSize: 4096, format: native) { [weak self] buffer, time in
                    self?.enqueue(buffer, at: time.isSampleTimeValid ? time.sampleTime : nil)
                }
                engine.prepare()
                try engine.start()
            } catch { failure = error }
        }
        if let failure { throw failure }
        if let raised {
            log.write("the audio engine refused: \(raised)")
            throw Failure.noMicrophone
        }
        opened()
    }

    // A connected USB interface was plugged in on purpose. Otherwise the
    // phone's own microphones, never a headset's: that would put the phone in
    // hands-free mode, which detection does badly on.
    private func chooseMicrophone() {
        let inputs = session.availableInputs ?? []
        if let usb = inputs.first(where: { $0.portType == .usbAudio }) {
            try? session.setPreferredInput(usb)
            try? session.setPreferredInputNumberOfChannels(min(2, session.maximumInputNumberOfChannels))
            return
        }
        guard let mic = inputs.first(where: { $0.portType == .builtInMic }) else { return }
        try? session.setPreferredInput(mic)
        let stereo = mic.dataSources?.filter { $0.supportedPolarPatterns?.contains(.stereo) == true } ?? []
        guard let source = stereo.first(where: { $0.orientation == .front }) ?? stereo.first else { return }
        try? source.setPreferredPolarPattern(.stereo)
        try? mic.setPreferredDataSource(source)
        try? session.setPreferredInputOrientation(orientation)
        try? session.setPreferredInputNumberOfChannels(2)
    }

    // The run keeps one format, whatever the hardware changes to: a track
    // cannot change its channel count half way.
    private func accept(_ native: AVAudioFormat) throws {
        let channels = writer.map { AVAudioChannelCount($0.channels) } ?? min(2, native.channelCount)
        guard let wanted = AVAudioFormat(standardFormatWithSampleRate: Self.rate, channels: channels) else {
            throw Failure.noMicrophone
        }
        format = wanted
        converter = native == wanted ? nil : AVAudioConverter(from: native, to: wanted)
        if native != wanted, converter == nil { throw Failure.noMicrophone }
    }

    private func opened() {
        let away = lostAt.map { String(format: " after %.1f s without audio", Date().timeIntervalSince($0)) } ?? ""
        log.write("microphone open\(away): \(session.currentRoute.inputs.first?.portName ?? "none"), "
            + "\(Int(session.sampleRate)) Hz, \(format?.channelCount ?? 0) ch\(inBackground ? ", in the background" : "")",
                  battery: true)
        lostAt = nil
        lastRefusal = nil
        nextSample = nil
        endExtraTime()
        lastBufferAt = Date()
        silentFrames = 0
        // A window must not join audio from before a break to audio after it.
        mono = []
        nextQuery = frames + Int(min(5, windowSeconds) * Self.rate)
        if problem != nil {
            problem = nil
            emitState()
        }
    }

    private func close() {
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        converter = nil
        #if DEBUG
        fileSource?.cancel()
        fileSource = nil
        #endif
    }

    private func lost(_ reason: String) {
        guard running else { return }
        close()
        if lostAt == nil {
            lostAt = lastBufferAt
            // With no audio running iOS suspends a locked app within seconds.
            // This is long enough to sit out a call that is not answered.
            DispatchQueue.main.async { self.beginExtraTime() }
        }
        let changed = problem != reason
        if changed { log.write("microphone lost: \(reason)\(inBackground ? " (in the background)" : "")") }
        problem = reason
        // The clock has stopped, so nothing on the Lock Screen is current.
        confirmer.clear()
        updateActivity()
        if changed { emitState() }
    }

    private func reopen() {
        guard mayListen else { return }
        close()
        if lostAt == nil { lostAt = lastBufferAt }
        // While it keeps failing, the first reason is the one worth showing.
        do { try open() } catch {
            let refusal = "\((error as NSError).domain) \((error as NSError).code)"
            if refusal != lastRefusal { log.write("could not open the microphone: \(refusal)") }
            lastRefusal = refusal
            lost(problem ?? error.localizedDescription)
        }
    }

    @MainActor private func beginExtraTime() {
        guard extraTime == .invalid else { return }
        extraTime = UIApplication.shared.beginBackgroundTask(withName: "microphone") { self.finishExtraTime() }
        // It may have come back in the meantime.
        queue.async { if self.problem == nil || !self.running { self.endExtraTime() } }
    }

    @MainActor private func finishExtraTime() {
        guard extraTime != .invalid else { return }
        UIApplication.shared.endBackgroundTask(extraTime)
        extraTime = .invalid
    }

    private func endExtraTime() { DispatchQueue.main.async { self.finishExtraTime() } }

    // One line saying whether anything is missing: audio heard against time passed.
    private func report(_ what: String) {
        reportedAt = Date()
        log.write(String(format: "%@: %.1f s heard in %.1f s, %d gaps (%.3f s), %d windows, %.0f ms each, %@%@%@",
                         what, seconds, Date().timeIntervalSince(startedAt), gaps, gapSeconds, seq, (latency ?? 0) * 1000, CaptureLog.memory(),
                         writer == nil ? "" : ", recording", inBackground ? ", in the background" : ""), battery: true)
    }

    // Every two seconds. An interruption's end is not always announced, and a
    // microphone can go quiet without any notification at all.
    private func check() {
        let since = Date().timeIntervalSince(checkedAt)
        checkedAt = Date()
        // Opened for a session, but the app itself did not run.
        if since > 6 { log.write(String(format: "the app was stopped for %.0f s", since)) }
        guard mayListen else { return }
        if Date().timeIntervalSince(reportedAt) >= 300 { report("listening") }
        if inBackground, sessionID == nil, Date().timeIntervalSince(lastTuneAt) > Self.dozeAfter {
            dozing = true
            report("microphone closed until the app is opened, no tune for 30 min")
            close()
            endActivity()
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            return
        }
        // iOS can refuse one, e.g. while the permission question is still up.
        if !inBackground { startActivity() }
        #if DEBUG
        if Self.testFile != nil { return }
        #endif
        if problem != nil || Date().timeIntervalSince(lastBufferAt) > 3 {
            if problem == nil, lostAt == nil { log.write("no audio is arriving") }
            reopen()
        } else if Double(silentFrames) / Self.rate > silenceLimit {
            // Exact zeroes: a live microphone in a silent room is not that.
            silenceLimit = min(60, silenceLimit * 2)
            log.write("the microphone gives only zeroes")
            reopen()
        }
    }

    private func movedToBackground(_ background: Bool) {
        inBackground = background
        guard running else { return }
        log.write(background ? "went to the background" : "came to the front")
        if background {
            lastTuneAt = Date()
            if !kept { close() }
        } else {
            if dozing || !kept || problem != nil { dozing = false; reopen() }
            // It may have been refused while out of sight.
            startActivity()
        }
        if !background { emitState() }
    }

    // MARK: - Audio

    private func enqueue(_ buffer: AVAudioPCMBuffer, at sample: AVAudioFramePosition?) {
        // The tap's memory is only valid during this callback.
        guard backlog.wait(timeout: .now()) == .success else { return }
        guard let copy = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: buffer.frameLength),
              let from = buffer.floatChannelData, let to = copy.floatChannelData, !buffer.format.isInterleaved else {
            backlog.signal()
            return
        }
        copy.frameLength = buffer.frameLength
        for channel in 0..<Int(buffer.format.channelCount) {
            to[channel].update(from: from[channel], count: Int(buffer.frameLength))
        }
        queue.async {
            defer { self.backlog.signal() }
            self.count(sample, copy)
            self.handle(copy)
        }
    }

    // The hardware numbers its samples, so audio that never arrived shows.
    private func count(_ sample: AVAudioFramePosition?, _ buffer: AVAudioPCMBuffer) {
        guard let sample else { return }
        if let nextSample, sample != nextSample {
            let missing = Double(sample - nextSample) / buffer.format.sampleRate
            gaps += 1
            gapSeconds += abs(missing)
            // A steady fault must not fill the log; the report has the total.
            if gaps <= 50 { log.write(String(format: "gap of %.3f s at %.1f s", missing, seconds)) }
        }
        nextSample = sample + AVAudioFramePosition(buffer.frameLength)
    }

    private func converted(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let converter, let format else { return buffer.format == format ? buffer : nil }
        // A buffer that was queued before the hardware changed.
        guard buffer.format == converter.inputFormat else { return nil }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        var pending: AVAudioPCMBuffer? = buffer
        var error: NSError?
        converter.convert(to: out, error: &error) { _, status in
            defer { pending = nil }
            status.pointee = pending == nil ? .noDataNow : .haveData
            return pending
        }
        return error == nil && out.frameLength > 0 ? out : nil
    }

    private func handle(_ raw: AVAudioPCMBuffer) {
        guard running, problem == nil, let buffer = converted(raw), let data = buffer.floatChannelData else { return }
        lastBufferAt = Date()
        let count = Int(buffer.frameLength), channels = Int(buffer.format.channelCount)
        // Accelerate: this runs for every sample of a whole evening.
        let length = vDSP_Length(count)
        var loudest: Float = 0, energy: Float = 0
        var mixed = [Float](repeating: 0, count: count)
        for channel in 0..<channels {
            var highest: Float = 0, share = 1 / Float(channels)
            vDSP_maxmgv(data[channel], 1, &highest, length)
            loudest = max(loudest, highest)
            mixed.withUnsafeMutableBufferPointer {
                guard let to = $0.baseAddress else { return }
                vDSP_vsma(data[channel], 1, &share, to, 1, to, 1, length)
            }
        }
        vDSP_svesq(mixed, 1, &energy, length)
        mono.append(contentsOf: mixed)
        streaming?.append(contentsOf: mixed)
        rmsSum += Double(energy)
        rmsCount += count
        peak = max(peak, loudest)
        frames += count
        if loudest < 1e-6 { silentFrames += count } else { silentFrames = 0; silenceLimit = 10 }
        let keep = Int(windowSeconds * Self.rate)
        if mono.count > keep * 2 { mono.removeFirst(mono.count - keep) }

        if muted {
            for channel in 0..<channels { data[channel].update(repeating: 0, count: count) }
        }
        record(buffer)
        if frames >= nextQuery, kept, !analysing { analyse() }
        if let waiting = streaming, waiting.count >= Int(Self.rate / 4) { emitStream() }
        if frames - lastLevelFrame >= Int(Self.rate / 4) { emitLevel() }
    }

    // The microphone, mono, for a page that wants the audio itself: a search
    // recording, or the set view's diagnostic run.
    func stream(_ on: Bool) {
        if on { streaming = streaming ?? [] } else { emitStream(); streaming = nil }
    }

    private func emitStream() {
        guard let samples = streaming, !samples.isEmpty else { return }
        streaming = []
        onEvent?("audio", ["pcm": Self.pcm(samples).base64EncodedString()])
    }

    private static func pcm<S: Sequence>(_ samples: S) -> Data where S.Element == Float {
        var data = Data()
        for sample in samples {
            var value = Int16(max(-1, min(1, sample)) * 32767).littleEndian
            withUnsafeBytes(of: &value) { data.append(contentsOf: $0) }
        }
        return data
    }

    private func emitLevel() {
        lastLevelFrame = frames
        let rms = rmsCount > 0 ? (rmsSum / Double(rmsCount)).squareRoot() : 0
        if !inBackground {
            var event = clock()
            event["rms"] = rms
            event["peak"] = Double(peak)
            event["silent"] = Double(silentFrames) / Self.rate >= 3
            onEvent?("level", event)
        }
        rmsSum = 0
        rmsCount = 0
        peak = 0
    }

    // MARK: - Recognition

    private func analyse() {
        let samples = Array(mono.suffix(Int(windowSeconds * Self.rate)))
        guard samples.count >= AACSegment.sampleRate else { return }
        analysing = true
        // Everything about the window is fixed here, when its audio ends.
        let at = seconds, atMs = Date().timeIntervalSince1970 * 1000
        let session = sessionID, inSession = sessionSeconds, inAudio = writer?.seconds
        let length = Double(samples.count) / Self.rate
        // Out of sight nobody waits for it, so the efficient cores will do.
        let hidden = inBackground
        analysis.async(qos: hidden ? .utility : .userInitiated, flags: .enforceQoS) {
            let began = Date()
            let result = try? self.detector?.query(samples, rate: UInt32(Self.rate))
            let took = Date().timeIntervalSince(began)
            self.queue.async {
                self.analysing = false
                guard self.running, self.kept else { return }
                // Twice the analysis time keeps the phone idle half of the
                // time at most; never faster than 2 s. Out of sight there is
                // nobody to see it sooner, so the slower configured step.
                if result != nil, hidden == self.inBackground { self.latency = self.latency.map { $0 + 0.3 * (took - $0) } ?? took }
                let quick = self.latency.map { max(2, 2 * $0) } ?? self.stepSeconds
                let step = self.inBackground ? self.stepSeconds : min(self.stepSeconds, quick)
                self.nextQuery = max(self.frames, Int(at * Self.rate) + Int(step * Self.rate))
                guard let result else { return }
                self.heard(Window(
                    seq: 0, n: nil, seconds: at, sessionID: session, sessionSeconds: inSession,
                    audioSeconds: inAudio, atMs: atMs, windowSeconds: length, stepSeconds: step,
                    contour: result.contour,
                    results: result.results.prefix(8).map {
                        .init(settingID: $0.setting_id, tuneID: $0.setting.tune_id, title: $0.display_name,
                              score: Double($0.score))
                    }))
            }
        }
    }

    private func heard(_ found: Window) {
        var window = found
        seq += 1
        window.seq = seq
        if let id = window.sessionID, id == sessionID, let journal {
            window.n = journalCount + 1
            if var line = try? JSONEncoder().encode(window) {
                line.append(0x0A)
                if (try? journal.write(contentsOf: line)) != nil { journalCount += 1 } else { window.n = nil }
            }
        }
        let candidates = window.results.map {
            TuneConfirmer.Candidate(tuneID: $0.tuneID, title: $0.title, score: $0.score)
        }
        _ = confirmer.hear(candidates, contour: window.contour, at: window.seconds)
        if confirmer.title != nil { lastTuneAt = Date() }
        updateActivity()
        windows.append(window)
        onEvent?("windows", ["seq": seq])
    }

    // Windows after `seq`. Asking for them says that the earlier ones are done with.
    func windows(after last: Int) -> [Window] {
        windows.removeAll { $0.seq <= last }
        return windows
    }

    // A session's windows from disk, after line `n`: what a page that was
    // discarded, or an app that was, had not read yet.
    func journal(_ id: String, after n: Int) throws -> [Window] {
        guard let data = try? Data(contentsOf: Self.journalURL(Self.folder(for: id))) else { return [] }
        return data.split(separator: 0x0A).compactMap { try? JSONDecoder().decode(Window.self, from: Data($0)) }
            .filter { ($0.n ?? 0) > n }
    }

    func reject(_ tuneID: String) {
        confirmer.reject(tuneID, at: seconds)
        updateActivity()
    }

    // The last seconds heard, mono, for "analyse what I just heard".
    func recentAudio() -> Data {
        Self.pcm(mono.suffix(Int(windowSeconds * Self.rate)))
    }

    // MARK: - The tune index, as the page has it loaded

    private static func indexFolder() throws -> URL {
        let folder = try root().deletingLastPathComponent().appendingPathComponent("CaptureIndex", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        var copy = folder
        try copy.setResourceValues(values)
        return folder
    }

    private struct StoredIndex { let url: URL; let signature: String }

    private static func storedIndex() -> StoredIndex? {
        guard let folder = try? indexFolder(),
              let signature = try? String(contentsOf: folder.appendingPathComponent("signature"), encoding: .utf8),
              let name = try? String(contentsOf: folder.appendingPathComponent("current"), encoding: .utf8)
        else { return nil }
        let url = folder.appendingPathComponent(name)
        return FileManager.default.fileExists(atPath: url.path) ? StoredIndex(url: url, signature: signature) : nil
    }

    var indexSignature: String { Self.storedIndex()?.signature ?? "" }
    private var incoming: (url: URL, handle: FileHandle)?

    func beginIndex() throws {
        try? incoming?.handle.close()
        let folder = try Self.indexFolder()
        let current = Self.storedIndex()?.url.lastPathComponent
        for file in try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        where file.pathExtension == "json" && file.lastPathComponent != current {
            try? FileManager.default.removeItem(at: file)
        }
        let url = folder.appendingPathComponent(UUID().uuidString + ".json")
        guard FileManager.default.createFile(atPath: url.path, contents: nil) else { throw Failure.storage }
        incoming = (url, try FileHandle(forWritingTo: url))
    }

    func appendIndex(_ text: String) throws {
        guard let incoming else { throw CocoaError(.fileWriteUnknown) }
        try incoming.handle.write(contentsOf: Data(text.utf8))
    }

    // The previous index stays until this one has been shown to load.
    func commitIndex(_ signature: String, completion: @escaping (Error?) -> Void) {
        guard let incoming else { return completion(CocoaError(.fileWriteUnknown)) }
        self.incoming = nil
        try? incoming.handle.close()
        analysis.async {
            guard let data = try? Data(contentsOf: incoming.url, options: .mappedIfSafe),
                  let fresh = NativeDetector(index: data), let folder = try? Self.indexFolder() else {
                try? FileManager.default.removeItem(at: incoming.url)
                return completion(CocoaError(.fileReadCorruptFile))
            }
            let previous = Self.storedIndex()?.url
            do {
                // Signature last: without it the page sends the index again.
                let mark = folder.appendingPathComponent("signature")
                try? FileManager.default.removeItem(at: mark)
                try Data(incoming.url.lastPathComponent.utf8)
                    .write(to: folder.appendingPathComponent("current"), options: .atomic)
                try Data(signature.utf8).write(to: mark, options: .atomic)
            } catch { return completion(error) }
            if let previous { try? FileManager.default.removeItem(at: previous) }
            self.queue.async {
                let wanted = self.running && self.kept
                self.analysis.async {
                    self.detector = wanted ? fresh : nil
                    self.loadedSignature = wanted ? signature : nil
                    completion(nil)
                }
            }
        }
    }

    private func loadIndex() {
        analysis.async {
            guard let stored = Self.storedIndex(), stored.signature != self.loadedSignature,
                  let data = try? Data(contentsOf: stored.url, options: .mappedIfSafe) else { return }
            self.detector = NativeDetector(index: data)
            self.loadedSignature = self.detector == nil ? nil : stored.signature
        }
    }

    // MARK: - The session

    // `at` is the session's listening time so far; this run carries it on.
    func beginSession(_ id: String, at: Double) throws {
        guard running else { throw Failure.notCapturing }
        if sessionID == id { return }
        endSession()
        let folder = try Self.folder(for: id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = Self.journalURL(folder)
        if !FileManager.default.fileExists(atPath: url.path) {
            FileManager.default.createFile(atPath: url.path, contents: nil)
        }
        journalCount = try journal(id, after: 0).last?.n ?? 0
        let handle = try FileHandle(forWritingTo: url)
        // A line cut short when the app died must not swallow the next one.
        if try handle.seekToEnd() > 0 { try handle.write(contentsOf: Data([0x0A])) }
        journal = handle
        sessionID = id
        sessionStartFrame = frames
        sessionStartSeconds = at
        updateActivity()
    }

    func endSession() {
        guard sessionID != nil else { return }
        stopRecording()
        try? journal?.close()
        journal = nil
        sessionID = nil
        if keep { updateActivity() } else { stoppedListening() }
    }

    // MARK: - Recording

    // Never earlier than audio already on disk, which the page may not have
    // read yet. The caller uses what is returned.
    func startRecording(track: Int, at: Double, bitRate: Int, muted: Bool, limit: Double?) throws {
        guard running, let id = sessionID, let format else { throw Failure.notCapturing }
        recordingLimit = limit
        // Still going from before the page was reloaded, muted or not.
        if writer != nil { return }
        lastStop = nil
        if let free = Self.freeBytes(), free < Self.storageReserve { throw Failure.storage }
        let folder = try Self.folder(for: id)
        let waiting = AACSegment.list(in: folder, writing: nil)
        writer = try AACTrackWriter(
            folder: folder, format: format,
            track: max(track, (waiting.map(\.track).max() ?? -1) + 1),
            // To the millisecond, as the file names have it.
            startSeconds: (max(at, waiting.map(\.endSeconds).max() ?? 0) * 1000).rounded(.up) / 1000,
            bitRate: bitRate)
        // Before the first sample: a muted session must come back muted.
        self.muted = muted
        log.write("recording started, \(format.channelCount) ch, \(writer?.bitRate ?? 0) bit/s\(muted ? ", muted" : "")")
        updateActivity()
    }

    @discardableResult
    func stopRecording() -> Double? {
        guard let writer else { return nil }
        self.writer = nil
        recordingLimit = nil
        muted = false
        do { try writer.finish() } catch { lastStop = ["reason": "encoder", "message": "Could not save the end of the recording: \(error.localizedDescription)", "endSeconds": writer.seconds, "sessionId": sessionID ?? ""] }
        updateActivity()
        return writer.seconds
    }

    func setMuted(_ value: Bool) {
        let wanted = value && writer != nil
        guard wanted != muted else { return }
        muted = wanted
        log.write(wanted ? "recording muted" : "recording no longer muted")
        updateActivity()
    }

    private func record(_ buffer: AVAudioPCMBuffer) {
        guard let writer else { return }
        do {
            let closed = try writer.append(buffer)
            if closed {
                onEvent?("segment", ["sessionId": sessionID ?? ""])
                if let free = Self.freeBytes(), free < Self.storageReserve { throw Failure.storage }
            }
            if let limit = recordingLimit, writer.seconds - writer.startSeconds >= limit { endRecording("limit", "") }
        } catch {
            let full = (error as? Failure) != nil || (error as NSError).code == NSFileWriteOutOfSpaceError
            endRecording(full ? "storage" : "encoder", full
                ? "Ran out of free storage — audio recording stopped."
                : "Could not save audio: \(error.localizedDescription)")
        }
    }

    // The session carries on without its recording.
    private func endRecording(_ reason: String, _ message: String) {
        let end = stopRecording()
        log.write("recording ended: \(reason) \(message)")
        lastStop = ["reason": reason, "message": message, "endSeconds": end ?? 0, "sessionId": sessionID ?? ""]
        emitState()
    }

    func segments(_ id: String) throws -> [AACSegment] {
        AACSegment.list(in: try Self.folder(for: id), writing: sessionID == id ? writer?.current : nil)
    }

    func releaseSegment(_ id: String, name: String) throws {
        let folder = try Self.folder(for: id)
        // Only a closed piece, and only by its own name.
        guard name.range(of: "^t[0-9-]+\\.aac$", options: .regularExpression) != nil else { return }
        let file = folder.appendingPathComponent(name)
        if FileManager.default.fileExists(atPath: file.path) { try FileManager.default.removeItem(at: file) }
    }

    // Sessions that still have something here.
    func storedSessions() throws -> [String] {
        try FileManager.default.contentsOfDirectory(at: Self.root(), includingPropertiesForKeys: nil)
            .filter(\.hasDirectoryPath).map(\.lastPathComponent)
    }

    // The page has everything. Audio it has not stored yet is only removed when
    // `audio` says so, i.e. when the session itself was deleted.
    func forget(_ id: String, audio: Bool) throws {
        guard sessionID != id else { throw Failure.badSession }
        let folder = try Self.folder(for: id)
        guard FileManager.default.fileExists(atPath: folder.path) else { return }
        if audio || AACSegment.list(in: folder, writing: nil).isEmpty {
            try FileManager.default.removeItem(at: folder)
        } else {
            try? FileManager.default.removeItem(at: Self.journalURL(folder))
        }
    }

    // MARK: - Reporting

    private var seconds: Double { Double(frames) / Self.rate }
    private var sessionSeconds: Double? {
        sessionID == nil ? nil : sessionStartSeconds + Double(frames - sessionStartFrame) / Self.rate
    }

    private func clock() -> [String: Any] {
        var event: [String: Any] = ["seconds": seconds]
        if let sessionSeconds { event["sessionSeconds"] = sessionSeconds }
        if let writer { event["audioSeconds"] = writer.seconds }
        return event
    }

    func status() -> [String: Any] {
        var state = clock()
        state["running"] = running
        state["problem"] = problem ?? ""
        state["seq"] = seq
        state["sessionId"] = sessionID ?? ""
        state["indexSignature"] = indexSignature
        state["channels"] = format.map { Int($0.channelCount) } ?? 0
        if let lastStop { state["recordingEnded"] = lastStop }
        state["input"] = session.currentRoute.inputs.first?.portName ?? ""
        if let writer {
            state["recording"] = ["trackIndex": writer.track, "startSeconds": writer.startSeconds,
                                  "channels": writer.channels, "bitRate": writer.bitRate, "muted": muted]
        }
        return state
    }

    private func emitState() { onEvent?("state", status()) }

    // MARK: - Lock Screen

    private var activityWanted: Bool { running && kept && !dozing }

    private func startActivity() {
        guard #available(iOS 16.2, *), activityWanted, activity == nil, !activityStarting else { return }
        activityStarting = true
        let state = activityState
        DispatchQueue.main.async {
            let activity = RecordingActivity(state)
            self.queue.async {
                self.activityStarting = false
                // Ended again before it began.
                guard self.activityWanted else {
                    DispatchQueue.main.async { activity?.end() }
                    return
                }
                self.activity = activity
                self.updateActivity()
            }
        }
    }

    @available(iOS 16.2, *)
    private var activityState: TuneAttributes.ContentState {
        // To the second, or every update would look like a change.
        let began = sessionID == nil ? listeningSince : Date().addingTimeInterval(-(sessionSeconds ?? 0))
        return .init(title: confirmer.title, session: sessionID != nil, recording: writer != nil, muted: writer != nil && muted,
                     interrupted: problem != nil,
                     started: Date(timeIntervalSince1970: began.timeIntervalSince1970.rounded()))
    }

    private func updateActivity() {
        guard #available(iOS 16.2, *), let activity = activity as? RecordingActivity else { return }
        let state = activityState
        DispatchQueue.main.async { activity.update(state) }
    }

    private func endActivity() {
        guard #available(iOS 16.2, *), let activity = activity as? RecordingActivity else { return }
        self.activity = nil
        DispatchQueue.main.async { activity.end() }
    }

    // MARK: - Test input

    #if DEBUG
    // `--capture-file <path>` plays a file into the capture instead of opening
    // a microphone, at `--capture-speed` times real time.
    private static func argument(_ name: String) -> String? {
        let arguments = ProcessInfo.processInfo.arguments
        guard let at = arguments.firstIndex(of: name), at + 1 < arguments.count else { return nil }
        return arguments[at + 1]
    }
    static let testFile = argument("--capture-file")

    private func openFile(_ path: String) throws {
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        try accept(file.processingFormat)
        // Carry on after a pause, as a room would.
        file.framePosition = min(file.length, AVAudioFramePosition(seconds * file.processingFormat.sampleRate))
        let speed = Self.argument("--capture-speed").flatMap(Double.init) ?? 1
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: 4096 / file.processingFormat.sampleRate / speed)
        timer.setEventHandler { [weak self] in
            guard let self, let buffer = AVAudioPCMBuffer(pcmFormat: file.processingFormat, frameCapacity: 4096) else { return }
            // Wait for the analysis, or a fast file would skip windows.
            if speed > 1, self.analysing { return }
            if (try? file.read(into: buffer)) == nil || buffer.frameLength == 0 { return }
            self.handle(buffer)
        }
        timer.resume()
        fileSource = timer
        opened()
    }
    #endif
}
