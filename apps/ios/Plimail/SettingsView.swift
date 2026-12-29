import PlimailKit
import PlimailWidgetData
import SwiftUI

/// ios-mockups/Reglages.png: groups of rows on the raised surface (Comptes, Courrier, Appareil), each with its small
/// heading. Pushed from the profile sheet (the avatar of the tabs), whose Réglages row is the only way in.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @AppStorage(Appearance.key) private var appearance = Appearance.system
    @State private var sessions: [DeviceSession]?
    @State private var sessionsFailed = false
    @State private var details: [AccountDetails] = []
    @State private var confirmingSignOut = false
    @State private var connectingComputer = false
    @State private var groupingFailure: String?
    @State private var recovery: Recovery = .unread

    /// The recovery address beside its row; no row on a server without one.
    private enum Recovery: Equatable {
        case unread, absent
        case known(RecoveryEmail)

        var value: String? {
            guard case .known(let address) = self else { return nil }
            if address.pending != nil { return RecoveryEmailText.pendingShort.text }
            return address.active == nil ? RecoveryEmailText.noneShort.text : nil
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                group(String(localized: "Comptes")) {
                    ForEach(store.accounts) { account in
                        if let detail = details.first(where: { $0.id == account.id }) {
                            NavigationLink {
                                AccountFormView(account: detail) { await reloadAccounts() }
                            } label: {
                                SettingsRow(symbol: "envelope", title: account.email, value: nil, alert: account.hasError)
                            }
                            .accessibilityIdentifier("account-\(account.initials)")
                        } else {
                            SettingsRow(symbol: "envelope", title: account.email, value: nil, alert: account.hasError)
                        }
                    }
                    NavigationLink {
                        AccountSignInFlow(account: nil) { await reloadAccounts() }
                    } label: {
                        SettingsRow(symbol: "plus", title: String(localized: "Ajouter un compte"), value: nil)
                    }
                    .accessibilityIdentifier("addAccountRow")
                }
                group(String(localized: "Courrier")) {
                    NavigationLink { SignaturesView() } label: {
                        SettingsRow(symbol: "signature", title: String(localized: "Signatures"), value: nil)
                    }
                    .accessibilityIdentifier("signaturesRow")
                    NavigationLink { RulesView() } label: {
                        SettingsRow(symbol: "line.3.horizontal.decrease", title: String(localized: "Règles de tri"), value: nil)
                    }
                    .accessibilityIdentifier("rulesRow")
                    NavigationLink { LabelsView() } label: {
                        SettingsRow(symbol: "tag", title: String(localized: "Étiquettes"), value: nil)
                    }
                    .accessibilityIdentifier("labelsRow")
                    NavigationLink { AutoReplyView() } label: {
                        SettingsRow(symbol: "moon.zzz", title: String(localized: "Répondeur d'absence"), value: nil)
                    }
                    .accessibilityIdentifier("autoReplyRow")
                    if store.promotions != nil {
                        NavigationLink { PromotionsSettingsView() } label: {
                            SettingsRow(symbol: "megaphone", title: String(localized: "Promotions"), value: nil)
                        }
                        .accessibilityIdentifier("promotionsRow")
                    }
                    groupingRow
                }
                group(String(localized: "Agenda")) {
                    NavigationLink { WorkingHoursView() } label: {
                        SettingsRow(
                            symbol: "clock", title: String(localized: "Heures de travail"),
                            value: Self.hours(store.preferences.workingHours))
                    }
                    .accessibilityIdentifier("workingHoursRow")
                    NavigationLink { DefaultReminderView() } label: {
                        SettingsRow(
                            symbol: "bell.badge", title: String(localized: "Rappel par défaut"),
                            value: MailPreferences.eventReminderLabel(store.preferences.eventReminderMinutes))
                    }
                    .accessibilityIdentifier("defaultReminderRow")
                }
                if PhoneContacts.keeper.isOffered {
                    group(String(localized: "Contacts")) { PhoneContactsRows() }
                }
                group(String(localized: "Appareil")) {
                    NavigationLink { NotificationsView() } label: {
                        SettingsRow(symbol: "bell", title: String(localized: "Notifications"), value: nil)
                    }
                    .accessibilityIdentifier("notificationsRow")
                    NavigationLink { AppearanceView() } label: {
                        SettingsRow(symbol: "moon", title: String(localized: "Apparence"), value: appearance.title)
                    }
                    .accessibilityIdentifier("appearanceRow")
                    NavigationLink { LockSettingsView() } label: {
                        SettingsRow(symbol: "lock", title: String(localized: "Verrouillage"), value: nil)
                    }
                    .accessibilityIdentifier("lockRow")
                    Button {
                        connectingComputer = true
                    } label: {
                        SettingsRow(symbol: "qrcode.viewfinder", title: String(localized: "Connecter un ordinateur"), value: nil)
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("connectComputerRow")
                    NavigationLink {
                        DevicesView(sessions: sessions, failed: sessionsFailed)
                    } label: {
                        SettingsRow(
                            symbol: "iphone", title: String(localized: "Appareils connectés"), value: sessions.map { "\($0.count)" })
                    }
                    .accessibilityIdentifier("devicesRow")
                    NavigationLink { PGPKeysView() } label: {
                        SettingsRow(symbol: "key", title: String(localized: "Clés PGP"), value: nil)
                    }
                    .accessibilityIdentifier("pgpRow")
                }
                if recovery != .absent {
                    group(RecoveryEmailText.security.text) {
                        NavigationLink { RecoveryEmailView() } label: {
                            SettingsRow(symbol: "lifepreserver", title: RecoveryEmailText.title.text, value: recovery.value)
                        }
                        .accessibilityIdentifier("recoveryRow")
                    }
                }
                Button {
                    confirmingSignOut = true
                } label: {
                    Text("Se déconnecter")
                        .plimailFont(15, weight: .medium)
                        .foregroundStyle(Color.warningInk)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
                        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.line, lineWidth: 1))
                }
                .buttonStyle(.plain)
                .padding(.horizontal, 16)
                .accessibilityIdentifier("signOutButton")
                Text(serverLine)
                    .plimailFont(13)
                    .foregroundStyle(Color.ink2)
                    .frame(maxWidth: .infinity)
                    .padding(.top, 14)
                    .padding(.bottom, 24)
            }
            .padding(.top, 8)
        }
        .background(Color.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .top, spacing: 0) {
            HStack(spacing: 0) {
                IconButton(symbol: "chevron.left", label: String(localized: "Retour")) { dismiss() }
                    .accessibilityIdentifier("backButton")
                Text("Réglages")
                    .plimailFont(22, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .padding(.leading, 4)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)
            .background(Color.canvas)
        }
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden()
        .tint(Color.ink)
        .task { await load() }
        .task { await store.loadPromotions() }
        .fullScreenCover(isPresented: $connectingComputer) {
            ConnectComputerFlow(server: store.client.serverURL)
        }
        .themedConfirmation(String(localized: "Se déconnecter de Plimail ?"), isPresented: $confirmingSignOut) {
            [MenuAction(title: String(localized: "Se déconnecter"), role: .destructive, identifier: "confirmSignOut") {
                Task { await model.signOut() }
            }]
        }
    }

    /// A small heading over a rounded box of rows.
    private func group<Rows: View>(_ title: String, @ViewBuilder _ rows: () -> Rows) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(title)
                .plimailFont(13, weight: .medium)
                .foregroundStyle(Color.ink2)
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
                .accessibilityAddTraits(.isHeader)
            Card { VStack(spacing: 0) { rows() }.padding(.bottom, -1) }
                .padding(.horizontal, 16)
        }
        .padding(.bottom, 24)
    }

    /// « Garder les conversations ensemble »: on by default (a frame per conversation, one row per mail), kept in the
    /// account and shared with the web. Off, one mail per row. Not tappable before the preferences are read: the
    /// toggle would show the default, not what the account says.
    private var groupingRow: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                Image(systemName: "rectangle.stack")
                    .plimailFont(17)
                    .symbolRenderingMode(.monochrome)
                    .foregroundStyle(Color.ink2)
                    .frame(width: 20)
                    .accessibilityHidden(true)
                Text("Garder les conversations ensemble").plimailFont(15).foregroundStyle(Color.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Toggle("Garder les conversations ensemble", isOn: groupBinding)
                    .labelsHidden()
                    .tint(Color.info)
                    .disabled(!store.preferencesLoaded)
                    .accessibilityIdentifier("keepConversationsToggle")
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .frame(minHeight: 48)
            .overlay(alignment: .bottom) { RowDivider() }
            if let groupingFailure { ErrorText(message: groupingFailure).padding(.horizontal, 14).padding(.vertical, 6) }
        }
    }

    private var groupBinding: Binding<Bool> {
        Binding(
            get: { store.preferences.keepConversationsTogether },
            set: { grouped in
                Task {
                    do {
                        try await store.setKeepConversationsTogether(grouped)
                        groupingFailure = nil
                    } catch {
                        groupingFailure = model.failure(error)
                    }
                }
            })
    }

    /// "8:00 – 18:00".
    static func hours(_ hours: WorkingHours) -> String {
        "\(hour(hours.start)) – \(hour(hours.end))"
    }

    static func hour(_ value: Int) -> String { String(format: "%02d:00", value) }

    /// "mail.example.org · 4 comptes".
    private var serverLine: String {
        let host = store.client.serverURL.host() ?? store.client.serverURL.absoluteString
        let count = store.accounts.count
        return "\(host) · " + (count == 1 ? String(localized: "1 compte") : String(localized: "\(count) comptes"))
    }

    private func reloadAccounts() async {
        guard store.sample == nil else { return }
        try? await store.loadAccounts()
        if let loaded = try? await store.client.accountDetails() { details = loaded }
        // The address books of an account come and go with it.
        model.refreshPhoneContacts(force: true)
    }

    /// Not `try?`: it would take a server without the route for one that did not answer.
    private func loadRecovery() async {
        do {
            recovery = try await store.client.recoveryEmail().map(Recovery.known) ?? .absent
        } catch {}
    }

    private func load() async {
        let store = self.store
        let model = self.model
        if let sample = store.sample {
            sessions = sample.sessions
            return
        }
        await loadRecovery()
        // The accounts keep what this phone has when the server does not answer; the devices are read anyway.
        if store.accounts.isEmpty { try? await store.loadAccounts() }
        if let loaded = try? await store.client.accountDetails() { details = loaded }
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

/// A row of the settings: its icon, title, value, chevron. 48 pt, the glyph and the line as in the mockup.
struct SettingsRow: View {
    let symbol: String
    let title: String
    let value: String?
    /// The warning dot of an account whose last sync failed, as in the mailboxes.
    var alert = false

    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol)
                .plimailFont(17)
                .symbolRenderingMode(.monochrome)
                .foregroundStyle(Color.ink2)
                .frame(width: 20)
                .accessibilityHidden(true)
            Text(title).plimailFont(15).foregroundStyle(Color.ink).lineLimit(1).truncationMode(.tail)
            Spacer(minLength: 8)
            if let value {
                Text(value).plimailFont(15).foregroundStyle(Color.ink2).lineLimit(1).truncationMode(.tail)
            }
            if alert {
                Circle().fill(Color.warning).frame(width: 8, height: 8)
                    .accessibilityLabel("Erreur de connexion")
            }
            Image(systemName: "chevron.right").plimailFont(12, weight: .semibold).foregroundStyle(Color.ink2)
                .fixedSize()
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 48)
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

