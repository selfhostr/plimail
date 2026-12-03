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
        case .server:
            ServerView()
        case .signIn:
            SignInView()
        case .totp:
            TOTPView()
        case .mail(let user):
            MailboxesView(user: user)
        }
    }
}

/// The model's error under a form, in red.
struct ErrorFooter: View {
    let message: String?

    var body: some View {
        if let message {
            Text(message)
                .foregroundStyle(.red)
                .accessibilityIdentifier("errorMessage")
        }
    }
}

/// A full-width form button that shows a spinner while the model works.
struct SubmitButton: View {
    let title: LocalizedStringKey
    let busy: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack {
                Spacer()
                if busy { ProgressView() } else { Text(title).bold() }
                Spacer()
            }
        }
        .disabled(busy)
    }
}
