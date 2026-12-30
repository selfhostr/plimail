import PlimailKit
import SwiftUI
import UIKit

/// How high the app's own windows sit. The themed menus and confirmations are at `.alert + 1` (MenuPresenter): the two that
/// hide the mail are above them, whatever was shown last.
extension UIWindow.Level {
    static let secrecyCover = UIWindow.Level.alert + 2
    static let lock = UIWindow.Level.alert + 3
}

/// What the app switcher shows of an account with a PIN, or of a screen with a secret: the app's empty ground, over everything
/// the app has on screen. In a window, like the lock, so that it is above the sheets too (a draft, an attachment, a picture of
/// the chat).
///
/// Only in the background: iOS takes its picture once the app was told it is there. An app that is merely inactive (the
/// switcher being opened, the notification or control centre, a swipe to another app) stays as it is. Taken away before the
/// first frame of the return, unless the app locks: then once the lock's window is up (LockWindow), so that the mail does not
/// show for an instant before it.
@MainActor
final class SecrecyCover {
    static let shared = SecrecyCover()
    private var window: UIWindow?
    private var observers: [any NSObjectProtocol] = []
    /// Whether there is something to hide: an account with a PIN is open.
    private var hides: () -> Bool = { false }
    /// Told as iOS says that the app is in the background: the time away counts from then.
    private var left: () -> Void = {}
    /// Asked at the return: whether the app locks.
    private var locks: () -> Bool = { false }
    /// How many screens show a secret now, PIN or not (`hiddenInAppSwitcher`). Counted: when one step of a screen takes the place
    /// of another, the new one appears before the old one has gone.
    var secrets = 0

    func start(hides: @escaping () -> Bool, left: @escaping () -> Void, locks: @escaping () -> Bool) {
        self.hides = hides
        self.left = left
        self.locks = locks
        guard observers.isEmpty else { return }
        observers.append(
            NotificationCenter.default.addObserver(forName: UIScene.didEnterBackgroundNotification, object: nil, queue: .main) { note in
                let scene = note.object as? UIWindowScene
                MainActor.assumeIsolated {
                    SecrecyCover.shared.left()
                    SecrecyCover.shared.cover(scene)
                }
            })
        observers.append(
            NotificationCenter.default.addObserver(forName: UIScene.willEnterForegroundNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated {
                    let cover = SecrecyCover.shared
                    if !cover.locks() { cover.lift() }
                }
            })
        // This one only makes sure that the cover never stays over an app in use.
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
        guard window == nil, let scene, hides() || secrets > 0 else { return }
        let cover = UIWindow(windowScene: scene)
        cover.windowLevel = .secrecyCover
        cover.overrideUserInterfaceStyle = scene.windows.first { $0.isKeyWindow }?.traitCollection.userInterfaceStyle ?? .unspecified
        let ground = UIViewController()
        ground.view.backgroundColor = .token(.canvas)
        ground.view.accessibilityIdentifier = "secrecyCover"
        cover.rootViewController = ground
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

/// A screen with a code, a key or a password: the picture iOS takes for the app switcher does not show it, PIN or not.
private struct HiddenInAppSwitcher: ViewModifier {
    func body(content: Content) -> some View {
        content
            .onAppear { SecrecyCover.shared.secrets += 1 }
            .onDisappear { SecrecyCover.shared.secrets -= 1 }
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
    func hiddenInAppSwitcher() -> some View { modifier(HiddenInAppSwitcher()) }
    /// Hidden from the app switcher too.
    func hiddenWhileCaptured() -> some View { modifier(HiddenWhileCaptured()).hiddenInAppSwitcher() }
}

/// UI tests: `-sceneCaptured` plays a shared screen, which the simulator cannot.
enum UITestCapture {
    static let on = ProcessInfo.processInfo.arguments.contains("-sceneCaptured")
}