/// Réglages › Agenda › Heures de travail: the hours the day and week grids leave untinted. Début and Fin hold each
/// other in: the start is at least one hour before the end. Saturday and Sunday are never worked.
private struct WorkingHoursView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var failure: String?

    private var hours: WorkingHours { store.preferences.workingHours }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Card {
                    pickerRow(
                        String(localized: "Début"), selected: hours.start, choices: hours.startChoices,
                        identifier: "workingHoursStart"
                    ) { try await store.setWorkingHours(WorkingHours(start: $0, end: hours.end)) }
                    pickerRow(
                        String(localized: "Fin"), selected: hours.end, choices: hours.endChoices,
                        identifier: "workingHoursEnd"
                    ) { try await store.setWorkingHours(WorkingHours(start: hours.start, end: $0)) }
                }
                Footnote(
                    text: String(
                        localized: "L'agenda teinte les heures hors travail. Le samedi et le dimanche restent teintés toute la journée."))
                if let failure { ErrorText(message: failure) }
            }
            .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Heures de travail")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
    }

    private func pickerRow(
        _ title: String, selected: Int, choices: ClosedRange<Int>, identifier: String,
        save: @escaping (Int) async throws -> Void
    ) -> some View {
        HStack {
            Text(title).plimailFont(16).foregroundStyle(Color.ink)
            Spacer()
            Picker(title, selection: Binding(get: { selected }, set: { value in
                Task {
                    do {
                        try await save(value)
                        failure = nil
                    } catch {
                        failure = model.failure(error)
                    }
                }
            })) {
                ForEach(Array(choices), id: \.self) { Text(SettingsView.hour($0)).tag($0) }
            }
            .pickerStyle(.menu)
            .tint(Color.info)
            .accessibilityIdentifier(identifier)
            .accessibilityValue(SettingsView.hour(selected))
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 50)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}

