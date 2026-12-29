import Foundation
import Observation
import PlimailKit

/// A `mailto:` link the system handed to the app (the app declares the scheme in Info.plist): the draft it describes
/// waits here until the app can show the composer. Nothing is ever sent by a link: it only opens the composer.
@MainActor @Observable
final class MailtoRoute {
    static let shared = MailtoRoute()

    /// MainView shows it as soon as the app is signed in, unlocked and no other draft is open, then sets it back to nil.
    var pending: Draft?

    /// Whether `url` is a mailto link (and was kept).
    @discardableResult
    func open(_ url: URL) -> Bool {
        guard let draft = Draft(mailto: url) else { return false }
        pending = draft
        return true
    }

    /// The session is over: a link that waited for its person is not for the next one. One opened from the sign-in page waits.
    static func forgetWaiting() {
        shared.pending = nil
        WidgetRoute.shared.tab = nil
        ChatLinkCenter.shared.opening = nil
        ChatLinkCenter.shared.message = nil
        PushCenter.shared.opening = nil
        ReminderCenter.shared.opening = nil
    }

    /// Routes any link the app is opened with: mailto to the composer, the rest to the widgets' tab.
    static func handle(_ url: URL) {
        if url.scheme?.lowercased() == "mailto" {
            shared.open(url)
        } else {
            WidgetRoute.shared.open(url)
        }
    }
}
