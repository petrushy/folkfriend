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
                    Text(context.state.recording ? "FolkFriend · Recording" : "FolkFriend · Session")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    title(context)
                        .font(.headline)
                        .lineLimit(2)
                }
                Spacer(minLength: 4)
                Text(context.attributes.started, style: .timer)
                    .font(.subheadline.monospacedDigit())
                    .multilineTextAlignment(.trailing)
                    .frame(maxWidth: 85)
            }
            .padding()
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Image(systemName: "waveform").foregroundStyle(.cyan)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    Text(context.attributes.started, style: .timer)
                        .monospacedDigit()
                        .frame(maxWidth: 85)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    title(context).lineLimit(2)
                }
            } compactLeading: {
                Image(systemName: "waveform").foregroundStyle(.cyan)
            } compactTrailing: {
                Text(context.attributes.started, style: .timer)
                    .monospacedDigit()
                    .frame(maxWidth: 52)
            } minimal: {
                Image(systemName: "waveform").foregroundStyle(.cyan)
            }
        }
    }

    private func title(_ context: ActivityViewContext<TuneAttributes>) -> Text {
        if context.isStale { return Text("Update delayed") }
        if context.state.interrupted { return Text("Microphone unavailable") }
        if let name = context.state.title { return Text(name) }
        return Text("Listening…")
    }
}
