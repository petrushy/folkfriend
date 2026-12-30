import ActivityKit
import Foundation

// Local updates only. Recording can proceed when activities are disabled.
@available(iOS 16.2, *)
@MainActor
final class RecordingActivity {
    // Long enough that one missed update does not read as a fault.
    private static let staleAfter = 60.0
    private static let refreshEvery = 20.0

    private let activity: Activity<TuneAttributes>
    private var shown: TuneAttributes.ContentState
    private var updatedAt = Date()
    private var lastUpdate: Task<Void, Never>?
    private var ended = false

    init?(_ state: TuneAttributes.ContentState) {
        guard ActivityAuthorizationInfo().areActivitiesEnabled else { return nil }
        shown = state
        do {
            activity = try Activity.request(attributes: TuneAttributes(), content: Self.content(shown))
        } catch {
            NSLog("The Live Activity could not start: %@", String(describing: error))
            return nil
        }
    }

    private static func content(_ state: TuneAttributes.ContentState) -> ActivityContent<TuneAttributes.ContentState> {
        ActivityContent(state: state, staleDate: Date().addingTimeInterval(staleAfter))
    }

    // Called for every window heard, all evening: only a change, or an
    // activity about to go stale, is worth an update.
    func update(_ state: TuneAttributes.ContentState) {
        guard !ended, state != shown || Date().timeIntervalSince(updatedAt) > Self.refreshEvery else { return }
        shown = state
        updatedAt = Date()
        let content = Self.content(state)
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

    nonisolated static func endAll() {
        for activity in Activity<TuneAttributes>.activities {
            Task { await activity.end(nil, dismissalPolicy: .immediate) }
        }
    }
}
