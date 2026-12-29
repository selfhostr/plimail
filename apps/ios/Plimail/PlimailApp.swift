import PlimailKit
import SwiftUI
import UIKit

@main
struct PlimailApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()

    init() {
        // The theme's accent for UIKit's own text buttons, alerts and bars: not the system blue.
        UIView.appearance().tintColor = UIColor.token(.ink)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    /// The signed-in user while the app is locked, else nil: what the lock window shows.
    private func lockedUser() -> User? {
        if case .mail(let user) = model.screen, model.locked { return user }
        return nil
    }

    var body: some View {
        Group {
            switch model.screen {
            case .launching:
                // The mark sits at the middle of the screen, as in the launch screen (Info.plist); the spinner hangs below it.
                PlimailMark(size: 104, radius: 26)
                    .overlay(alignment: .bottom) {
                        ProgressView().tint(Color.ink2).offset(y: 44)
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.canvas)
                    .ignoresSafeArea()
            case .server:
                ServerView()
            case .signIn:
                SignInView()
            case .totp:
                TOTPView()
            case .enrollment:
                EnrollmentView()
            case .recoveryCodes:
                RecoveryCodesView()
            case .pairing:
                PairingView()
            case .mail(let user):
                if let client = model.client {
                    MainView(client: client, user: user)
                        .id(user.id)
                        // Under the lock nothing can be touched or read, not even by a tap that goes through.
                        .allowsHitTesting(!model.locked)
                        .accessibilityHidden(model.locked)
                }
            }
        }
        .preferredColorScheme(appearance.colorScheme)
        .tint(Color.ink)
        // Every screen and sheet of the app: a drag on what scrolls puts the keyboard away, unless a list says otherwise.
        .scrollDismissesKeyboard(.interactively)
        .onAppear {
            // The app switcher's picture shows no mail of an account with a PIN.
            SecrecyCover.shared.start { [model] in
                guard case .mail = model.screen else { return false }
                // Locked, the lock's own window hides everything already.
                return !model.locked && model.lockSettings?.hasPin == true
            }
        }
        .onChange(of: lockedUser(), initial: true) { _, user in
            LockWindow.shared.show(user, model: model, scheme: appearance.colorScheme)
        }
        // A tapped widget (plimail-widget://) or a mailto: link, also at a cold start: a link that comes before the sign-in or
        // the unlock waits in MailtoRoute.
        .onOpenURL { url in MailtoRoute.handle(url) }
        // UI tests: `-mailtoURL <url>` is a link received at launch (the simulator's mailto: belongs to Mail).
        .task {
            let arguments = ProcessInfo.processInfo.arguments
            if let index = arguments.firstIndex(of: "-mailtoURL"), index + 1 < arguments.count, let url = URL(string: arguments[index + 1]) {
                MailtoRoute.handle(url)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background:
                model.didLeave()
                OfflineKeep.schedule()
            case .active:
                Task {
                    await model.didReturn()
                    await PushCenter.shared.clearStale()
                    await PushCenter.shared.refreshBadge()
                }
            default: break
            }
        }
    }
}

/// The lock screen, in a window above everything the app shows. Drawn as an overlay of the mail it stayed under the
/// screens UIKit puts on top (Réglages, a message opened from the list, a sheet): a phone locked while one was open
/// showed that screen, readable and touchable, with the lock behind it.
@MainActor
final class LockWindow {
    static let shared = LockWindow()
    private var window: UIWindow?
    private var shownFor: String?
    private var previous: UIWindow?

    func show(_ user: User?, model: AppModel, scheme: ColorScheme?, attempt: Int = 0) {
        guard let user else {
            window?.isHidden = true
            window = nil
            shownFor = nil
            previous?.makeKey()
            previous = nil
            return
        }
        guard window == nil || shownFor != user.id else { return }
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else {
            // At a cold start the scene can come a moment after the first body.
            guard attempt < 20 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                self.show(user, model: model, scheme: scheme, attempt: attempt + 1)
            }
            return
        }
        // Left to its field, the keyboard opens by itself once the app is unlocked. Asked while the field's window is still key.
        Keyboard.close()
        previous = scene.windows.first { $0.isKeyWindow && $0 !== window }
        let host = UIHostingController(
            rootView: LockView(user: user).environment(model).preferredColorScheme(scheme).tint(Color.ink))
        let lock = UIWindow(windowScene: scene)
        lock.windowLevel = .lock
        lock.rootViewController = host
        lock.makeKeyAndVisible()
        SecrecyCover.shared.lift()
        window = lock
        shownFor = user.id
    }
}

/// The theme chosen in Réglages › Apparence, kept on the device.
enum Appearance: String, CaseIterable, Identifiable {
    case system, dark, light

    static let key = "appearance"

    var id: String { rawValue }

    var colorScheme: ColorScheme? {
        switch self {
        case .system: nil
        case .dark: .dark
        case .light: .light
        }
    }

    var title: String {
        switch self {
        case .system: String(localized: "Système")
        case .dark: String(localized: "Sombre")
        case .light: String(localized: "Clair")
        }
    }
}
