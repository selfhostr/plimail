import PlimailKit
import SwiftUI

/// Réglages › Sécurité › Adresse de secours: the address, the one waiting for its link, and what can be done with them. The
/// rules and the words are the web's (RecoveryGroup.tsx); the password is asked for every change but the cancelling of a
/// pending one.
struct RecoveryEmailView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var address: RecoveryEmail?
    @State private var failure: String?
    @State private var said: String?
    @State private var asking: RecoveryEmailForm.Purpose?
    @State private var cancelling = false

    private typealias Words = RecoveryEmailText

    var body: some View {
        SettingsPage(title: Words.title.text) {
            if let address {
                Card {
                    line(Words.current.text, address.active ?? Words.none.text, id: "recoveryActive")
                    if let pending = address.pending {
                        line(Words.pendingLabel.text, Words.pending(pending).text, id: "recoveryPending")
                    }
                }
                Card {
                    if address.pending != nil {
                        action(Words.resend.text, "paperplane", id: "recoveryResend") { asking = .resend(address.pending ?? "") }
                        action(Words.cancelPending.text, "xmark", id: "recoveryCancel") { Task { await cancel(address) } }
                            .disabled(cancelling)
                    }
                    if address.active == nil {
                        action(Words.add.text, "plus", id: "recoveryAdd") { asking = .add }
                    } else {
                        action(Words.change.text, "pencil", id: "recoveryChange") { asking = .change }
                        action(Words.remove.text, "trash", id: "recoveryRemove", color: .warningInk) { asking = .remove }
                    }
                }
            } else if failure == nil {
                ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(40)
            }
            if let said { Footnote(text: said).accessibilityIdentifier("recoverySaid") }
            ErrorText(message: failure)
        }
        // Read again when the user comes back from the mail with the link.
        .task(id: scenePhase) { if scenePhase == .active { await load() } }
        .sheet(item: $asking) { purpose in
            RecoveryEmailForm(purpose: purpose, active: address?.active) { sentence in
                said = sentence
                Task { await load() }
            }
        }
    }

    private func line(_ label: String, _ value: String, id: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).plimailFont(13).foregroundStyle(Color.ink2)
            Text(value).plimailFont(16).foregroundStyle(Color.ink).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(id)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func action(
        _ title: String, _ symbol: String, id: String, color: Color = .ink, _ run: @escaping () -> Void
    ) -> some View {
        Button(action: run) {
            HStack(spacing: 12) {
                Image(systemName: symbol).plimailFont(17).frame(width: 20).accessibilityHidden(true)
                Text(title).plimailFont(15)
                Spacer(minLength: 0)
            }
            .foregroundStyle(color)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
            .overlay(alignment: .bottom) { RowDivider() }
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
    }

    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            address = RecoveryEmail()
            return
        }
        do {
            // A server without the route has no row that leads here.
            let read = try await store.client.recoveryEmail() ?? RecoveryEmail()
            // The link was opened: « Lien envoyé » is over.
            if let waited = address?.pending, read.active == waited { said = nil }
            address = read
            failure = nil
        } catch {
            // What is on screen stays: only a first reading that failed is said.
            if model.failure(error) != nil, address == nil { failure = Words.loadError.text }
        }
    }

    /// Giving the address already in force again drops the change waiting for its link: no password.
    private func cancel(_ address: RecoveryEmail) async {
        let store = self.store
        let model = self.model
        cancelling = true
        defer { cancelling = false }
        do {
            try await store.client.updateRecoveryEmail(address.active)
            // At once, not after the next reading: the buttons move only once.
            self.address?.pending = nil
            said = Words.cancelled.text
            failure = nil
            await load()
        } catch {
            said = nil
            failure = (error as? RecoveryEmailError)?.text.text ?? model.failure(error)
        }
    }
}

