import PlimailKit
import SwiftUI

// The voice rooms in the Messagerie tab: the « Salons vocaux » section of the list, and the sheet that makes or changes a
// room. A room is entered with a tap; the call itself is CallViews.swift.

/// The section header: the title and the « + » that makes a room.
struct RoomsHeader: View {
    let add: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            SectionLabel(text: String(localized: "Salons vocaux"), top: 14)
            Button(action: add) {
                Image(systemName: "plus")
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .padding(.trailing, 8)
            .accessibilityLabel(String(localized: "Nouveau salon vocal"))
            .accessibilityIdentifier("newRoomButton")
        }
        .accessibilityElement(children: .contain)
    }
}

/// Crossed-out headphones: the sign of someone whose sound is off, in place of the crossed-out microphone (they are muted
/// too). Drawn from the plain headphones and a slash, in the colour the caller gives it. Hidden from the screen reader:
/// the row says it in words.
struct DeafenedIcon: View {
    let size: CGFloat

    var body: some View {
        Image(systemName: "headphones")
            .plimailFont(size)
            .overlay {
                Capsule()
                    .frame(width: size * 1.4, height: max(1.5, size * 0.14))
                    .rotationEffect(.degrees(45))
            }
            .accessibilityHidden(true)
    }
}

/// The sign of a voice, or nothing: crossed-out headphones when the sound is off, a crossed-out microphone when only the
/// microphone is.
struct VoiceMarkIcon: View {
    let mark: VoiceMark
    let size: CGFloat

    var body: some View {
        switch mark {
        case .none:
            EmptyView()
        case .muted:
            Image(systemName: "mic.slash.fill").plimailFont(size)
        case .deafened:
            DeafenedIcon(size: size)
        }
    }
}

/// One room of the list: its name, a lock or « n/limit », and who is in it, with who is muted and who shares a screen.
struct RoomRow: View {
    let room: ChatRoom
    let isCurrent: Bool
    let open: () -> Void
    let edit: () -> Void
    let delete: () -> Void
    /// More entries for the long press, after the manage ones (« Masquer »): one menu holds both.
    var extraSections: [MenuSection] = []

    /// People shown under the name before « et n autres ».
    private static let shown = 5