/// Réglages › Agenda › Rappel par défaut: the reminder every event gets on top of its own, here and in the pushes of
/// the server. Written at once; back as it was if the server refuses.
private struct DefaultReminderView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var failure: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Card {
                    HStack {
                        Text("Rappel").plimailFont(16).foregroundStyle(Color.ink)
                        Spacer()
                        Picker("Rappel", selection: Binding(
                            get: { store.preferences.eventReminderMinutes },
                            set: { value in
                                Task {
                                    do {
                                        try await store.setEventReminderMinutes(value)
                                        failure = nil
                                    } catch {
                                        failure = model.failure(error)
                                    }
                                }
                            })
                        ) {
                            ForEach(MailPreferences.eventReminderChoices, id: \.self) {
                                Text(MailPreferences.eventReminderLabel($0)).tag($0)
                            }
                        }
                        .pickerStyle(.menu)
                        .tint(Color.info)
                        .accessibilityIdentifier("defaultReminderPicker")
                        .accessibilityValue(MailPreferences.eventReminderLabel(store.preferences.eventReminderMinutes))
                    }
                    .padding(.horizontal, 14)
                    .frame(minHeight: 50)
                }
                Footnote(
                    text: String(
                        localized: "Chaque événement reçoit ce rappel en plus des siens, sur l'iPhone et sur les autres appareils. Un événement sur la journée entière sonne à 9 h."))
                if let failure { ErrorText(message: failure) }
            }
            .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Rappel par défaut")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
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
