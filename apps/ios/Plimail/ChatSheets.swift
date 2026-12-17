import Observation
import PlimailKit
import SwiftUI
import UIKit

/// The conversation a tapped chat notification opens: set by the app delegate, taken by the Messagerie tab.
@MainActor @Observable
final class ChatLinkCenter {
    static let shared = ChatLinkCenter()
    var opening: String?

    func open(_ conversationId: String) { opening = conversationId }
}

// MARK: Reactions

/// What a long press on a message offers: six common emoji, "+" for a grid of more, and to copy the text. The server
/// has no editing or deleting of a message (specs/api/chat.md), so there is none here.
struct ChatMessageActions: View {
    let message: ChatMessage
    let react: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var more = false

    static let common = ["👍", "❤️", "😂", "😮", "😢", "🎉"]

    /// The grid behind "+": the usual faces, hands, hearts and objects. Any emoji can still be typed in a message.
    static let all: [String] = (
        "😀😃😄😁😆😅🤣😂🙂😉😊😇🥰😍🤩😘😋😛😜🤪🤗🤔🤨😐😑😶🙄😏😴😌😎🤓🥳😕😟🙁😮😯😲😳🥺😦😨😰😢😭😱😖😞😓😩😡🤯🤒🤕"
        + "👍👎👌✌️🤞🤝👏🙌🙏💪👋🤙✋🖖👀🧠💡🔥✨⭐️🎉🎊💯✅❌⚠️❓❗️💬📎📌📅⏰☕️🍕🍰🎂🍻🚀🌈☀️🌧️❤️🧡💛💚💙💜🖤🤍💔"
    ).map(String.init)

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 4) {
                ForEach(Self.common, id: \.self) { emoji in
                    Button { pick(emoji) } label: {
                        Text(emoji).font(.system(size: 28))
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(mine(emoji) ? Color.selected : Color.clear, in: RoundedRectangle(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(emoji)
                    .accessibilityIdentifier("react-\(emoji)")
                }
                Button { withAnimation { more.toggle() } } label: {
                    Image(systemName: more ? "chevron.down" : "plus")
                        .plimailFont(18, weight: .semibold)
                        .foregroundStyle(Color.ink)
                        .frame(width: 44, height: 44)
                        .background(Color.surface2, in: Circle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Plus d'emoji"))
                .accessibilityIdentifier("reactMore")
            }
            .padding(.horizontal, 12)
            .padding(.top, 20)
            if more {
                ScrollView {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 0), count: 7), spacing: 4) {
                        ForEach(Self.all, id: \.self) { emoji in
                            Button { pick(emoji) } label: {
                                Text(emoji).font(.system(size: 28)).frame(maxWidth: .infinity, minHeight: 46)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(emoji)
                            .accessibilityIdentifier("reactGrid-\(emoji)")
                        }
                    }
                    .padding(.horizontal, 12)
                    .padding(.top, 8)
                }
            } else {
                Spacer(minLength: 0)
                if !message.text.isEmpty {
                    RowDivider()
                    Button {
                        UIPasteboard.general.string = message.text
                        dismiss()
                    } label: {
                        HStack(spacing: 12) {
                            Image(systemName: "doc.on.doc").plimailFont(17).foregroundStyle(Color.ink2).frame(width: 24)
                            Text("Copier le texte").plimailFont(16).foregroundStyle(Color.ink)
                            Spacer()
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 52)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("chatCopyText")
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
    }

    private func mine(_ emoji: String) -> Bool { message.reactions.first { $0.emoji == emoji }?.me == true }

    private func pick(_ emoji: String) {
        react(emoji)
        dismiss()
    }
}

// MARK: GIF

/// GIF search through the server's proxy: a search field over a grid of previews (the trending ones to begin with);
/// one tapped is sent as a message holding its link.
struct ChatGifSheet: View {
    let picked: (ChatGif) -> Void
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var gifs: [ChatGif] = []
    @State private var next: Int?
    @State private var loading = false
    @State private var failed = false

    var body: some View {
        VStack(spacing: 0) {
            HStack {
                Text("GIF").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink).accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Annuler") { dismiss() }
                    .plimailFont(15)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("chatGifCancel")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            SearchField(text: $query, prompt: String(localized: "Rechercher un GIF"), identifier: "chatGifSearch")
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            ScrollView {
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 6), GridItem(.flexible(), spacing: 6)], spacing: 6) {
                    ForEach(gifs) { gif in
                        Button { picked(gif) } label: {
                            ChatImage(path: gif.previewSrc)
                                .aspectRatio(max(0.6, min(2, gif.aspect)), contentMode: .fit)
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(gif.title.isEmpty ? "GIF" : gif.title)
                        .accessibilityIdentifier("gif-\(gif.id)")
                        .onAppear { if gif.id == gifs.last?.id { Task { await more() } } }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.bottom, 24)
            }
            .overlay {
                if failed, gifs.isEmpty {
                    EmptyState(text: String(localized: "Impossible de charger les GIF."), symbol: "exclamationmark.triangle") {
                        Task { await search(query) }
                    }
                } else if loading, gifs.isEmpty {
                    ProgressView().tint(Color.ink2)
                } else if gifs.isEmpty {
                    EmptyState(text: String(localized: "Aucun GIF."), symbol: "photo.on.rectangle")
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.large])
        // The first read at once, then one per pause in typing.
        .task(id: query) {
            if !gifs.isEmpty || !query.isEmpty { try? await Task.sleep(for: .milliseconds(350)) }
            guard !Task.isCancelled else { return }
            await search(query)
        }
    }

    private func search(_ text: String) async {
        loading = true
        failed = false
        defer { loading = false }
        do {
            let page = try await store.client.chatGifs(query: text)
            guard !Task.isCancelled else { return }
            gifs = page.gifs
            next = page.nextOffset
        } catch is CancellationError {
        } catch {
            if !(PlimailClient.networkError(error)?.code == .cancelled) { failed = true }
        }
    }

    private func more() async {
        guard let offset = next, !loading else { return }
        loading = true
        defer { loading = false }
        if let page = try? await store.client.chatGifs(query: query, offset: offset) {
            let known = Set(gifs.map(\.id))
            gifs += page.gifs.filter { !known.contains($0.id) }
            next = page.nextOffset
        }
    }
}

// MARK: New group

/// A group: a name and people of the organisation chosen with a search, shown as chips. Only an organisation admin
/// can create one (the server answers `chat_admin_required` to anyone else), so the button is for them alone.
struct ChatNewGroupSheet: View {
    let created: (ChatConversation) -> Void
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var name = ""
    @State private var query = ""
    @State private var chosen: [ChatMember] = []
    @State private var loaded = false
    @State private var creating = false
    @FocusState private var naming: Bool

    private var chat: ChatStore { store.chat }
    private var title: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canCreate: Bool { !title.isEmpty && !chosen.isEmpty && !creating }

    var body: some View {
        let people = chat.others.filter {
            query.isEmpty || $0.name.localizedStandardContains(query) || $0.username.localizedStandardContains(query)
        }
        VStack(spacing: 0) {
            HStack {
                Button("Annuler") { dismiss() }
                    .plimailFont(15)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("chatGroupCancel")
                Spacer()
                Text("Nouveau groupe").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    Task { await create() }
                } label: {
                    if creating { ProgressView().tint(Color.ink2) } else { Text("Créer").plimailFont(15, weight: .semibold) }
                }
                .foregroundStyle(canCreate ? Color.info : Color.ink3)
                .frame(minHeight: 44)
                .disabled(!canCreate)
                .accessibilityIdentifier("chatGroupCreate")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            TextField("", text: $name, prompt: Text("Nom du groupe").foregroundStyle(Color.ink2))
                .plimailFont(16)
                .foregroundStyle(Color.ink)
                .focused($naming)
                .submitLabel(.next)
                .padding(.horizontal, 14)
                .frame(minHeight: 44)
                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .accessibilityIdentifier("chatGroupName")
            if !chosen.isEmpty {
                ChatFlow(spacing: 6) {
                    ForEach(chosen) { person in
                        Button { toggle(person) } label: {
                            HStack(spacing: 6) {
                                Text(person.name).plimailFont(14, weight: .medium).foregroundStyle(Color.ink).lineLimit(1)
                                Image(systemName: "xmark").plimailFont(10, weight: .bold).foregroundStyle(Color.ink2)
                            }
                            .padding(.horizontal, 10)
                            .frame(minHeight: 32)
                            .background(Color.selected, in: Capsule())
                            .frame(minHeight: 36)
                            .contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(String(localized: "Retirer \(person.name)"))
                        .accessibilityIdentifier("chip-\(person.username)")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)
            }
            SearchField(text: $query, prompt: String(localized: "Rechercher une personne"), identifier: "chatGroupSearch")
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            List {
                ForEach(people) { person in
                    let on = chosen.contains { $0.id == person.id }
                    Button { toggle(person) } label: {
                        HStack(spacing: 12) {
                            ChatPerson(initial: person.initial, userId: person.id, fallbackOnline: person.online)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(person.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                                if person.name != person.username {
                                    Text(person.username).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                                }
                            }
                            Spacer()
                            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                .plimailFont(22)
                                .foregroundStyle(on ? Color.ink : Color.ink3)
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 60)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(on ? .isSelected : [])
                    .accessibilityIdentifier("person-\(person.username)")
                    .listRowStyle()
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .overlay {
                if loaded, people.isEmpty {
                    EmptyState(
                        text: query.isEmpty
                            ? String(localized: "Personne d'autre dans l'organisation.") : String(localized: "Aucun résultat."),
                        symbol: "person.2")
                } else if !loaded {
                    ProgressView().tint(Color.ink2)
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.large])
        .task {
            await chat.loadMembers()
            loaded = true
        }
    }

    private func toggle(_ person: ChatMember) {
        if let index = chosen.firstIndex(where: { $0.id == person.id }) {
            chosen.remove(at: index)
        } else {
            chosen.append(person)
        }
    }

    private func create() async {
        guard canCreate else { return }
        creating = true
        defer { creating = false }
        do {
            created(try await chat.createGroup(name: title, members: chosen))
        } catch {
            if case PlimailError.rejected(let code, _) = error, code == "status409" {
                store.show(String(localized: "Un groupe porte déjà ce nom."), isError: true)
            } else if case PlimailError.rejected(let code, _) = error, code == "status403" {
                store.show(String(localized: "Seul un administrateur de l'organisation peut créer un groupe."), isError: true)
            } else if let message = model.failure(error) {
                store.show(message, isError: true)
            }
        }
    }
}

// MARK: Camera

/// The camera for a photo of the moment (not on the simulator: the menu does not offer it there).
struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }

        func imagePickerController(
            _ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            done(info[.originalImage] as? UIImage)
        }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}
