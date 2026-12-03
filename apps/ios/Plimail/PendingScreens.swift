import PlimailKit
import SwiftUI

// The tabs whose screens come in the next commits of this branch.

struct AgendaView: View {
    var body: some View { EmptyState(text: "Agenda").frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.canvas) }
}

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

struct ComposeView: View {
    let draft: PlimailKit.Draft

    var body: some View { EmptyState(text: draft.subject) }
}