    var body: some View {
        HStack(alignment: .top, spacing: 0) {
            content
            if room.canManage {
                ThemedMenu(sections: { menuSections }) {
                    Image(systemName: "ellipsis")
                        .plimailFont(16, weight: .semibold)
                        .foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel(String(localized: "Actions du salon \(room.name)"))
                .accessibilityIdentifier("roomMenu-\(room.name)")
            }
        }
        .padding(.leading, 20)
        .padding(.trailing, room.canManage ? 8 : 20)
        .padding(.vertical, 6)
    }

    /// What a tap on the row opens: the icon, the name and who is in.
    private var content: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: room.canJoin ? "speaker.wave.2.fill" : "lock.fill")
                .plimailFont(16, weight: .semibold)
                .foregroundStyle(room.canJoin ? Color.ink : Color.ink3)
                .frame(width: 44, height: 44)
                .background(Color.lineStrong, in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text(room.name)
                        .plimailFont(16, weight: .medium)
                        .foregroundStyle(room.canJoin ? Color.ink : Color.ink3)
                        .lineLimit(1)
                    if !room.canJoin {
                        Text("Réservé aux membres").plimailFont(12).foregroundStyle(Color.ink3).lineLimit(1)
                    } else if let occupancy = room.occupancy {
                        Text("\(occupancy.count)/\(occupancy.limit)")
                            .plimailFont(12, weight: .medium, digits: true)
                            .foregroundStyle(Color.ink2)
                            .accessibilityHidden(true)
                    }
                    if isCurrent {
                        Text("Vous y êtes").plimailFont(12, weight: .medium).foregroundStyle(Color.info).lineLimit(1)
                    }
                }
                .frame(minHeight: 24, alignment: .leading)
                if room.canJoin {
                    ForEach(room.participants.prefix(Self.shown)) { person in
                        HStack(spacing: 6) {
                            RoomPersonAvatar(identity: person.identity, userId: person.userId, name: person.name, size: 20)
                            Text(person.name).plimailFont(14).foregroundStyle(Color.inkBody).lineLimit(1)
                            if person.voiceMark == .deafened {
                                DeafenedIcon(size: 11).foregroundStyle(Color.ink3)
                                    .accessibilityIdentifier("roomDeafened-\(person.name)")
                            } else if person.voiceMark == .muted {
                                Image(systemName: "mic.slash.fill").plimailFont(11).foregroundStyle(Color.ink3)
                                    .accessibilityIdentifier("roomMuted-\(person.name)")
                            }
                            if person.sharingScreen {
                                Image(systemName: "rectangle.on.rectangle").plimailFont(11).foregroundStyle(Color.info)
                                    .accessibilityIdentifier("roomSharing-\(person.name)")
                            }
                            if person.camera {
                                Image(systemName: "video.fill").plimailFont(11).foregroundStyle(Color.info)
                                    .accessibilityIdentifier("roomCamera-\(person.name)")
                            }
                        }
                    }
                    if room.participants.count > Self.shown {
                        Text("et \(room.participants.count - Self.shown) autres")
                            .plimailFont(13).foregroundStyle(Color.ink2)
                    }
                }
            }
            Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
        .onTapGesture(perform: open)
        .themedContextMenu(isEnabled: room.canManage || !extraSections.isEmpty) { menuSections }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityLabel(accessibilityText)
        .accessibilityIdentifier("room-\(room.name)")
    }

    private var menuSections: [MenuSection] { (room.canManage ? [MenuSection(manageActions)] : []) + extraSections }

    private var manageActions: [MenuAction] {
        [
            MenuAction(title: String(localized: "Modifier le salon"), symbol: "pencil", identifier: "roomEditAction", action: edit),
            MenuAction(
                title: String(localized: "Supprimer le salon"), symbol: "trash", role: .destructive,
                identifier: "roomDeleteAction", action: delete),
        ]
    }

    private var accessibilityText: String {
        var parts = [String(localized: "Salon vocal \(room.name)")]
        if !room.canJoin {
            parts.append(String(localized: "Réservé aux membres"))
        } else {
            let count = room.participants.count
            parts.append(count == 0 ? String(localized: "Personne") : String(localized: "\(count) personnes"))
            if let occupancy = room.occupancy { parts.append(String(localized: "\(occupancy.count) sur \(occupancy.limit)")) }
            for person in room.participants.prefix(Self.shown) {
                var line = person.name
                if person.voiceMark == .deafened {
                    line += ", " + String(localized: "Son coupé")
                } else if person.voiceMark == .muted {
                    line += ", " + String(localized: "Micro coupé")
                }
                if person.sharingScreen { line += ", " + String(localized: "Partage son écran") }
                if person.camera { line += ", " + String(localized: "Caméra allumée") }
                parts.append(line)
            }
        }
        if isCurrent { parts.append(String(localized: "Vous y êtes")) }
        return parts.joined(separator: ". ")
    }
}

/// The sheet that makes a room, or changes one: its name, who may enter, who the members are, and how many at most.
struct RoomEditorSheet: View {
    /// The room to change, nil to make one.
    let room: ChatRoom?
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var access: ChatRoomAccess
    @State private var memberIds: Set<String>
    @State private var limitText: String
    @State private var query = ""
    @State private var saving = false
    @State private var errorText: String?
    @FocusState private var naming: Bool

    init(room: ChatRoom?) {
        self.room = room
        _name = State(initialValue: room?.name ?? "")
        _access = State(initialValue: room?.access ?? .org)
        _memberIds = State(initialValue: Set(room?.memberIds ?? []))
        _limitText = State(initialValue: room?.limit.map(String.init) ?? "")
    }

