#if DEBUG
import Capacitor
import Foundation

@objc(NativeRecordingPlugin)
final class NativeRecordingPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeRecordingPlugin"
    let jsName = "NativeRecording"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "release", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "remove", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "folkfriend.import", qos: .userInitiated)
    private var prepared: [String: URL] = [:]

    @objc func list(_ call: CAPPluginCall) {
        queue.async {
            do {
                let folder = try RecordingJournal.directory()
                let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
                let audio = files.filter { $0.pathExtension == "caf" }
                var unfinished: [[String: Any]] = []
                let takes = audio.compactMap { file -> [String: Any]? in
                    let id = file.deletingPathExtension().lastPathComponent
                    let values = try? file.resourceValues(forKeys: [.fileSizeKey, .creationDateKey])
                    let bytes = values?.fileSize ?? 0
                    guard (try? NativeRecordingImport(id: id)) != nil,
                          let data = try? Data(contentsOf: RecordingJournal.history(for: file)),
                          let history = try? JSONSerialization.jsonObject(with: data) else {
                        if !Self.isBeingWritten(file) {
                            unfinished.append(["id": id, "bytes": bytes,
                                               "startedAt": (values?.creationDate ?? .distantPast).timeIntervalSince1970 * 1000])
                        }
                        return nil
                    }
                    return ["id": id, "history": history, "bytes": bytes]
                }
                call.resolve(["takes": takes, "unfinished": unfinished])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    // The recorder writes several times a second. One it just closed counts too.
    private static func isBeingWritten(_ file: URL) -> Bool {
        guard let changed = try? URL(fileURLWithPath: file.path)
            .resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate else { return true }
        return abs(changed.timeIntervalSinceNow) < 30
    }

    // The audio first: without its history a take could not be imported.
    @objc func remove(_ call: CAPPluginCall) {
        guard let id = call.getString("id").flatMap(UUID.init(uuidString:)) else {
            return call.reject("Missing recording.")
        }
        queue.async {
            do {
                let audio = try RecordingJournal.directory().appendingPathComponent(id.uuidString + ".caf")
                guard !Self.isBeingWritten(audio) else {
                    return call.reject("This recording is still being written. Try again in a minute.")
                }
                try FileManager.default.removeItem(at: audio)
                try? FileManager.default.removeItem(at: RecordingJournal.history(for: audio))
                call.resolve()
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func prepare(_ call: CAPPluginCall) {
        guard let id = call.getString("id"), let maxBytes = call.getInt("maxBytes") else {
            call.reject("Missing recording or size limit.")
            return
        }
        queue.async {
            do {
                let take = try NativeRecordingImport(id: id)
                let url = try take.exportAAC(maxBytes: min(maxBytes, 300 * 1024 * 1024))
                let token = UUID().uuidString
                self.prepared[token] = url
                let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
                call.resolve(["token": token, "path": url.path, "size": size])
            } catch {
                call.reject(error.localizedDescription)
            }
        }
    }

    @objc func release(_ call: CAPPluginCall) {
        queue.async {
            if let token = call.getString("token"), let url = self.prepared.removeValue(forKey: token) {
                try? FileManager.default.removeItem(at: url)
            }
            call.resolve()
        }
    }
}
#endif
