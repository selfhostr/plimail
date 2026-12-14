import PlimailKit
import PlimailWidgetData
import SwiftUI

/// docs/design/mobile/Settings.dc.html: the user and their server, the mail accounts, the signatures, the
/// notifications, the appearance, the lock, the signed-in devices, the PGP keys and signing out.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    @State private var assistant = AIAvailability.shared
    @State private var sessions: [DeviceSession]?
    @State private var sessionsFailed = false
    @State private var confirmingSignOut = false
    @State private var connectingComputer = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 22) {
                    ScreenTitle(text: String(localized: "Réglages"))
                    userCard
                    Card(radius: 16) {
                        NavigationLink {
                            AccountsView()
                        } label: {
                            SettingsRow(symbol: "envelope", title: String(localized: "Comptes mail"), value: "\(store.accounts.count)")
                        }
                        .accessibilityIdentifier("accountsRow")
                        NavigationLink {
                            ContactsView(pushed: true)
                                .toolbar(.hidden, for: .navigationBar)
                        } label: {
                            SettingsRow(symbol: "person.2", title: String(localized: "Contacts"), value: nil)
                        }
                        .accessibilityIdentifier("contactsRow")
                        if assistant.ready {
                            NavigationLink {
                                AIView()
                            } label: {
                                SettingsRow(symbol: "sparkles", title: String(localized: "Assistant"), value: nil)
                            }
                            .accessibilityIdentifier("assistantRow")
                        }
                        NavigationLink {
                            RulesView()
                        } label: {
                            SettingsRow(symbol: "line.3.horizontal.decrease", title: String(localized: "Règles de tri"), value: nil)
                        }
                        .accessibilityIdentifier("rulesRow")
                        NavigationLink {
                            LabelsView()
                        } label: {
                            SettingsRow(symbol: "tag", title: String(localized: "Étiquettes"), value: nil)
                        }
                        .accessibilityIdentifier("labelsRow")
                        NavigationLink {
                            AutoReplyView()
                        } label: {
                            SettingsRow(symbol: "moon.zzz", title: String(localized: "Répondeur d'absence"), value: nil)
                        }
                        .accessibilityIdentifier("autoReplyRow")
                        NavigationLink {
                            SignaturesView()
                        } label: {
                            SettingsRow(symbol: "signature", title: String(localized: "Signatures"), value: nil)
                        }
                        .accessibilityIdentifier("signaturesRow")
                        NavigationLink {
                            NotificationsView()
                        } label: {
                            SettingsRow(symbol: "bell", title: String(localized: "Notifications"), value: nil)
                        }
                        .accessibilityIdentifier("notificationsRow")
                        NavigationLink {
                            AppearanceView()
                        } label: {
                            SettingsRow(symbol: "moon", title: String(localized: "Apparence"), value: appearance.title)
                        }
                        .accessibilityIdentifier("appearanceRow")
                    }
                    Card(radius: 16) {
                        NavigationLink {
                            LockSettingsView()
                        } label: {
                            SettingsRow(symbol: "lock", title: String(localized: "Verrouillage"), value: nil)
                        }
                        .accessibilityIdentifier("lockRow")
                        Button {
                            connectingComputer = true
                        } label: {
                            SettingsRow(
                                symbol: "qrcode.viewfinder", title: String(localized: "Connecter un ordinateur"), value: nil)
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("connectComputerRow")
                        NavigationLink {
                            DevicesView(sessions: sessions, failed: sessionsFailed)
                        } label: {
                            SettingsRow(
                                symbol: "iphone", title: String(localized: "Appareils connectés"),
                                value: sessions.map { "\($0.count)" })
                        }
                        .accessibilityIdentifier("devicesRow")
                        NavigationLink {
                            PGPKeysView()
                        } label: {
                            SettingsRow(symbol: "key", title: String(localized: "Clés PGP"), value: nil)
                        }
                        .accessibilityIdentifier("pgpRow")
                    }
                    Button {
                        confirmingSignOut = true
                    } label: {
                        Text("Se déconnecter")
                            .plimailFont(16, weight: .medium)
                            .foregroundStyle(Color.warningInk)
                            .frame(maxWidth: .infinity, minHeight: 50)
                            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("signOutButton")
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .background(Color.canvas.ignoresSafeArea())
            .toolbar(.hidden, for: .navigationBar)
            .navigationTitle("Réglages")
        }
        .tint(Color.ink)
        .task { await load() }
        .fullScreenCover(isPresented: $connectingComputer) {
            ConnectComputerFlow(server: store.client.serverURL)
        }
        .confirmationDialog("Se déconnecter de Plimail ?", isPresented: $confirmingSignOut, titleVisibility: .visible) {
            Button("Se déconnecter", role: .destructive) { Task { await model.signOut() } }
        }
    }

    private var userCard: some View {
        HStack(spacing: 14) {
            InitialAvatar(initial: String(store.user.name.prefix(1)).uppercased(), size: 48, background: .lineStrong)
            VStack(alignment: .leading, spacing: 2) {
                Text(store.user.name).plimailFont(16, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                Text(serverLine).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1).truncationMode(.middle)
            }
            Spacer()
        }
        .padding(14)
        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
        .overlay(RoundedRectangle(cornerRadius: 16).stroke(Color.line, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /// "mail.example.org · 4 comptes".
    private var serverLine: String {
        let host = store.client.serverURL.host() ?? store.client.serverURL.absoluteString
        let count = store.accounts.count
        return "\(host) · " + (count == 1 ? String(localized: "1 compte") : String(localized: "\(count) comptes"))
    }

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            sessions = sample.sessions
            return
        }
        // The accounts keep what this phone has when the server does not answer; the devices are read anyway.
        if store.accounts.isEmpty { try? await store.loadAccounts() }
        do {
            sessions = try await store.client.sessions()
            sessionsFailed = false
        } catch {
            sessionsFailed = model.failure(error) != nil
        }
    }
}

/// "Connecter un ordinateur": scan the QR of a browser's sign-in page, then approve or refuse it.
private struct ConnectComputerFlow: View {
    let server: URL
    @State private var requestId: String?

    var body: some View {
        if let requestId {
            ApproveView(requestId: requestId)
        } else {
            ScanView(purpose: .login(server: server)) { payload in
                if case .login(_, let id) = payload { requestId = id }
            }
        }
    }
}

/// A row of the settings: its icon on a tile of its colour, title, value, chevron.
struct SettingsRow: View {
    let symbol: String
    let title: String
    let value: String?

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .plimailFont(15, weight: .semibold)
                .symbolRenderingMode(.monochrome)
                .foregroundStyle(Color.ink)
                .frame(width: 30, height: 30)
                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 8))
                .accessibilityHidden(true)
            Text(title).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 8)
            if let value {
                Text(value).plimailFont(14).foregroundStyle(Color.ink2).lineLimit(1).truncationMode(.tail)
            }
            Image(systemName: "chevron.right").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink3)
                .fixedSize()
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 52)
        .contentShape(Rectangle())
        .overlay(alignment: .bottom) { RowDivider() }
        .accessibilityElement(children: .combine)
    }
}

