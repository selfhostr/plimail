import PlimailKit
import SwiftUI

/// The fourth tab, Messagerie (docs/design/mobile/Chat.dc.html): the conversations of the user's organisation, its
/// teams then the direct messages, each with its last message and its unread count; a conversation opens on its
/// thread. A user in no organisation sees why the chat is closed to them.
struct ChatView: View {
    @Environment(MailStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.timeFormat) private var timeFormat
    @State private var path: [String] = []
    @State private var choosing = false

    private var chat: ChatStore { store.chat }

    var body: some View {
        NavigationStack(path: $path) {
            VStack(alignment: .leading, spacing: 0) {
                header
                content
            }
            .background(Color.canvas.ignoresSafeArea())
            .coversShellBar("chat", !path.isEmpty)
            .toolbar(.hidden, for: .navigationBar)
            .navigationTitle("Messagerie")
            .navigationDestination(for: String.self) { id in
                ChatThreadView(conversationId: id)
            }
        }
        .tint(Color.ink)
        // The first visit, and every return to the front: the push frames missed in the background are read again.
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            await chat.refresh()
        }
        .sheet(isPresented: $choosing) {
            ChatNewDirectSheet { conversation in
                choosing = false
                path = [conversation.id]
            }
            .environment(store)
        }
    }

    private var header: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                ScreenTitle(text: String(localized: "Messagerie"), identifier: "chatTitle")
                if let org = chat.me?.org {
                    Text(org.name).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            if chat.phase == .ready {
                IconButton(symbol: "square.and.pencil", label: String(localized: "Nouveau message direct")) {
                    choosing = true
                }
                .accessibilityIdentifier("newDirectButton")
            }
        }
        .padding(.leading, 20)
        .padding(.trailing, 8)
        .padding(.top, 12)
        .padding(.bottom, 8)
    }

    @ViewBuilder private var content: some View {
        switch chat.phase {
        case .idle, .loading:
            ProgressView().tint(Color.ink2).frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed:
            EmptyState(text: String(localized: "Impossible de charger la messagerie."), symbol: "exclamationmark.triangle") {
                Task { await chat.refresh() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .noOrganisation:
            VStack(spacing: 12) {
                EmptyState(
                    text: String(localized: "Vous n'êtes dans aucune organisation."), symbol: "bubble.left.and.bubble.right")
                Text("Un administrateur de l'instance doit vous ajouter à une organisation pour ouvrir la messagerie.")
                    .plimailFont(13)
                    .foregroundStyle(Color.ink3)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 40)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("chatNoOrganisation")
        case .ready:
            list
        }
    }

    private var list: some View {
        let teams = chat.conversations.filter { $0.kind == .team }
        let directs = chat.conversations.filter { $0.kind == .direct }
        return List {
            if !teams.isEmpty {
                SectionLabel(text: String(localized: "Salons"), top: 4).listRowStyle()
                ForEach(teams) { row($0) }
            }
            if !directs.isEmpty {
                SectionLabel(text: String(localized: "Messages directs"), top: teams.isEmpty ? 4 : 14).listRowStyle()
                ForEach(directs) { row($0) }
            }
            Color.clear.frame(height: 100).listRowStyle()
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .environment(\.defaultMinListRowHeight, 0)
        .reportsScroll()
        .refreshable { await Task { await chat.refresh() }.value }
        .overlay {
            if chat.conversations.isEmpty {
                EmptyState(
                    text: String(localized: "Aucune discussion. Écrivez à quelqu'un avec le bouton en haut."),
                    symbol: "bubble.left.and.bubble.right")
                .accessibilityIdentifier("chatEmpty")
            }
        }
    }

    private func row(_ conversation: ChatConversation) -> some View {
        ChatRowView(conversation: conversation, preview: chat.previews[conversation.id], me: chat.userId)
            .contentShape(Rectangle())
            .onTapGesture { path.append(conversation.id) }
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityIdentifier("chat-\(conversation.name)")
            .listRowStyle()
    }
}

/// The round mark of a conversation: a `#` for a team, the person's initial (with a green dot while online).
struct ChatAvatar: View {
    let conversation: ChatConversation
    var size: CGFloat = 44

    var body: some View {
        Group {
            switch conversation.kind {
            case .team:
                Text("#")
                    .font(.system(size: size * 0.42, weight: .semibold))
                    .foregroundStyle(Color.ink)
                    .frame(width: size, height: size)
                    .background(Color.lineStrong, in: Circle())
            case .direct:
                InitialAvatar(initial: conversation.peer?.initial ?? "?", size: size)
            }
        }
        .overlay(alignment: .bottomTrailing) {
            if conversation.peer?.online == true {
                Circle().fill(Color.connector).frame(width: 12, height: 12)
                    .overlay(Circle().stroke(Color.canvas, lineWidth: 2))
            }
        }
        .accessibilityHidden(true)
    }
}

private struct ChatRowView: View {
    let conversation: ChatConversation
    let preview: ChatMessage?
    let me: String?
    @Environment(\.timeFormat) private var timeFormat

    var body: some View {
        HStack(spacing: 12) {
            ChatAvatar(conversation: conversation)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(conversation.name)
                        .plimailFont(16, weight: conversation.unread > 0 ? .semibold : .regular)
                        .foregroundStyle(Color.ink)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if let at = conversation.lastMessageAt {
                        Text(at.listLabel(timeFormat))
                            .plimailFont(12, weight: conversation.unread > 0 ? .semibold : .regular)
                            .foregroundStyle(conversation.unread > 0 ? Color.ink : Color.ink2)
                    }
                }
                HStack(alignment: .center, spacing: 8) {
                    Text(previewText)
                        .plimailFont(14)
                        .foregroundStyle(conversation.unread > 0 ? Color.inkBody : Color.ink2)
                        .lineLimit(1)
                    Spacer(minLength: 0)
                    if conversation.unread > 0 { UnreadBadge(count: conversation.unread) }
                }
            }
            .frame(maxWidth: .infinity, minHeight: 64, alignment: .leading)
        }
        .padding(.horizontal, 16)
        .background(Color.canvas)
    }

    private var previewText: String {
        guard let preview else {
            return conversation.lastMessageAt == nil ? String(localized: "Aucun message") : ""
        }
        let text = preview.text.replacingOccurrences(of: "\n", with: " ")
        // A team's preview names the author; a direct message's does not repeat the person's name.
        guard conversation.kind == .team else {
            return preview.authorId == me ? String(localized: "Vous : \(text)") : text
        }
        let who = preview.authorId == me && !preview.webhook ? String(localized: "Vous") : preview.authorName
        return "\(who) : \(text)"
    }
}

