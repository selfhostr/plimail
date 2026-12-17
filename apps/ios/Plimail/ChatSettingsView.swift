import PhotosUI
import PlimailKit
import SwiftUI

/// Réglages › Messagerie: the photo the others see in the chat (nowhere else), the status shown and the
/// do-not-disturb during one's events.
struct ChatSettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @State private var failure: String?
    @State private var item: PhotosPickerItem?
    @State private var busy = false

    private var chat: ChatStore { store.chat }
    private var userId: String? { chat.userId }

    private static let choices: [(ChatPresenceStatus?, String)] = [
        (nil, String(localized: "Automatique")),
        (.online, String(localized: "En ligne")),
        (.away, String(localized: "Absent")),
        (.dnd, String(localized: "Ne pas déranger")),
        (.offline, String(localized: "Hors ligne")),
    ]

    var body: some View {
        let hasPhoto = chat.photoPath(of: userId) != nil
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Card {
                    HStack(spacing: 14) {
                        ChatPerson(initial: myInitial, userId: userId, size: 64, showsStatus: false)
                        VStack(alignment: .leading, spacing: 8) {
                            PhotosPicker(selection: $item, matching: .images) {
                                Text(hasPhoto ? "Changer la photo" : "Choisir une photo")
                                    .plimailFont(15, weight: .medium)
                                    .foregroundStyle(Color.info)
                                    .frame(minHeight: 36, alignment: .leading)
                            }
                            .accessibilityIdentifier("chatPhotoPicker")
                            if hasPhoto {
                                Button("Retirer la photo") { Task { await removePhoto() } }
                                    .plimailFont(15)
                                    .foregroundStyle(Color.warningInk)
                                    .frame(minHeight: 36, alignment: .leading)
                                    .accessibilityIdentifier("chatPhotoRemove")
                            }
                        }
                        Spacer(minLength: 0)
                        if busy { ProgressView().tint(Color.ink2) }
                    }
                    .padding(14)
                }
                Footnote(text: String(localized: "Cette photo ne s'affiche que dans la messagerie, pour les membres de votre organisation."))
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
                if let failure { ErrorText(message: failure) }
            }
            .padding(16)
        }
        .background(Color.canvas.ignoresSafeArea())
        .navigationTitle("Messagerie")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
        .task { await chat.loadMyPresence() }
        .onChange(of: item) { _, picked in
            guard let picked else { return }
            Task { await upload(picked) }
        }
    }

    private var myInitial: String {
        chat.members.first { $0.id == userId }?.initial ?? store.user.username.first.map { String($0).uppercased() } ?? "?"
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
