import PhotosUI
import PlimailKit
import SwiftUI

/// The round button at the left of every tab's title row (Courrier, Agenda, Messagerie): the initial, with the status
/// dot; in Messagerie only, the user's chat photo. It opens the profile sheet, from which Réglages and Contacts are reached.
struct ProfileAvatarButton: View {
    @Environment(MailStore.self) private var store
    @Environment(ShellChrome.self) private var chrome
    /// The tabs are kept alive under one another: only the one on screen answers to the identifier.
    @Environment(\.shellTabActive) private var tabActive
    /// Only the Messagerie tab shows the chat photo; the others keep the initial.
    var showsPhoto = false

    var body: some View {
        let chat = store.chat
        Button { chrome.showingProfile = true } label: {
            ChatPerson(
                initial: ProfileIdentity.initial(store), userId: chat.userId, size: 32,
                showsStatus: chat.me?.org != nil, fallbackOnline: true, showsPhoto: showsPhoto
            )
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Profil"))
        .accessibilityIdentifier(tabActive ? "profileButton" : "profileButtonHidden")
    }
}

enum ProfileIdentity {
    @MainActor static func initial(_ store: MailStore) -> String {
        let chat = store.chat
        if let member = chat.members.first(where: { $0.id == chat.userId }) { return member.initial }
        let name = store.user.name.trimmingCharacters(in: .whitespaces)
        return name.first.map { String($0).uppercased() } ?? "?"
    }
}

/// What the profile card holds beyond the photo and the name: a custom status (emoji, text, expiry) and a job title,
/// both shown in the chat next to the name (specs/api/chat-profile.md#chatupdateprofile). To add one: list it in
/// `available` and draw it in `ProfileCard.field(_:)`.
enum ProfileField: Hashable {
    case customStatus, jobTitle

    static let available: [ProfileField] = [.customStatus, .jobTitle]
}

/// The profile sheet opened by the avatar: the card (photo, name, status), then Réglages, Contacts and the version.
struct ProfileSheet: View {
    @Environment(\.dismiss) private var dismiss
    /// Opened from the Messagerie tab: the photo shows and can be changed. From another tab it is the initial.
    var fromChat = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ProfileCard(fromChat: fromChat)
                    Card {
                        NavigationLink { SettingsView() } label: {
                            SettingsRow(symbol: "gearshape", title: String(localized: "Réglages"), value: nil)
                        }
                        .accessibilityIdentifier("settingsButton")
                        NavigationLink { ContactsView() } label: {
                            SettingsRow(symbol: "person.2", title: String(localized: "Contacts"), value: nil)
                        }
                        .accessibilityIdentifier("profileContactsRow")
                    }
                    Text(Self.versionLine)
                        .plimailFont(13)
                        .foregroundStyle(Color.ink3)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 4)
                        .accessibilityIdentifier("appVersion")
                }
                .padding(16)
            }
            .background(Color.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .top, spacing: 0) {
                HStack(spacing: 0) {
                    IconButton(symbol: "xmark", label: String(localized: "Fermer")) { dismiss() }
                        .accessibilityIdentifier("profileCloseButton")
                    Text("Profil")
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
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
    }

    static var versionLine: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "0"
        let build = info?["CFBundleVersion"] as? String ?? "0"
        return "Plimail \(version) (\(build))"
    }
}

/// The photo (a tap changes or removes it), the display name, the status shown in the chat and the do-not-disturb
/// during one's events. The photo and the status exist only for a member of an organisation (the chat's).
struct ProfileCard: View {
    var fromChat = false
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var failure: String?
    @State private var picking = false
    @State private var choosing = false
    @State private var item: PhotosPickerItem?
    @State private var busy = false
    @State private var name = ""
    @State private var editingName = false
    @FocusState private var nameFocused: Bool
    @State private var title = ""
    @State private var editingStatus = false
    @FocusState private var titleFocused: Bool

    private var chat: ChatStore { store.chat }
    private var userId: String? { chat.userId }
    private var inOrganisation: Bool { chat.me?.org != nil }

