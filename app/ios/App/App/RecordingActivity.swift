import ActivityKit
import Foundation

@MainActor
protocol RecordingActivityUpdates: AnyObject {
    func update(title: String?)
    func end()
}

// Local updates only. Recording can proceed when activities are disabled.
@available(iOS 16.2, *)
@MainActor
final class RecordingActivity: RecordingActivityUpdates {
    private let activity: Activity<TuneAttributes>
    private var lastUpdate: Task<Void, Never>?
    private var ended = false

    init?() {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        let attributes = TuneAttributes(started: Date())
        do {
            activity = try Activity.request(attributes: attributes, content: Self.content(nil))
        } catch {
            return nil
        }
    }

    private static func content(_ title: String?) -> ActivityContent<TuneAttributes.ContentState> {
        ActivityContent(state: .init(title: title), staleDate: Date().addingTimeInterval(20))
    }

    func update(title: String?) {
        guard !ended else { return }
        let content = Self.content(title)
        let previous = lastUpdate
        lastUpdate = Task { [activity] in
            await previous?.value
            await activity.update(content)
        }
    }

    func end() {
        guard !ended else { return }
        ended = true
        let previous = lastUpdate
        Task { [activity] in
            await previous?.value
            await activity.end(nil, dismissalPolicy: .immediate)
        }
    }
}
