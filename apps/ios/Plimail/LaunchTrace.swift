import Foundation
import QuartzCore
import UIKit
import os

/// How long a launch takes, in the app's journal: each step in milliseconds since iOS started the process. Read with
/// `log show --predicate 'category == "launch"'` (README, « Le temps de lancement »).
@MainActor
enum LaunchTrace {
    private static let log = Logger(subsystem: Bundle.main.bundleIdentifier ?? "plimail", category: "launch")
    private static var said: Set<String> = []
    private static var link: Link?

    /// `step` is reached now; only its first time counts.
    static func mark(_ step: String) {
        guard said.insert(step).inserted else { return }
        let elapsed = Int((Date.now.timeIntervalSince1970 - processStart) * 1000)
        log.notice("\(step, privacy: .public) \(elapsed, privacy: .public) ms")
    }

    /// `step` is on the screen: said once the frame being made now has been shown.
    static func shown(_ step: String) {
        guard !said.contains(step), link == nil else { return }
        link = Link { link = nil; mark(step) }
    }

    private static let processStart: TimeInterval = {
        var info = kinfo_proc()
        var size = MemoryLayout<kinfo_proc>.stride
        var query: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()]
        guard sysctl(&query, 4, &info, &size, nil, 0) == 0 else { return Date.now.timeIntervalSince1970 }
        let start = info.kp_proc.p_starttime
        return TimeInterval(start.tv_sec) + TimeInterval(start.tv_usec) / 1_000_000
    }()

    /// Two ticks of the display: the first one can belong to the frame before.
    private final class Link: NSObject {
        private var ticks = 0
        private let done: () -> Void

        init(_ done: @escaping () -> Void) {
            self.done = done
            super.init()
            CADisplayLink(target: self, selector: #selector(tick)).add(to: .main, forMode: .common)
        }

        @objc private func tick(_ display: CADisplayLink) {
            ticks += 1
            guard ticks == 2 else { return }
            display.invalidate()
            done()
        }
    }
}