/// Système, Sombre or Clair, kept on this device; the clock, kept in the account as on the web.
private struct AppearanceView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Card {
                    ForEach(Appearance.allCases) { option in
                        choice(option.title, detail: nil, selected: option == appearance) { appearance = option }
                    }
                }
                Text("Format de l'heure").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
                    .padding(.top, 10)
                    .padding(.horizontal, 4)
                    .accessibilityAddTraits(.isHeader)
                Card {
                    ForEach(TimeFormat.allCases) { format in
                        choice(
                            Self.title(format), detail: format.time(Self.example),
                            selected: format == store.preferences.timeFormat
                        ) {
                            Task { await save(format) }
                        }
                        .accessibilityIdentifier("timeFormat-\(format.rawValue)")
                    }
                }
                if let failure { ErrorText(message: failure) }
            }
            .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Apparence")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
    }

    /// 14:30 today: what each clock makes of it.
    private static var example: Date {
        Calendar.current.date(bySettingHour: 14, minute: 30, second: 0, of: .now) ?? .now
    }

    private static func title(_ format: TimeFormat) -> String {
        switch format {
        case .auto: String(localized: "Automatique")
        case .twentyFourHour: String(localized: "24 heures")
        case .twelveHour: String(localized: "12 heures")
        }
    }

    private func choice(
        _ title: String, detail: String?, selected: Bool, action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            HStack {
                Text(title).plimailFont(16).foregroundStyle(Color.ink)
                Spacer()
                if let detail {
                    Text(detail).plimailFont(14, digits: true).foregroundStyle(Color.ink3)
                }
                if selected {
                    Image(systemName: "checkmark").plimailFont(15, weight: .semibold)
                        .foregroundStyle(Color.info)
                }
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .overlay(alignment: .bottom) { RowDivider() }
    }

    private func save(_ format: TimeFormat) async {
        do {
            try await store.setTimeFormat(format)
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }
}

/// The browsers and devices signed in to the account.
private struct DevicesView: View {
    let sessions: [DeviceSession]?
    var failed = false

    var body: some View {
        ScrollView {
            if let sessions {
                Card {
                    ForEach(sessions) { session in
                        HStack(spacing: 12) {
                            Image(systemName: session.label.contains("iPhone") || session.label.contains("Android")
                                ? "iphone" : "laptopcomputer")
                                .plimailFont(18)
                                .foregroundStyle(Color.ink2)
                                .frame(width: 28)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(session.label).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                                Text(detail(session)).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                            }
                            Spacer()
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 10)
                        .overlay(alignment: .bottom) { RowDivider() }
                    }
                }
                .padding(16)
                Text("Déconnectez un appareil dans Plimail sur ordinateur : Réglages › Sécurité.")
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                    .padding(.horizontal, 20)
            } else if failed {
                EmptyState(text: String(localized: "Impossible de charger les appareils connectés."))
                    .frame(maxWidth: .infinity)
            } else {
                ProgressView().tint(Color.ink2).padding(40)
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Appareils connectés")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
    }

    private func detail(_ session: DeviceSession) -> String {
        if session.isCurrent { return String(localized: "Cet appareil") }
        guard let seen = session.lastSeen else { return session.ip ?? "" }
        let when = String(localized: "Vu \(seen.formatted(.relative(presentation: .named)))")
        return [when, session.ip].compactMap { $0 }.joined(separator: " · ")
    }
}

#Preview("Réglages") {
    SettingsView().previewEnvironment()
}
