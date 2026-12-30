import ActivityKit
import Foundation

@available(iOS 16.2, *)
struct TuneAttributes: ActivityAttributes {
    struct ContentState: Codable, Hashable {
        let title: String?
    }

    let started: Date
}
