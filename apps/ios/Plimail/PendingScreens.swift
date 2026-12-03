import PlimailKit
import SwiftUI

// The tabs whose screens come in the next commits of this branch.

struct ContactsView: View {
    var body: some View { EmptyState(text: "Contacts").frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas) }
}

struct SettingsView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Button("Se déconnecter") { Task { await model.signOut() } }
            .foregroundStyle(Color.warningInk)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.canvas)
            .accessibilityIdentifier("signOutButton")
    }
}