    private static let choices: [(ChatPresenceStatus?, String)] = [
        (nil, String(localized: "Automatique")),
        (.online, String(localized: "En ligne")),
        (.away, String(localized: "Absent")),
        (.dnd, String(localized: "Ne pas déranger")),
        (.offline, String(localized: "Hors ligne")),
    ]

    var body: some View {
        let hasPhoto = chat.photoPath(of: userId) != nil
        VStack(alignment: .leading, spacing: 12) {
            Card {
                VStack(spacing: 12) {
                    Button {
                        if inOrganisation && fromChat { choosing = true }
                    } label: {
                        ZStack(alignment: .bottomLeading) {
                            ChatPerson(initial: ProfileIdentity.initial(store), userId: userId, size: 96, showsStatus: inOrganisation, fallbackOnline: true, showsPhoto: fromChat)
                            if inOrganisation && fromChat {
                                Image(systemName: "camera.fill")
                                    .plimailFont(12, weight: .semibold)
                                    .foregroundStyle(Color.canvas)
                                    .frame(width: 28, height: 28)
                                    .background(Color.ink, in: Circle())
                                    .overlay(Circle().stroke(Color.surfaceRaised, lineWidth: 2))
                                    .offset(x: -4, y: 4)
                            }
                        }
                        .frame(width: 104, height: 104)
                        .overlay { if busy { ProgressView().tint(Color.ink2) } }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!inOrganisation || !fromChat)
                    .accessibilityLabel(fromChat ? String(localized: "Photo de profil") : String(localized: "Avatar"))
                    .accessibilityIdentifier(fromChat ? "chatPhotoButton" : "profileAvatar")
                    nameField
                    if inOrganisation { ForEach(ProfileField.available, id: \.self) { field($0) } }
                }
                .padding(.vertical, 18)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity)
            }
            if inOrganisation {
                if fromChat {
                    Footnote(text: String(localized: "La photo ne s'affiche que dans la messagerie, pour les membres de votre organisation."))
                }
                SectionLabel(text: String(localized: "Statut"), top: 4)
                Card {
                    ForEach(Array(Self.choices.enumerated()), id: \.offset) { _, choice in
                        Button { Task { await set(choice.0) } } label: {
                            HStack(spacing: 12) {
                                if let status = choice.0, let color = PresenceDot.color(status) {
                                    Circle().fill(color).frame(width: 10, height: 10)
                                } else {
                                    Circle().stroke(Color.ink3, lineWidth: 1.5).frame(width: 10, height: 10)
                                }
                                Text(choice.1).plimailFont(16).foregroundStyle(Color.ink)
                                Spacer()
                                if chat.myPresence?.status == choice.0 && chat.myPresence != nil {
                                    Image(systemName: "checkmark").plimailFont(15, weight: .semibold).foregroundStyle(Color.ink)
                                }
                            }
                            .padding(.horizontal, 14)
                            .frame(minHeight: 50)
                            .contentShape(Rectangle())
                            .overlay(alignment: .bottom) { RowDivider() }
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("status-\(choice.0?.rawValue ?? "auto")")
                    }
                }
                Card {
                    Toggle(
                        "Ne pas déranger pendant mes événements",
                        isOn: Binding(
                            get: { chat.myPresence?.calendarDnd ?? true },
                            set: { value in Task { await setCalendarDnd(value) } })
                    )
                    .plimailFont(16)
                    .tint(Color.info)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 56)
                    .accessibilityIdentifier("chatCalendarDnd")
                }
                Footnote(
                    text: String(
                        localized: "Pendant un événement de votre agenda, les autres vous voient en « Ne pas déranger » et ne vous notifient pas. Rien de l'événement n'est montré."))
            }
            if let failure { ErrorText(message: failure) }
        }
        .task { if inOrganisation { await chat.loadMyPresence() } }
        .onAppear {
            name = store.user.displayName ?? ""
            title = chat.jobTitle(of: userId) ?? ""
        }
        .onChange(of: chat.jobTitle(of: userId)) { _, next in
            if !titleFocused { title = next ?? "" }
        }
        .sheet(isPresented: $editingStatus) {
            CustomStatusSheet().environment(store)
        }
        .photosPicker(isPresented: $picking, selection: $item, matching: .images)
        .themedConfirmation(String(localized: "Photo de profil"), isPresented: $choosing) {
            var actions = [
                MenuAction(
                    title: hasPhoto ? String(localized: "Changer la photo") : String(localized: "Choisir une photo"),
                    symbol: "photo", identifier: "chatPhotoPicker"
                ) { picking = true }
            ]
            if hasPhoto {
                actions.append(
                    MenuAction(
                        title: String(localized: "Retirer la photo"), symbol: "trash", role: .destructive,
                        identifier: "chatPhotoRemove"
                    ) { Task { await removePhoto() } })
            }
            return actions
        }
        .onChange(of: item) { _, picked in
            guard let picked else { return }
            Task { await upload(picked) }
        }
    }

    /// The name the others read, under the photo; empty falls back to the username.
    private var nameField: some View {
        TextField("", text: $name, prompt: Text(store.user.username).foregroundStyle(Color.ink3))
            .plimailFont(20, weight: .semibold)
            .foregroundStyle(Color.ink)
            .multilineTextAlignment(.center)
            .textInputAutocapitalization(.words)
            .submitLabel(.done)
            .focused($nameFocused)
            .frame(minHeight: 44)
            .onSubmit { Task { await saveName() } }
            .onChange(of: nameFocused) { _, focused in
                if !focused { Task { await saveName() } }
            }
            .accessibilityLabel(String(localized: "Nom affiché"))
            .accessibilityIdentifier("profileNameField")
    }

    /// Where `ProfileField.available` draws its fields.
    @ViewBuilder private func field(_ field: ProfileField) -> some View {
        switch field {
        case .customStatus: statusField
        case .jobTitle: titleField
        }
    }

    /// The custom status as a line under the name: the emoji and the text (and when it ends), or an invitation to set one.
    private var statusField: some View {
        let status = chat.customStatus(of: userId)
        return Button { editingStatus = true } label: {
            HStack(spacing: 10) {
                Text(status?.emoji ?? "💬").font(.system(size: 18)).opacity(status == nil ? 0.45 : 1)
                VStack(alignment: .leading, spacing: 0) {
                    Text(status.map { $0.text.isEmpty ? String(localized: "Statut") : $0.text } ?? String(localized: "Ajouter un statut"))
                        .plimailFont(15)
                        .foregroundStyle(status == nil ? Color.ink3 : Color.ink)
                        .lineLimit(1)
                    if let end = status?.expiresAt {
                        Text("Jusqu'au \(end.formatted(.dateTime.day().month(.abbreviated).hour().minute()))")
                            .plimailFont(12).foregroundStyle(Color.ink2)
                    }
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").plimailFont(12, weight: .semibold).foregroundStyle(Color.ink3)
            }
            .padding(.horizontal, 14)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Statut personnalisé"))
        .accessibilityValue(status?.line ?? "")
        .accessibilityIdentifier("profileCustomStatus")
    }

    /// The job title, saved when the keyboard goes (at most 60 characters).
    private var titleField: some View {
        TextField("", text: $title, prompt: Text("Fonction").foregroundStyle(Color.ink3))
            .plimailFont(15)
            .foregroundStyle(Color.ink)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
            .submitLabel(.done)
            .focused($titleFocused)
            .onChange(of: title) { _, next in
                if next.count > ChatProfile.jobTitleLimit { title = String(next.prefix(ChatProfile.jobTitleLimit)) }
            }
            .onSubmit { Task { await saveTitle() } }
            .onChange(of: titleFocused) { _, focused in
                if !focused { Task { await saveTitle() } }
            }
            .accessibilityLabel(String(localized: "Fonction"))
            .accessibilityIdentifier("profileJobTitle")
    }

    private func saveTitle() async {
        let trimmed = title.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard trimmed != (chat.jobTitle(of: userId) ?? "") else { return }
        do {
            try await chat.updateProfile(jobTitle: .some(trimmed.isEmpty ? nil : trimmed))
            title = chat.jobTitle(of: userId) ?? ""
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    private func saveName() async {
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != (store.user.displayName ?? "") else { return }
        do {
            if store.sample != nil {
                store.setDisplayName(trimmed.isEmpty ? nil : trimmed)
            } else {
                store.setDisplayName(try await store.client.updateDisplayName(trimmed))
                await chat.loadMembers()
            }
            name = store.user.displayName ?? ""
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    private func set(_ status: ChatPresenceStatus?) async {
        do {
            try await chat.updatePresence(status: .some(status))
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    private func setCalendarDnd(_ on: Bool) async {
        do {
            try await chat.updatePresence(calendarDnd: on)
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }

    /// A photo goes up as a JPEG of at most 1024 pixels (the server keeps 256 and takes at most 5 MB).
    private func upload(_ picked: PhotosPickerItem) async {
        busy = true
        defer {
            busy = false
            item = nil
        }
        guard let data = try? await picked.loadTransferable(type: Data.self), let image = UIImage(data: data) else {
            failure = String(localized: "Impossible de lire cette photo.")
            return
        }
        let longest = max(image.size.width, image.size.height)
        let scale = min(1, 1024 / max(1, longest))
        let target = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let jpeg = UIGraphicsImageRenderer(size: target, format: format).jpegData(withCompressionQuality: 0.85) {
            _ in image.draw(in: CGRect(origin: .zero, size: target))
        }
        do {
            try await chat.setPhoto(jpeg, contentType: "image/jpeg")
            failure = nil
        } catch {
            failure = model.failure(error) ?? String(localized: "Le serveur a refusé la photo.")
        }
    }

    private func removePhoto() async {
        busy = true
        defer { busy = false }
        do {
            try await chat.removePhoto()
            failure = nil
        } catch {
            failure = model.failure(error)
        }
    }
}

// MARK: Custom status

/// The custom status: an emoji, a text of at most 100 characters and when it ends (never, in an hour, today, this week,
/// or at the close of a day). It shows next to the user's name in the chat and goes away by itself once it has ended.
struct CustomStatusSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var emoji = ""
    @State private var text = ""
    @State private var expiry = Expiry.never
    @State private var day = Calendar.current.date(byAdding: .day, value: 1, to: Date()) ?? Date()
    @State private var saving = false
    @State private var failure: String?
    @State private var seeded = false

    enum Expiry: String, CaseIterable, Identifiable {
        case never, hour, today, week, date
        var id: String { rawValue }

        var title: String {
            switch self {
            case .never: String(localized: "Ne pas effacer")
            case .hour: String(localized: "1 heure")
            case .today: String(localized: "Aujourd'hui")
            case .week: String(localized: "Cette semaine")
            case .date: String(localized: "Date…")
            }
        }
    }

    private static let suggestions = ["💬", "🏖️", "🤒", "🍽️", "🚗", "🏠", "📞", "🎧"]

    private var chat: ChatStore { store.chat }
    private var hasStatus: Bool { chat.customStatus(of: chat.userId) != nil }

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Button("Annuler") { dismiss() }
                    .plimailFont(15).foregroundStyle(Color.info).frame(minHeight: 44)
                    .accessibilityIdentifier("customStatusCancel")
                Spacer()
                Text("Statut").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    Task { await save() }
                } label: {
                    if saving { ProgressView().tint(Color.ink2) } else { Text("Enregistrer").plimailFont(15, weight: .semibold) }
                }
                .foregroundStyle(saving ? Color.ink3 : Color.info)
                .frame(minHeight: 44)
                .disabled(saving)
                .accessibilityIdentifier("customStatusSave")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 10) {
                        TextField("", text: $emoji, prompt: Text("🙂").foregroundStyle(Color.ink3))
                            .font(.system(size: 24))
                            .multilineTextAlignment(.center)
                            .frame(width: 56, height: 48)
                            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                            .onChange(of: emoji) { _, next in
                                // One emoji: the last one typed replaces the one before.
                                if next.count > 1, let last = next.last { emoji = String(last) }
                            }
                            .accessibilityLabel(String(localized: "Emoji"))
                            .accessibilityIdentifier("customStatusEmoji")
                        TextField("", text: $text, prompt: Text("Que faites-vous ?").foregroundStyle(Color.ink3))
                            .plimailFont(16)
                            .foregroundStyle(Color.ink)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 48)
                            .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                            .onChange(of: text) { _, next in
                                if next.count > ChatCustomStatus.textLimit { text = String(next.prefix(ChatCustomStatus.textLimit)) }
                            }
                            .accessibilityIdentifier("customStatusText")
                    }
                    ChatFlow(spacing: 8) {
                        ForEach(Self.suggestions, id: \.self) { suggestion in
                            Button { emoji = suggestion } label: {
                                Text(suggestion).font(.system(size: 22))
                                    .frame(width: 44, height: 44)
                                    .background(emoji == suggestion ? Color.selected : Color.clear, in: Circle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(suggestion)
                            .accessibilityIdentifier("statusEmoji-\(suggestion)")
                        }
                    }
                    SectionLabel(text: String(localized: "Effacer après"), top: 4)
                    Card {
                        ForEach(Expiry.allCases) { option in
                            Button { expiry = option } label: {
                                HStack {
                                    Text(option.title).plimailFont(16).foregroundStyle(Color.ink)
                                    Spacer()
                                    if expiry == option { Image(systemName: "checkmark").plimailFont(15, weight: .semibold).foregroundStyle(Color.ink) }
                                }
                                .padding(.horizontal, 14)
                                .frame(minHeight: 48)
                                .contentShape(Rectangle())
                                .overlay(alignment: .bottom) { RowDivider() }
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(expiry == option ? .isSelected : [])
                            .accessibilityIdentifier("expiry-\(option.rawValue)")
                        }
                    }
                    if expiry == .date {
                        DatePicker("", selection: $day, in: Date()..., displayedComponents: .date)
                            .datePickerStyle(.graphical)
                            .labelsHidden()
                            .tint(Color.ink)
                            .accessibilityIdentifier("customStatusDate")
                    }
                    if let failure { ErrorText(message: failure) }
                    if hasStatus {
                        Button { Task { await clear() } } label: {
                            Text("Effacer le statut").plimailFont(16).foregroundStyle(Color.warningInk)
                                .frame(maxWidth: .infinity, minHeight: 48)
                                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                        }
                        .buttonStyle(.plain)
                        .disabled(saving)
                        .accessibilityIdentifier("customStatusClear")
                    }
                }
                .padding(16)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.large])
        .onAppear(perform: seed)
    }

    private func seed() {
        guard !seeded else { return }
        seeded = true
        guard let status = chat.customStatus(of: chat.userId) else { return }
        emoji = status.emoji ?? ""
        text = status.text
        if let end = status.expiresAt {
            expiry = .date
            day = end
        }
    }

    private var chosenExpiry: ChatStatusExpiry {
        switch expiry {
        case .never: .never
        case .hour: .oneHour
        case .today: .today
        case .week: .thisWeek
        case .date: .date(day)
        }
    }

    private func save() async {
        let cleaned = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard !cleaned.isEmpty || !emoji.isEmpty else {
            failure = ChatAPIError(status: 400, code: "chat_status_empty").text
            return
        }
        saving = true
        defer { saving = false }
        do {
            let status = ChatCustomStatus(text: cleaned, emoji: emoji.isEmpty ? nil : emoji, expiresAt: chosenExpiry.end())
            try await chat.updateProfile(customStatus: .some(status))
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }

    private func clear() async {
        saving = true
        defer { saving = false }
        do {
            try await chat.updateProfile(customStatus: .some(nil))
            dismiss()
        } catch {
            failure = model.failure(error)
        }
    }
}
