import ActivityKit
import Foundation

@available(iOS 16.2, *)
struct TuneAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let title: String?
        let session: Bool
        let recording: Bool
        // The recording goes on, without sound.
        let muted: Bool
        // Another app has the microphone.
        let interrupted: Bool
        // Of the session, or of listening when there is none.
        let started: Date
    }
}