/// The address and the password, or the password alone to remove it.
struct RecoveryEmailForm: View {
    enum Purpose: Identifiable, Hashable {
        case add, change, remove
        /// The address waiting for its link: another link goes to it.
        case resend(String)

        var id: Self { self }
    }

    let purpose: Purpose
    let active: String?
    /// What the page says once it is done.
    let done: (String) -> Void
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var password = ""
    @State private var failure: String?
    @State private var working = false
    @FocusState private var focus: Field?

    private enum Field { case email, password }
    private typealias Words = RecoveryEmailText

    private var typed: String { email.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
    private var isActive: Bool { !typed.isEmpty && typed == active }

    private var title: String {
        switch purpose {
        case .add: Words.addTitle.text
        case .change: Words.changeTitle.text
        case .resend: Words.resendTitle.text
        case .remove: Words.removeTitle.text
        }
    }

    private var canSend: Bool {
        guard !working, !password.isEmpty else { return false }
        return purpose == .remove || RecoveryEmail.looksLikeAddress(typed) && !isActive
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(purpose == .remove ? Words.removeBody.text : Words.explanation.text)
                        .plimailFont(15)
                        .foregroundStyle(Color.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if purpose != .remove {
                        FieldBox(label: LocalizedStringKey(Words.email.text)) {
                            TextField("", text: $email)
                                .keyboardType(.emailAddress)
                                .textContentType(.emailAddress)
                                .textInputAutocapitalization(.never)
                                .autocorrectionDisabled()
                                .submitLabel(.next)
                                .focused($focus, equals: .email)
                                .onSubmit { focus = .password }
                                .accessibilityIdentifier("recoveryEmailField")
                        }
                        if isActive {
                            ErrorText(message: Words.sameAsCurrent.text)
                        } else if store.ownAddresses.contains(typed) {
                            Text(Words.ownMailbox.text).plimailFont(14).foregroundStyle(Color.advisory)
                                .accessibilityIdentifier("recoveryOwnMailbox")
                        }
                    }
                    FieldBox(label: LocalizedStringKey(Words.password.text)) {
                        SecureField("", text: $password)
                            .textContentType(.password)
                            .submitLabel(.go)
                            .focused($focus, equals: .password)
                            .onSubmit { Task { await send() } }
                            .accessibilityIdentifier("recoveryPasswordField")
                    }
                    ErrorText(message: failure)
                    Button { Task { await send() } } label: {
                        if working { ProgressView().tint(Color.onPrimary) } else {
                            Text(purpose == .remove ? Words.removeConfirm.text : Words.submit.text)
                        }
                    }
                    .buttonStyle(PrimaryButtonStyle())
                    .disabled(!canSend)
                    .accessibilityIdentifier("recoverySubmit")
                }
                .padding(16)
            }
            .background(Color.canvas.ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { close() } }
            }
        }
        .presentationBackground(Color.canvas)
        .interactiveDismissDisabled(working)
        .hiddenInAppSwitcher()
        .onAppear {
            if case .resend(let pending) = purpose { email = pending }
            focus = purpose == .add || purpose == .change ? .email : .password
        }
    }

    /// The fields are emptied first: iOS would otherwise offer to keep the recovery address and the account's password as one
    /// sign-in, over the page.
    private func close() {
        email = ""
        password = ""
        DispatchQueue.main.async { dismiss() }
    }

    private func send() async {
        guard canSend else { return }
        let store = self.store
        let model = self.model
        let next = purpose == .remove ? nil : typed
        working = true
        defer { working = false }
        do {
            try await store.client.updateRecoveryEmail(next, password: password)
            done(next.map { Words.sent($0).text } ?? Words.removed.text)
            close()
        } catch {
            let refusal = error as? RecoveryEmailError
            if refusal == .wrongPassword { password = "" }
            failure = refusal?.text.text ?? model.failure(error)
        }
    }
}

#Preview("Adresse de secours") {
    NavigationStack { RecoveryEmailView() }.previewEnvironment()
}
