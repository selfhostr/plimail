import PlimailKit
import SwiftUI

/// The names of the fifteen decorations, as the web's picker writes them.
enum DecorationNames {
    static func name(_ id: String) -> String {
        switch id {
        case "cuivre": String(localized: "Cuivre")
        case "argent": String(localized: "Argent")
        case "or": String(localized: "Or")
        case "emeraude": String(localized: "Émeraude")
        case "amethyste": String(localized: "Améthyste")
        case "diamant": String(localized: "Diamant")
        case "ocean": String(localized: "Océan")
        case "foudre": String(localized: "Foudre")
        case "inferno": String(localized: "Inferno")
        case "phenix": String(localized: "Phénix")
        case "cyber": String(localized: "Cyber")
        case "samourai": String(localized: "Samouraï")
        case "faucheuse": String(localized: "Faucheuse")
        case "cosmos": String(localized: "Cosmos")
        case "mythique": String(localized: "Mythique")
        default: id
        }
    }
}

/// The choice of one's decoration (specs/api/chat-decorations.md), opened from the user's own profile in the Messagerie:
/// the ones the server has around the user's own photo, « Aucune », the current one marked. A decoration is unique in an
/// organisation: the ones others wear are greyed, with their wearer's photo and name when the user knows of them and
/// « déjà prise » otherwise. The directory is read again on the `profile` event, so the grid follows who takes and frees one.
struct DecorationPickerSheet: View {
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var busy = false
    @State private var notice: String?

    private var chat: ChatStore { store.chat }
    private let columns = [GridItem(.adaptive(minimum: 104), spacing: 8, alignment: .top)]

    var body: some View {
        let mine = chat.myDecoration
        let cells = DecorationPicker.cells(
            available: chat.decorationChoices, mine: mine, directory: DecorationStore.shared.directory, userId: chat.userId)
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                IconButton(symbol: "xmark", label: String(localized: "Fermer")) { dismiss() }
                    .accessibilityIdentifier("decorationCloseButton")
                Text("Décoration")
                    .plimailFont(22, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .padding(.leading, 4)
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 4)
            ScrollView {
                VStack(spacing: 16) {
                    LazyVGrid(columns: columns, spacing: 12) {
                        ForEach(cells) { cell in
                            cellView(cell)
                        }
                    }
                    if let notice {
                        Text(notice)
                            .plimailFont(14)
                            .foregroundStyle(Color.warningInk)
                            .accessibilityIdentifier("decorationNotice")
                    }
                    Button {
                        Task { await choose(nil) }
                    } label: {
                        Text("Aucune")
                            .plimailFont(16, weight: .semibold)
                            .foregroundStyle(Color.ink)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 12))
                            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.line, lineWidth: 1))
                    }
                    .buttonStyle(.plain)
                    .disabled(mine == nil || busy)
                    .opacity(mine == nil ? 0.5 : 1)
                    .accessibilityIdentifier("decorationNone")
                }
                .padding(16)
            }
        }
        .background(Color.canvas.ignoresSafeArea())
        .presentationBackground(Color.canvas)
        .task { await DecorationStore.shared.reload(enabled: chat.features.decorations) }
        // The server lost its images: the choice goes with them.
        .onChange(of: chat.decorationChoices.isEmpty) { _, none in if none { dismiss() } }
    }

    private func cellView(_ cell: DecorationCell) -> some View {
        let wearer: ChatMember? = {
            if case .taken(let by) = cell.state { return chat.person(by) }
            return nil
        }()
        let isTaken: Bool = { if case .taken = cell.state { return true }; return false }()
        let isMine = cell.state == .mine
        let name = DecorationNames.name(cell.id)
        let caption: String = {
            guard isTaken else { return "" }
            if let wearer { return wearer.name }
            return String(localized: "Déjà prise")
        }()
        let label: String = {
            guard isTaken else { return name }
            if let wearer { return String(localized: "\(name), portée par \(wearer.name)") }
            return String(localized: "\(name), déjà prise")
        }()
        return Button {
            Task { await choose(cell.id) }
        } label: {
            VStack(spacing: 4) {
                photo(for: cell, wearer: wearer)
                    .frame(width: 56, height: 56)
                    .decorated(id: cell.id, size: 56)
                    .frame(width: 104, height: 104)
                    .opacity(isTaken ? 0.45 : 1)
                    .overlay(alignment: .topTrailing) {
                        if isMine {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.system(size: 20))  // fixed: the badge does not grow with the text
                                .foregroundStyle(Color.info, Color.canvas)
                                .accessibilityHidden(true)
                        }
                    }
                Text(name).plimailFont(14, weight: isMine ? .semibold : .regular).foregroundStyle(Color.ink).lineLimit(1)
                Text(caption.isEmpty ? " " : caption).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1)
            }
            .frame(maxWidth: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(!cell.isChoosable || busy)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isButton)
        .accessibilityAddTraits(isMine ? .isSelected : [])
        .accessibilityIdentifier("decoration-\(cell.id)")
    }

    /// The photo (or the initial) shown inside a ring: the user's own, the wearer's of a decoration taken by somebody the
    /// user knows of, a grey disc for one worn by a stranger.
    @ViewBuilder
    private func photo(for cell: DecorationCell, wearer: ChatMember?) -> some View {
        let stranger: Bool = { if case .taken = cell.state { return wearer == nil }; return false }()
        if stranger {
            Circle().fill(Color.surface2)
        } else if let path = chat.photoPath(of: wearer?.id ?? chat.userId) {
            ChatImage(path: path).clipShape(Circle())
        } else {
            InitialAvatar(initial: wearer?.initial ?? ProfileIdentity.initial(store), size: 56)
        }
    }

    private func choose(_ id: String?) async {
        guard !busy else { return }
        busy = true
        notice = nil
        let outcome = await chat.wearDecoration(id)
        busy = false
        switch outcome {
        case .worn:
            break
        case .taken(let by):
            if let who = chat.person(by) {
                notice = String(localized: "\(who.name) vient de la prendre.")
            } else {
                notice = String(localized: "Elle vient d’être prise par quelqu’un d’autre.")
            }
        case .unavailable:
            dismiss()
        case .failed:
            notice = String(localized: "La décoration n’a pas pu être changée.")
        }
    }
}
