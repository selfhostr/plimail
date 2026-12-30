import PlimailKit
import SwiftUI

/// The folders of an account drawn as their levels, in the menu and in the « Déplacer vers » pickers: a line per
/// level above, the leaf name, the unread count, and a chevron for a folder that has folders.
struct FolderTreeRow: View {
    let row: FolderTree.Row
    let title: String
    var symbol = "folder"
    var selected = false
    var showsCount = true
    /// False in a picker, for a folder that cannot receive: greyed, and a tap only opens or closes it.
    var choosable = true
    /// The width of the list, which decides how far the levels step in.
    let width: CGFloat
    let identifier: String
    let expandIdentifier: String
    var menu: (() -> [MenuSection])?
    var choose: () -> Void = {}
    let toggle: () -> Void

    @ScaledMetric private var iconWidth: CGFloat = 20
    /// What the name keeps at any depth.
    @ScaledMetric private var nameWidth: CGFloat = 130

    private var step: CGFloat {
        let fixed: CGFloat = 16 + 12 + 12 + 44 + 30
        let room = width - fixed - iconWidth - nameWidth
        return CGFloat(FolderTree.indent(depth: row.depth, room: Double(room)))
    }

    /// A level that holds no mail opens or closes on its name.
    private var opensMail: Bool { row.node.mailbox != nil && choosable }

    var body: some View {
        HStack(spacing: 0) {
            name
            if row.hasChildren {
                chevron
            } else {
                Color.clear.frame(width: 44, height: 1)
            }
        }
        .background(alignment: .leading) { guides }
        .background(selected ? Color.selected : Color.clear, in: RoundedRectangle(cornerRadius: 10))
        .padding(.horizontal, 8)
    }

    // A tap gesture rather than a Button: a Button would also fire at the end of the long press that opens the
    // folder's menu (themedContextMenu).
    private var name: some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).plimailFont(17)
                .foregroundStyle(selected ? Color.ink : Color.ink2)
                .frame(width: iconWidth)
            Text(title)
                .plimailFont(15, weight: selected || row.isOpen ? .semibold : .regular)
                .foregroundStyle(choosable || row.node.mailbox == nil ? Color.ink : Color.ink2)
                .lineLimit(1)
            Spacer(minLength: 0)
            if showsCount, row.badge > 0 {
                Text("\(row.badge)").plimailFont(13).foregroundStyle(Color.ink2).fixedSize()
            }
        }
        .padding(.leading, 12 + CGFloat(row.depth) * step)
        .frame(minHeight: 44)
        .contentShape(Rectangle())
        .onTapGesture(perform: tapped)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityValue(spokenState)
        .accessibilityAction { tapped() }
        .accessibilityIdentifier(identifier)
        .themedContextMenu(isEnabled: menu != nil) { menu?() ?? [] }
    }

    private var chevron: some View {
        Button(action: toggle) {
            FolderChevron(isOpen: row.isOpen)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(row.isOpen ? String(localized: "Fermer « \(title) »") : String(localized: "Ouvrir « \(title) »"))
        .accessibilityIdentifier(expandIdentifier)
    }

    private var guides: some View {
        HStack(spacing: 0) {
            ForEach(0..<row.depth, id: \.self) { _ in
                Rectangle().fill(Color.ink2.opacity(0.3)).frame(width: 1).frame(width: step)
            }
        }
        .padding(.leading, 12)
        .accessibilityHidden(true)
    }

    private var spokenState: String {
        let number = row.depth + 1
        let level = String(localized: "Niveau \(number)")
        guard row.hasChildren else { return level }
        let state = row.isOpen ? String(localized: "Ouvert") : String(localized: "Fermé")
        return "\(level), \(state)"
    }

    private func tapped() {
        if opensMail {
            choose()
        } else if row.hasChildren {
            toggle()
        }
    }
}

/// Points right when closed, down when open.
struct FolderChevron: View {
    let isOpen: Bool

    var body: some View {
        Image(systemName: "chevron.right")
            .plimailFont(13, weight: .semibold)
            .foregroundStyle(Color.ink2)
            .rotationEffect(.degrees(isOpen ? 90 : 0))
    }
}

/// An account's folders in a « Déplacer vers » picker: closed at first, but the path to where the mail is.
struct FolderPickerRows: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let tree: FolderTree
    let accountId: String
    var reveal: String?
    /// Lines under the rows, for a card that has none of its own.
    var divided = false
    let choosable: (Mailbox) -> Bool
    let pick: (Mailbox) -> Void
    @State private var expansion = FolderExpansion()
    @State private var width: CGFloat = 390
    @State private var revealed = false

    /// What cannot receive stays out, unless folders under it may: greyed then, to open it.
    private var rows: [FolderTree.Row] {
        tree.rows(open: expansion.openFolders(accountId)).filter { row in
            row.hasChildren || row.node.mailbox.map(choosable) == true
        }
    }

    var body: some View {
        ForEach(rows) { row in
            FolderTreeRow(
                row: row, title: row.node.mailbox.map { $0.role == .other ? row.node.name : $0.title } ?? row.node.name,
                symbol: row.node.mailbox.map { MailboxesSheet.symbol($0) } ?? "folder",
                showsCount: false, choosable: row.node.mailbox.map(choosable) ?? false, width: width,
                identifier: "moveTo-\(row.node.path)", expandIdentifier: "moveExpand-\(row.node.path)",
                choose: {
                    if let mailbox = row.node.mailbox { pick(mailbox) }
                },
                toggle: { toggle(row.node.path) }
            )
            .padding(.vertical, 2)
            .overlay(alignment: .bottom) {
                if divided { RowDivider() }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        }
        // On each row that appears, so only the first time: what the user closes stays closed.
        .onAppear {
            guard !revealed else { return }
            revealed = true
            if let reveal { expansion.reveal(reveal, accountId: accountId, in: tree) }
        }
    }

    private func toggle(_ path: String) {
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            expansion.toggle(path, accountId: accountId, in: tree)
        }
    }
}
