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

    var body: some View {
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
        case .mail:
            InboxView()
        }
    }
}