struct UnreadBadge: View {
    let count: Int

    var body: some View {
        Text(count > 99 ? "99+" : "\(count)")
            .font(.system(size: 12, weight: .bold))
            .foregroundStyle(Color.onAccent)
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(Color.info, in: Capsule())
            .fixedSize()
            .accessibilityLabel(String(localized: "\(count) non lus"))
    }
}

// MARK: Thread

/// One conversation: the bubbles (the user's on the right in the ink colour, the others on the grey ground), a
/// person's run of messages grouped with the time once under the last, the composer under them.
struct ChatThreadView: View {
    let conversationId: String
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.timeFormat) private var timeFormat
    @State private var draft = ""
    @State private var sending = false
    @State private var loadingOlder = false
    @FocusState private var focused: Bool

    private var chat: ChatStore { store.chat }
    private var conversation: ChatConversation? { chat.conversation(conversationId) }
    private var messages: [ChatMessage] { chat.threads[conversationId] ?? [] }

    var body: some View {
        let rows = ChatThread.rows(messages, me: chat.userId)
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    if chat.hasOlder[conversationId] == true {
                        Button {
                            Task { await older(proxy) }
                        } label: {
                            Text(loadingOlder ? "Chargement…" : "Messages précédents")
                                .plimailFont(13, weight: .medium)
                                .foregroundStyle(Color.info)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .disabled(loadingOlder)
                        .accessibilityIdentifier("chatOlderButton")
                    }
                    ForEach(rows) { row in
                        if let day = row.dayHeader { DayLabel(date: day) }
                        BubbleRow(row: row, showsName: conversation?.kind == .team)
                            .id(row.id)
                    }
                    Color.clear.frame(height: 8).id("bottom")
                }
                .padding(.horizontal, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollDismissesKeyboard(.interactively)
            .onChange(of: messages.last?.id) {
                withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo("bottom", anchor: .bottom) }
            }
            .overlay {
                if chat.threads[conversationId] != nil, messages.isEmpty {
                    EmptyState(text: String(localized: "Aucun message. Dites bonjour."), symbol: "bubble.left")
                        .accessibilityIdentifier("chatThreadEmpty")
                }
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .safeAreaInset(edge: .bottom, spacing: 0) { composer }
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackground(Color.canvas, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                VStack(spacing: 0) {
                    Text(conversation?.name ?? "").plimailFont(16, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                    if conversation?.peer?.online == true {
                        Text("En ligne").plimailFont(11).foregroundStyle(Color.ink2)
                    }
                }
            }
        }
        .coversShellBarWhileShown("chatThread")
        .task {
            chat.openId = conversationId
            await chat.loadThread(conversationId)
        }
        .onDisappear { if chat.openId == conversationId { chat.openId = nil } }
    }

    private func older(_ proxy: ScrollViewProxy) async {
        guard let first = messages.first?.id else { return }
        loadingOlder = true
        await chat.loadOlder(conversationId)
        loadingOlder = false
        proxy.scrollTo(first, anchor: .top)
    }

    private var composer: some View {
        let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return HStack(alignment: .bottom, spacing: 8) {
            TextField("", text: $draft, prompt: Text("Message").foregroundStyle(Color.ink2), axis: .vertical)
                .plimailFont(16)
                .foregroundStyle(Color.ink)
                .lineLimit(1...5)
                .focused($focused)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(Color.surface2, in: RoundedRectangle(cornerRadius: 22))
                .accessibilityLabel("Message")
                .accessibilityIdentifier("chatField")
            Button {
                Task { await send(text) }
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Color.onPrimary)
                    .frame(width: 44, height: 44)
                    .background(Color.primaryFill.opacity(text.isEmpty || sending ? 0.35 : 1), in: Circle())
            }
            .disabled(text.isEmpty || sending || text.count > 4000)
            .accessibilityLabel("Envoyer")
            .accessibilityIdentifier("chatSendButton")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(Color.canvas)
        .overlay(alignment: .top) { RowDivider() }
    }

    private func send(_ text: String) async {
        guard !text.isEmpty else { return }
        sending = true
        defer { sending = false }
        do {
            try await chat.send(text, in: conversationId)
            draft = ""
        } catch {
            // The text stays in the field: nothing is lost on a failed send.
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}

private struct DayLabel: View {
    let date: Date

    var body: some View {
        Text(label)
            .plimailFont(12, weight: .medium)
            .foregroundStyle(Color.ink3)
            .frame(maxWidth: .infinity)
            .padding(.top, 16)
            .padding(.bottom, 4)
            .accessibilityAddTraits(.isHeader)
    }

    private var label: String {
        let calendar = Calendar.current
        if calendar.isDateInToday(date) { return String(localized: "Aujourd'hui") }
        if calendar.isDateInYesterday(date) { return String(localized: "Hier") }
        return date.formatted(.dateTime.weekday(.wide).day().month(.wide)).capitalizedFirst
    }
}

private struct BubbleRow: View {
    let row: ChatRow
    let showsName: Bool
    @Environment(\.timeFormat) private var timeFormat

    var body: some View {
        VStack(alignment: row.isMine ? .trailing : .leading, spacing: 2) {
            if row.showsAuthor && showsName {
                Text(row.message.authorName)
                    .plimailFont(12, weight: .medium)
                    .foregroundStyle(Color.ink2)
                    .padding(.horizontal, 6)
            }
            bubble
            if row.showsTime {
                Text(timeFormat.time(row.message.createdAt))
                    .plimailFont(11)
                    .foregroundStyle(Color.ink3)
                    .padding(.horizontal, 6)
            }
        }
        .frame(maxWidth: .infinity, alignment: row.isMine ? .trailing : .leading)
        .padding(.top, row.startsGroup ? 10 : 2)
        .accessibilityElement(children: .combine)
    }

    private var bubble: some View {
        VStack(alignment: .leading, spacing: 4) {
            if let card = row.message.card {
                if let title = card.title { Text(title).plimailFont(15, weight: .semibold) }
                ForEach(Array(card.fields.enumerated()), id: \.offset) { _, field in
                    Text("\(field.label) : \(field.value)").plimailFont(14)
                }
            }
            if !row.message.text.isEmpty { Text(row.message.text).plimailFont(16) }
        }
        .foregroundStyle(row.isMine ? Color.onPrimary : Color.ink)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
        .background(
            row.isMine ? Color.primaryFill : Color.surface2,
            in: RoundedRectangle(cornerRadius: 18, style: .continuous)
        )
        .frame(maxWidth: 300, alignment: row.isMine ? .trailing : .leading)
        .frame(maxWidth: .infinity, alignment: row.isMine ? .trailing : .leading)
        .textSelection(.enabled)
    }
}

// MARK: New direct message

/// The people of the organisation: one is chosen, its direct message opens.
struct ChatNewDirectSheet: View {
    let opened: (ChatConversation) -> Void
    @Environment(MailStore.self) private var store
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @State private var loaded = false
    @State private var opening: String?

    private var chat: ChatStore { store.chat }

    var body: some View {
        let people = chat.others.filter {
            query.isEmpty || $0.name.localizedStandardContains(query) || $0.username.localizedStandardContains(query)
        }
        VStack(spacing: 0) {
            HStack {
                Text("Nouveau message").plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Annuler") { dismiss() }
                    .plimailFont(15)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("chatNewCancel")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            SearchField(text: $query, prompt: String(localized: "Rechercher une personne"), identifier: "chatPeopleSearch")
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            List {
                ForEach(people) { person in
                    Button { Task { await open(person) } } label: {
                        HStack(spacing: 12) {
                            InitialAvatar(initial: person.initial)
                            VStack(alignment: .leading, spacing: 0) {
                                Text(person.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                                if person.name != person.username {
                                    Text(person.username).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                                }
                            }
                            Spacer()
                            if opening == person.id { ProgressView().tint(Color.ink2) }
                        }
                        .padding(.horizontal, 20)
                        .frame(minHeight: 60)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("person-\(person.username)")
                    .listRowStyle()
                }
            }
            .listStyle(.plain)
            .scrollContentBackground(.hidden)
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
        .presentationDetents([.medium, .large])
        .task {
            await chat.loadMembers()
            loaded = true
        }
    }

    private func open(_ person: ChatMember) async {
        guard opening == nil else { return }
        opening = person.id
        defer { opening = nil }
        do {
            opened(try await chat.openDirect(with: person))
        } catch {
            if let message = model.failure(error) { store.show(message, isError: true) }
        }
    }
}
