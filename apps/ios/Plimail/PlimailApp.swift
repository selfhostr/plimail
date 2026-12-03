import PlimailKit
import SwiftUI

@main
struct PlimailApp: App {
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
    @AppStorage(Appearance.key) private var appearance = Appearance.system

    var body: some View {
        Group {
            switch model.screen {
            case .launching:
                ProgressView()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color.canvas.ignoresSafeArea())
            case .server:
                ServerView()
            case .signIn:
                SignInView()
            case .totp:
                TOTPView()
            case .mail(let user):
                if let client = model.client {
                    MainView(client: client, user: user)
                        .id(user.id)
                }
            }
        }
        .preferredColorScheme(appearance.colorScheme)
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
