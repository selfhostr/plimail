import PlimailKit
import SwiftUI
import UIKit

/// How high the app's own windows sit. The themed menus and confirmations are at `.alert + 1` (MenuPresenter): the two that
/// hide the mail are above them, whatever was shown last.
extension UIWindow.Level {
    static let secrecyCover = UIWindow.Level.alert + 2
    static let lock = UIWindow.Level.alert + 3
}

/// What the app switcher shows of an account with a PIN: the mark, over everything the app has on screen. In a window, like the
/// lock, so that it is above the sheets too (a draft, an attachment, a picture of the chat).
///
/// Put up as the scene stops being active, before iOS takes its picture; taken away once the app is back and has decided
/// whether it locks (`lift`), so that the mail does not show for an instant before the lock.
@MainActor
final class SecrecyCover {
    static let shared = SecrecyCover()
    private var window: UIWindow?
    private var observers: [any NSObjectProtocol] = []
    /// Whether there is something to hide: an account with a PIN is open.
    private var hides: () -> Bool = { false }

    func start(hides: @escaping () -> Bool) {
        self.hides = hides
        guard observers.isEmpty else { return }
        for name in [UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification] {
            observers.append(
                NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { note in
                    let scene = note.object as? UIWindowScene
                    MainActor.assumeIsolated { SecrecyCover.shared.cover(scene) }
                })
        }
        // `lift` comes with the app's return; this one only makes sure that the cover never stays over an app in use.
        observers.append(
            NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { note in
                let scene = note.object as? UIWindowScene
                MainActor.assumeIsolated {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 1) {
                        if scene?.activationState == .foregroundActive { SecrecyCover.shared.lift() }
                    }
                }
            })
    }

    private func cover(_ scene: UIWindowScene?) {
        guard window == nil, let scene, hides() else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .secrecyCover
        cover.overrideUserInterfaceStyle = scene.windows.first { $0.isKeyWindow }?.traitCollection.userInterfaceStyle ?? .unspecified
        let host = UIHostingController(rootView: PrivacyCover().accessibilityIdentifier("secrecyCover"))
        cover.rootViewController = host
        // Never the key window: the keyboard and the field being typed in stay as they are.
        cover.isHidden = false
        cover.layoutIfNeeded()
        window = cover
    }

    func lift() {
        window?.isHidden = true
        window = nil
    }
}

/// A secret on screen (recovery codes, the key of an authenticator) while the phone's screen is shared or recorded: the
/// others would read it.
private struct HiddenWhileCaptured: ViewModifier {
    @Environment(\.isSceneCaptured) private var isCaptured

    func body(content: Content) -> some View {
        if isCaptured || UITestCapture.on {
            Text("Masqué pendant le partage de l'écran.")
                .plimailFont(14)
                .foregroundStyle(Color.ink2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(16)
                .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 12))
                .accessibilityIdentifier("hiddenWhileCaptured")
        } else {
            content
        }
    }
}

extension View {
    func hiddenWhileCaptured() -> some View { modifier(HiddenWhileCaptured()) }
}

/// UI tests: `-sceneCaptured` plays a shared screen, which the simulator cannot.
enum UITestCapture {
    static let on = ProcessInfo.processInfo.arguments.contains("-sceneCaptured")
}
