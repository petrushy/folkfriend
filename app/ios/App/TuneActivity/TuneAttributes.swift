import ActivityKit
import Foundation

@available(iOS 16.2, *)
struct TuneAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let title: String?
        let recording: Bool
        // Another app has the microphone.
        let interrupted: Bool
    }

    let started: Date
}