    private var chat: ChatStore { store.chat }
    private var cleanName: String? { ChatRoomRules.cleanName(name) }
    private var limit: Int?? { ChatRoomRules.parseLimit(limitText) }
    private var canSave: Bool { cleanName != nil && limit != nil && !saving }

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
                    .accessibilityIdentifier("roomEditCancel")
                Spacer()
                Text(room == nil ? String(localized: "Nouveau salon vocal") : String(localized: "Modifier le salon"))
                    .plimailFont(18, weight: .semibold).foregroundStyle(Color.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button {
                    Task { await save() }
                } label: {
                    if saving {
                        ProgressView().tint(Color.ink2)
                    } else {
                        Text(room == nil ? String(localized: "Créer") : String(localized: "Enregistrer")).plimailFont(15, weight: .semibold)
                    }
                }
                .foregroundStyle(canSave ? Color.info : Color.ink3)
                .frame(minHeight: 44)
                .disabled(!canSave)
                .accessibilityIdentifier("roomEditSave")
            }
            .padding(.horizontal, 20)
            .padding(.top, 8)
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    TextField("", text: $name, prompt: Text("Nom du salon").foregroundStyle(Color.ink2))
                        .plimailFont(16)
                        .foregroundStyle(Color.ink)
                        .focused($naming)
                        .submitLabel(.done)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
                        .accessibilityIdentifier("roomEditName")
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("Accès").plimailFont(15).foregroundStyle(Color.ink)
                            Spacer()
                            ThemedPicker(
                                title: String(localized: "Accès"), selection: $access,
                                options: [
                                    (value: .org, label: String(localized: "Tout le monde")),
                                    (value: .members, label: String(localized: "Membres seulement")),
                                    (value: .hidden, label: String(localized: "Caché")),
                                ], identifier: "roomAccess")
                        }
                        Text(accessHint).plimailFont(13).foregroundStyle(Color.ink2)
                    }
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("Limite de personnes").plimailFont(15).foregroundStyle(Color.ink)
                            Spacer()
                            TextField("", text: $limitText, prompt: Text("50").foregroundStyle(Color.ink3))
                                .keyboardType(.numberPad)
                                .multilineTextAlignment(.trailing)
                                .plimailFont(15)
                                .foregroundStyle(Color.ink)
                                .frame(width: 70)
                                .frame(minHeight: 44)
                                .accessibilityIdentifier("roomLimit")
                        }
                        Text(limit == nil ? String(localized: "La limite doit être un nombre de 2 à 50.") : String(localized: "De 2 à 50. Vide : 50."))
                            .plimailFont(13)
                            .foregroundStyle(limit == nil ? Color.warningInk : Color.ink2)
                    }
                    if let errorText {
                        Text(errorText).plimailFont(14).foregroundStyle(Color.warningInk)
                            .accessibilityIdentifier("roomEditError")
                    }
                    if access != .org {
                        Text("Membres du salon").plimailFont(13, weight: .medium).foregroundStyle(Color.ink2)
                            .accessibilityAddTraits(.isHeader)
                        Text("Vous en faites toujours partie.").plimailFont(13).foregroundStyle(Color.ink3)
                        SearchField(text: $query, prompt: String(localized: "Rechercher une personne"), identifier: "roomEditSearch")
                        LazyVStack(spacing: 0) {
                            ForEach(people) { person in
                                let on = memberIds.contains(person.id)
                                Button {
                                    if on { memberIds.remove(person.id) } else { memberIds.insert(person.id) }
                                } label: {
                                    HStack(spacing: 12) {
                                        ChatPerson(initial: person.initial, userId: person.id, fallbackOnline: person.online)
                                        Text(person.name).plimailFont(16).foregroundStyle(Color.ink).lineLimit(1)
                                        Spacer()
                                        Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                            .plimailFont(22)
                                            .foregroundStyle(on ? Color.ink : Color.ink3)
                                    }
                                    .frame(minHeight: 56)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityAddTraits(on ? .isSelected : [])
                                .accessibilityIdentifier("roomMember-\(person.username)")
                            }
                        }
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
            }
            .scrollDismissesKeyboard(.interactively)
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationDetents([.large])
        .task { if room == nil { naming = true } }
    }

    private var accessHint: String {
        switch access {
        case .org: String(localized: "Chaque membre voit le salon et peut y entrer.")
        case .members: String(localized: "Les autres voient le salon avec un cadenas.")
        case .hidden: String(localized: "Seuls les membres savent que le salon existe.")
        }
    }

    private func save() async {
        guard let name = cleanName, let limit else { return }
        saving = true
        errorText = nil
        defer { saving = false }
        // The people picked, without the user: the server adds them to a room that is not open to everyone.
        let ids = memberIds.filter { $0 != chat.userId }.sorted()
        do {
            if let room {
                try await chat.updateRoom(room.id, name: name, access: access, memberIds: ids, limit: limit)
            } else {
                _ = try await chat.createRoom(name: name, access: access, memberIds: ids, limit: limit)
            }
            dismiss()
        } catch let coded as ChatAPIError {
            errorText = coded.text
        } catch {
            errorText = String(localized: "Le salon n'a pas pu être enregistré.")
        }
    }
}
