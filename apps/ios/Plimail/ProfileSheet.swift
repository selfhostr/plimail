import PhotosUI
import PlimailKit
import SwiftUI

/// The round button at the left of every tab's title row (Courrier, Agenda, Messagerie): the user's chat photo, else
/// their initial, with the status dot. It opens the profile sheet, from which Réglages and Contacts are reached.
struct ProfileAvatarButton: View {
    @Environment(MailStore.self) private var store
    @Environment(ShellChrome.self) private var chrome
    /// The tabs are kept alive under one another: only the one on screen answers to the identifier.
    @Environment(\.shellTabActive) private var tabActive

    var body: some View {
        let chat = store.chat
        Button { chrome.showingProfile = true } label: {
            ChatPerson(
                initial: ProfileIdentity.initial(store), userId: chat.userId, size: 32,
                showsStatus: chat.me?.org != nil, fallbackOnline: true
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

/// What the profile card can hold beyond the photo, the name and the status. The server adds a custom status (emoji,
/// text, expiry) and a job title soon; until their contract exists `available` is empty and nothing shows. To add one:
/// list it in `available` and draw it in `ProfileCard.field(_:)`.
enum ProfileField: Hashable {
    case customStatus, jobTitle

    static let available: [ProfileField] = []
}

/// The profile sheet opened by the avatar: the card (photo, name, status), then Réglages, Contacts and the version.
struct ProfileSheet: View {
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    ProfileCard()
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
                        if inOrganisation { choosing = true }
                    } label: {
                        ZStack(alignment: .bottomLeading) {
                            ChatPerson(initial: ProfileIdentity.initial(store), userId: userId, size: 96, showsStatus: inOrganisation, fallbackOnline: true)
                            if inOrganisation {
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
                    .disabled(!inOrganisation)
                    .accessibilityLabel(String(localized: "Photo de profil"))
                    .accessibilityIdentifier("chatPhotoButton")
                    nameField
                    ForEach(ProfileField.available, id: \.self) { field($0) }
                }
                .padding(.vertical, 18)
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity)
            }
            if inOrganisation {
                Footnote(text: String(localized: "La photo ne s'affiche que dans la messagerie, pour les membres de votre organisation."))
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
        .onAppear { name = store.user.displayName ?? "" }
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

    /// Where `ProfileField.available` draws its fields; none is available yet.
    @ViewBuilder private func field(_ field: ProfileField) -> some View {
        switch field {
        case .customStatus: EmptyView()
        case .jobTitle: EmptyView()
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
