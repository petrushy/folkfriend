import Foundation

// Which title the Lock Screen may claim. The app's own list is made by the
// shared JavaScript rules once the page runs again; this only has to be right
// enough to glance at while it does not. It follows the same numbers: a match
// counts from 0.40, the tune already heard wins a near tie, one strong window
// (0.6) or a clear one (canReleaseLiveTitle in sessionAnalysis.js) is enough,
// and otherwise two windows at least three seconds apart have to agree.
// The tunes of the preferred source go first among near ties, by the same 0.05
// as biasResultsTowardSource in js/biasResults.mjs.
struct TuneConfirmer {
    struct Candidate {
        let tuneID: String
        let title: String
        let score: Double
    }

    var preferred: Set<String> = []
    private(set) var title: String?
    private var shown: String?
    private var heard: String?
    private var heardSince = 0.0
    private var lastSeen = 0.0
    private var rejected: [String: Double] = [:]

    // `at` is the capture's own clock, in seconds. Returns whether the title changed.
    mutating func hear(_ results: [Candidate], contour: String, at: Double) -> Bool {
        let before = title
        if shown != nil, at - lastSeen > 40 { clear() }
        // A held note can match a short contour perfectly.
        guard contour.count >= 12, Set(contour).count >= 3 else { return title != before }
        let usable = results.filter { at - (rejected[$0.tuneID] ?? -.infinity) >= 120 }
        guard var best = first(of: usable), best.score >= 0.40 else { return title != before }
        if let known = usable.first(where: { $0.tuneID == heard }), best.score - known.score <= 0.15,
           known.score >= 0.40 {
            best = known
        }
        // From the raw ranking, before a rejection can remove a close rival.
        let clear = contour.count >= 24 && results.count > 1 && results[0].tuneID == best.tuneID &&
            best.score >= 0.50 && best.score - results[1].score >= 0.12
        if best.tuneID != heard {
            heard = best.tuneID
            heardSince = at
        }
        if best.tuneID == shown {
            lastSeen = at
        } else if best.score >= 0.6 || clear || at - heardSince >= 3 {
            shown = best.tuneID
            title = best.title
            lastSeen = at
        }
        return title != before
    }

    // The first of equals, as the ranking came.
    private func first(of results: [Candidate]) -> Candidate? {
        func rank(_ c: Candidate) -> Double {
            c.score + (c.score >= 0.40 && preferred.contains(c.tuneID) ? 0.05 : 0)
        }
        return results.dropFirst().reduce(results.first) { best, c in rank(c) > rank(best!) ? c : best }
    }

    mutating func reject(_ tuneID: String, at: Double) {
        rejected[tuneID] = at
        if heard == tuneID { heard = nil }
        if shown == tuneID { clear() }
    }

    mutating func clear() {
        title = nil
        shown = nil
    }
}
