import PlimailKit
import SwiftUI

@main
struct PlimailApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var model = AppModel()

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

    var body: some View {
        Group {
            switch model.screen {
            case .launching:
                VStack(spacing: 20) {
                    PlimailMark()
                    ProgressView().tint(Color.ink2)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.canvas.ignoresSafeArea())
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
                        .overlay {
                            if model.locked {
                                LockView(user: user).transition(.opacity)
                            } else if scenePhase != .active, model.lockSettings?.hasPin == true {
                                // The app switcher's picture shows no mail of a locked account.
                                PrivacyCover()
                            }
                        }
                }
            }
        }
        .preferredColorScheme(appearance.colorScheme)
        // A tapped widget (plimail-widget://).
        .onOpenURL { url in WidgetRoute.shared.open(url) }
        .onChange(of: scenePhase) { _, phase in
            switch phase {
            case .background: model.didLeave()
            case .active: Task { await model.didReturn(); await PushCenter.shared.refreshBadge() }
            default: break
            }
        }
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
