import ActivityKit
import SwiftUI
import WidgetKit

@main
struct TuneWidget: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: TuneAttributes.self) { context in
            HStack(spacing: 12) {
                Image(systemName: "waveform")
                    .font(.title2)
                    .foregroundStyle(.cyan)
                VStack(alignment: .leading, spacing: 4) {
                    Text(heading(context.state))
                        .font(context.state.muted ? .caption.bold() : .caption)
                        .foregroundStyle(context.state.muted ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                    title(context)
                        .font(.headline)
                        .lineLimit(2)
                }
                Spacer(minLength: 4)
                Text(context.state.started, style: .timer)
                    .font(.subheadline.monospacedDigit())
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 85)
            }
            .padding()
            .widgetURL(liveViewURL)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "waveform").foregroundStyle(.cyan)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.state.started, style: .timer)
                        .monospacedDigit()
                        .frame(maxWidth: 85)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    title(context).lineLimit(2)
                }
            } compactLeading: {
                Image(systemName: "waveform").foregroundStyle(.cyan)
            } compactTrailing: {
                Text(context.state.started, style: .timer)
                    .monospacedDigit()
                    .frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "waveform").foregroundStyle(.cyan)
            }
            .widgetURL(liveViewURL)
        }
    }

    // Opened by SceneDelegate.
    private let liveViewURL = URL(string: "folkfriend://live")

    private func heading(_ state: TuneAttributes.ContentState) -> String {
        if state.muted { return "Sound muted, not recorded" }
        if state.recording { return "FolkFriend Forked · Recording" }
        return state.session ? "FolkFriend Forked · Session" : "FolkFriend Forked · Live view"
    }

    private func title(_ context: ActivityViewContext<TuneAttributes>) -> Text {
        if context.isStale { return Text("Update delayed") }
        if context.state.interrupted { return Text("Microphone unavailable") }
        if let name = context.state.title { return Text(name) }
        return Text("Listening…")
    }
}
