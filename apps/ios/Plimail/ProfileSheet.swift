import PhotosUI
import PlimailKit
import SwiftUI

/// The round button at the left of every tab's title row (Courrier, Agenda, Messagerie): the initial, with the status
/// dot; in Messagerie only, the user's chat photo. It opens the profile sheet, from which Réglages is reached.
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

/// The profile sheet opened by the avatar: the card (photo, name, status, do-not-disturb), then Réglages and the version.
/// Contacts is reached from Courrier's header, not from here.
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
                            HStack(spacing: 14) {
                                Image(systemName: "gearshape")
                                    .font(.system(size: 20))
                                    .foregroundStyle(Color.ink)
                                    .frame(width: 24)
                                    .accessibilityHidden(true)
                                Text("Réglages").plimailFont(17, weight: .semibold).foregroundStyle(Color.ink)
                                Spacer(minLength: 8)
                                Image(systemName: "chevron.right").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
                            }
                            .padding(.horizontal, 16)
                            .frame(minHeight: 56)
                            .contentShape(Rectangle())
                            .accessibilityElement(children: .combine)
                        }
                        .accessibilityIdentifier("settingsButton")
                    }
                    Text(Self.versionLine)
                        .plimailFont(13)
                        .foregroundStyle(Color.ink3)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 4)
                        .accessibilityIdentifier("appVersion")
                    // The animated emoji of the chat (CC BY 4.0): the author, the licence, the source and the changes.
                    VStack(spacing: 2) {
                        Text(EmojiAnimation.notice)
                        HStack(spacing: 12) {
                            if let licence = URL(string: EmojiAnimation.licenceURL) { Link("Licence", destination: licence) }
                            if let source = URL(string: EmojiAnimation.sourceURL) { Link("Source", destination: source) }
                        }
                    }
                    .plimailFont(12)
                    .foregroundStyle(Color.ink3)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: .infinity)
                    .accessibilityIdentifier("emojiNotice")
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

/// One compact card: the photo and the display name on one row, then the status (a menu) and the do-not-disturb during
/// one's events. The photo, the status and the toggle exist only for a member of an organisation (the chat's).
struct ProfileCard: View {
    var fromChat = false
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var failure: String?
    @State private var picking = false
    @State private var choosing = false
    @State private var item: PhotosPickerItem?
    @State private var busy = false
    @State private var choosingDecoration = false
    @State private var name = ""
    @FocusState private var nameFocused: Bool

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

    /// The choice in force: nil is automatic (also while the settings are not read yet).
    private var chosen: ChatPresenceStatus? { chat.myPresence?.status }

    var body: some View {
        let hasPhoto = chat.photoPath(of: userId) != nil
        VStack(alignment: .leading, spacing: 12) {
            Card {
                HStack(spacing: 12) {
                    Button {
                        if inOrganisation && fromChat { choosing = true }
                    } label: {
                        ZStack(alignment: .bottomLeading) {
                            ChatPerson(initial: ProfileIdentity.initial(store), userId: userId, size: 48, showsStatus: inOrganisation, fallbackOnline: true, showsPhoto: fromChat)
                            if inOrganisation && fromChat {
                                Image(systemName: "camera.fill")
                                    .font(.system(size: 8, weight: .semibold))  // fixed: the badge does not grow with the text
                                    .foregroundStyle(Color.canvas)
                                    .frame(width: 18, height: 18)
                                    .background(Color.ink, in: Circle())
                                    .overlay(Circle().stroke(Color.surfaceRaised, lineWidth: 1.5))
                                    .offset(x: -3, y: 3)
                            }
                        }
                        .frame(width: 52, height: 52)
                        .overlay { if busy { ProgressView().tint(Color.ink2) } }
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!inOrganisation || !fromChat)
                    .accessibilityLabel(fromChat ? String(localized: "Photo de profil") : String(localized: "Avatar"))
                    .accessibilityIdentifier(fromChat ? "chatPhotoButton" : "profileAvatar")
                    nameField
                }
                .padding(.vertical, 10)
                .padding(.horizontal, 14)
                if inOrganisation {
                    RowDivider()
                    statusRow
                    if fromChat, !chat.decorationChoices.isEmpty {
                        RowDivider()
                        decorationRow
                    }
                    RowDivider()
                    Toggle(
                        "Ne pas déranger pendant mes événements",
                        isOn: Binding(
                            get: { chat.myPresence?.calendarDnd ?? true },
                            set: { value in Task { await setCalendarDnd(value) } })
                    )
                    .plimailFont(16)
                    .tint(Color.info)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 6)
                    .frame(minHeight: 52)
                    .accessibilityIdentifier("chatCalendarDnd")
                }
            }
            if let failure { ErrorText(message: failure) }
        }
        .task { if inOrganisation { await chat.loadMyPresence() } }
        .onAppear {
            name = store.user.displayName ?? ""
        }
        .photosPicker(isPresented: $picking, selection: $item, matching: .images)
        .sheet(isPresented: $choosingDecoration) { DecorationPickerSheet() }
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

    /// "Statut", the current choice and a chevron; the five choices open as the app's own menu.
    private var statusRow: some View {
        let current = Self.choices.first { $0.0 == chosen }?.1 ?? ""
        return ThemedMenu(actions: {
            Self.choices.map { choice in
                var action = MenuAction(
                    title: choice.1, checked: choice.0 == chosen, identifier: "status-\(choice.0?.rawValue ?? "auto")"
                ) { Task { await set(choice.0) } }
                if let status = choice.0, let color = PresenceDot.color(status) { action.dot = color } else { action.symbol = "circle" }
                return action
            }
        }) {
            HStack(spacing: 8) {
                Text("Statut").plimailFont(16).foregroundStyle(Color.ink)
                Spacer(minLength: 8)
                if let status = chosen, let color = PresenceDot.color(status) {
                    Circle().fill(color).frame(width: 10, height: 10)
                } else {
                    Circle().stroke(Color.ink3, lineWidth: 1.5).frame(width: 10, height: 10)
                }
                Text(current).plimailFont(15).foregroundStyle(Color.ink2).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").plimailFont(11, weight: .semibold).foregroundStyle(Color.ink2)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(String(localized: "Statut"))
        .accessibilityValue(current)
        .accessibilityIdentifier("profileStatusRow")
    }

    /// "Décoration", the one worn (or none) and a chevron: opens the choice. Only where the server has decorations.
    private var decorationRow: some View {
        let current = chat.myDecoration.map(DecorationNames.name) ?? String(localized: "Aucune")
        return Button {
            choosingDecoration = true
        } label: {
            HStack(spacing: 8) {
                Text("Décoration").plimailFont(16).foregroundStyle(Color.ink)
                Spacer(minLength: 8)
                Text(current).plimailFont(15).foregroundStyle(Color.ink2).lineLimit(1)
                Image(systemName: "chevron.right").plimailFont(13, weight: .semibold).foregroundStyle(Color.ink2)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(String(localized: "Décoration"))
        .accessibilityValue(current)
        .accessibilityIdentifier("profileDecorationRow")
    }

    /// The name the others read, beside the photo; empty falls back to the username.
    private var nameField: some View {
        TextField("", text: $name, prompt: Text(store.user.username).foregroundStyle(Color.ink3))
            .plimailFont(17, weight: .semibold)
            .foregroundStyle(Color.ink)
            .multilineTextAlignment(.leading)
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
