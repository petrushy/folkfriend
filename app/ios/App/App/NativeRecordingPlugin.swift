#if DEBUG
import Capacitor
import Foundation

final class FolkFriendBridge: CAPBridgeViewController {
    override func capacitorDidLoad() {
        bridge?.registerPluginInstance(NativeRecordingPlugin())
    }
}

@objc(NativeRecordingPlugin)
final class NativeRecordingPlugin: CAPPlugin, CAPBridgedPlugin {
    let identifier = "NativeRecordingPlugin"
    let jsName = "NativeRecording"
    let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "list", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "prepare", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "release", returnType: CAPPluginReturnPromise)
    ]
    private let queue = DispatchQueue(label: "folkfriend.import", qos: .userInitiated)
    private var prepared: [String: URL] = [:]

    @objc func list(_ call: CAPPluginCall) {
        queue.async {
            do {
                let folder = try RecordingJournal.directory()
                let files = try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
                let audio = files.filter { $0.pathExtension == "caf" }
                let takes = audio.compactMap { file -> [String: Any]? in
                    let id = file.deletingPathExtension().lastPathComponent
                    guard (try? NativeRecordingImport(id: id)) != nil,
                          let data = try? Data(contentsOf: RecordingJournal.history(for: file)),
                          let history = try? JSONSerialization.jsonObject(with: data) else { return nil }
                    return ["id": id, "history": history]
                }
                call.resolve(["takes": takes, "unfinished": audio.count - takes.count])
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
