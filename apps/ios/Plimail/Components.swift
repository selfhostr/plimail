import PlimailKit
import PlimailWidgetData
import SwiftUI

// The pieces the screens of docs/design/mobile share.

/// The large title of a tab: 30 pt semibold.
struct ScreenTitle: View {
    let text: String
    var identifier: String?
    /// 30 pt at the default text size, larger with the user's Dynamic Type setting.
    @ScaledMetric private var size: CGFloat

    init(text: String, identifier: String? = nil, size: CGFloat = 30) {
        self.text = text
        self.identifier = identifier
        _size = ScaledMetric(wrappedValue: size, relativeTo: .largeTitle)
    }

    var body: some View {
        Text(text)
            .font(.system(size: size, weight: .semibold))
            .kerning(-0.3)
            .lineLimit(1)
            .truncationMode(.tail)
            .foregroundStyle(Color.ink)
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier(identifier ?? "")
    }
}

/// A small grey heading above a group of rows ("Aujourd'hui", a contact letter).
struct SectionLabel: View {
    let text: String
    var top: CGFloat = 10
    var weight: Font.Weight = .medium

    var body: some View {
        Text(text)
            .plimailFont(13, weight: weight)
            .foregroundStyle(Color.ink2)
            .padding(.horizontal, 16)
            .padding(.top, top)
            .padding(.bottom, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Rows on the raised surface, in a rounded box.
struct Card<Content: View>: View {
    var radius: CGFloat = 14
    @ViewBuilder let content: Content

    var body: some View {
        VStack(spacing: 0) { content }
            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: radius))
            .overlay(RoundedRectangle(cornerRadius: radius).stroke(Color.line, lineWidth: 1))
            .clipShape(RoundedRectangle(cornerRadius: radius))
    }
}

/// The line under a row.
struct RowDivider: View {
    var body: some View {
        Rectangle().fill(Color.line).frame(height: 1)
    }
}

/// The two letters of an account on its colour.
struct AccountChip: View {
    let account: MailAccount
    /// The mockups' size (32 in the list's header, 24 in the mailboxes), scaled with Dynamic Type.
    @ScaledMetric private var size: CGFloat

    init(account: MailAccount, size: CGFloat) {
        self.account = account
        _size = ScaledMetric(wrappedValue: size, relativeTo: .body)
    }

    var body: some View {
        Text(account.initials)
            // 12 pt in 32, 10 pt in 24 (Inbox.dc.html, Mailboxes.dc.html), a bit above that when scaled.
            .font(.system(size: size * (size < 30 ? 0.42 : 0.375), weight: .semibold))
            .foregroundStyle(Color.onAccent)
            .frame(width: size, height: size)
            .background(Color(accountHex: account.color) ?? Color.info, in: Circle())
    }
}

/// A person's first letter in a grey circle.
struct InitialAvatar: View {
    let initial: String
    var size: CGFloat = 40
    var background = Color.selected

    var body: some View {
        Text(initial)
            .font(.system(size: size * 0.38, weight: .semibold))
            .foregroundStyle(Color.ink)
            .frame(width: size, height: size)
            .background(background, in: Circle())
            .accessibilityHidden(true)
    }
}

/// The search box of the lists.
struct SearchField: View {
    @Binding var text: String
    let prompt: String
    var identifier = "searchField"

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").plimailFont(14, weight: .semibold)
            TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Color.ink2))
                .plimailFont(15)
                .foregroundStyle(Color.ink)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                .accessibilityLabel("Rechercher")
                .accessibilityIdentifier(identifier)
            if !text.isEmpty {
                Button { text = "" } label: {
                    Image(systemName: "xmark.circle.fill").plimailFont(15)
                        .frame(width: 32, height: 40)
                }
                .accessibilityLabel("Effacer")
            }
        }
        .foregroundStyle(Color.ink2)
        .padding(.horizontal, 12)
        .frame(minHeight: 40)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 12))
    }
}

/// A filter chip: filled when chosen ("Toutes", "Contacts", "Collectés").
struct FilterChip: View {
    let title: String
    let selected: Bool
    var height: CGFloat = 32
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .plimailFont(13, weight: selected ? .semibold : .regular)
                .lineLimit(1)
                .padding(.horizontal, 12)
                .frame(minHeight: height)
                .foregroundStyle(selected ? Color.onPrimary : Color.ink)
                .background(selected ? Color.primaryFill : Color.surface2, in: Capsule())
                .frame(minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// The round icon buttons of the headers: 44 pt.
struct IconButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 20
    var color = Color.ink
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).plimailFont(size)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .foregroundStyle(color)
        .accessibilityLabel(label)
    }
}

/// The new-thing button at the bottom right ("Nouveau message", "Nouvel événement", "Nouveau contact"): a rounded
/// rectangle with its symbol and label, above the bar. When the list scrolls down it shrinks, animated, to the
/// 56 pt symbol alone and drops to the bottom with the bar; scrolling back up brings the label back. Without a
/// `title` it is the 56 pt square at all times.
struct FloatingButton: View {
    let symbol: String
    let title: String?
    let label: String
    var expanded: Bool?
    let action: () -> Void
    @Environment(ShellChrome.self) private var chrome: ShellChrome?
    @State private var titleWidth: CGFloat = 0

    init(symbol: String, title: String?, label: String, expanded: Bool? = nil, action: @escaping () -> Void) {
        self.symbol = symbol
        self.title = title
        self.label = label
        self.expanded = expanded
        self.action = action
    }

    private var showsTitle: Bool { title != nil && (expanded ?? !(chrome?.scrolledDown ?? false)) }

    /// Above the bar while it is shown; at the bottom, over the home indicator's margin, when it is hidden.
    private var bottomInset: CGFloat {
        guard let chrome else { return 16 }
        return chrome.barVisible ? ShellBar.contentHeight + 16 : 6
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 0) {
                Image(systemName: symbol).font(.system(size: 22, weight: .semibold))
                if let title {
                    Text(title)
                        .plimailFont(15, weight: .semibold)
                        .lineLimit(1)
                        .fixedSize()
                        .background(
                            GeometryReader { proxy in Color.clear.preference(key: TitleWidthKey.self, value: proxy.size.width) }
                        )
                        .padding(.leading, 10)
                        .frame(width: showsTitle ? titleWidth + 10 : 0, alignment: .leading)
                        .clipped()
                        .opacity(showsTitle ? 1 : 0)
                }
            }
            .onPreferenceChange(TitleWidthKey.self) { titleWidth = $0 }
            .padding(.leading, showsTitle ? 16 : 17)
            .padding(.trailing, showsTitle ? 20 : 17)
            .frame(height: 56)
            .foregroundStyle(Color.onPrimary)
            .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 18))
            .shadow(color: .black.opacity(0.55), radius: 8, y: 6)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .padding(.trailing, 16)
        .padding(.bottom, bottomInset)
        .animation(.easeInOut(duration: 0.22), value: showsTitle)
        .animation(.easeInOut(duration: 0.22), value: bottomInset)
    }
}

private struct TitleWidthKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}

/// The message at the bottom of the screen, with "Annuler" when the action can be undone.
struct ToastView: View {
    let toast: MailStore.Toast
    let undo: () -> Void

    var body: some View {
        HStack(spacing: 12) {
            Text(toast.text)
                .plimailFont(14)
                .foregroundStyle(toast.isError ? Color.warningInk : Color.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier("toastText")
            if toast.canUndo {
                Button("Annuler", action: undo)
                    .plimailFont(14, weight: .semibold)
                    .foregroundStyle(Color.info)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("toastUndo")
            }
        }
        .padding(.horizontal, 16)
        .frame(minHeight: 48)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(Color.lineStrong, lineWidth: 1))
        .padding(.horizontal, 16)
        .padding(.bottom, 8)
    }
}

/// A placeholder in the middle of an empty or failed list: a symbol, the text, and "Réessayer" after a failure.
struct EmptyState: View {
    let text: String
    var symbol: String?
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 12) {
            if let symbol {
                Image(systemName: symbol)
                    .plimailFont(30, weight: .light)
                    .foregroundStyle(Color.ink3)
                    .accessibilityHidden(true)
            }
            Text(text)
                .plimailFont(15)
                .foregroundStyle(Color.ink2)
                .multilineTextAlignment(.center)
            if let retry {
                Button("Réessayer", action: retry)
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.info)
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityIdentifier("retryButton")
            }
        }
        .padding(32)
    }
}

private struct TimeFormatKey: EnvironmentKey {
    static let defaultValue = TimeFormat.auto
}

extension EnvironmentValues {
    /// The user's clock (Réglages › Apparence › Format de l'heure), set once over the signed-in screens.
    var timeFormat: TimeFormat {
        get { self[TimeFormatKey.self] }
        set { self[TimeFormatKey.self] = newValue }
    }
}

extension Date {
    /// "10:42" today, "Hier", the weekday within the week ("Lun."), then the day and month.
    func listLabel(_ format: TimeFormat) -> String {
        let calendar = Calendar.current
        if calendar.isDateInToday(self) { return format.time(self) }
        if calendar.isDateInYesterday(self) { return String(localized: "Hier") }
        if let days = calendar.dateComponents([.day], from: self, to: .now).day, days < 7 {
            return formatted(.dateTime.weekday(.abbreviated)).capitalized
        }
        return formatted(.dateTime.day().month(.abbreviated))
    }

    /// "aujourd'hui 10:42", "hier 18:03", else "2 déc. 2026 18:03".
    func readLabel(_ format: TimeFormat) -> String {
        let calendar = Calendar.current
        let time = format.time(self)
        if calendar.isDateInToday(self) { return String(localized: "aujourd'hui \(time)") }
        if calendar.isDateInYesterday(self) { return String(localized: "hier \(time)") }
        return "\(formatted(.dateTime.day().month(.abbreviated).year())) \(time)"
    }
}

extension String {
    /// The first letter in capitals ("mercredi 3 décembre" → "Mercredi 3 décembre").
    var capitalizedFirst: String { prefix(1).uppercased() + dropFirst() }
}

/// The one capsule at the top of Courrier and Contacts (mockups Main / Recherche): 48 pt high, on the 16 margins. At
/// rest it holds the menu on the left and the prompt, a tap anywhere else opening the search; while searching, a back
/// arrow takes the menu's place, the field is live and a cross clears it.
struct SearchCapsule: View {
    let prompt: String
    var menuLabel = String(localized: "Boîtes et dossiers")
    /// Courrier opens its boxes from the menu; Contacts has none and shows a magnifier there.
    var hasMenu = true
    var menuIdentifier = "mailboxesButton"
    var tapIdentifier = "searchButton"
    var fieldIdentifier = "searchField"
    @Binding var text: String
    let active: Bool
    var focus: FocusState<Bool>.Binding
    let onMenu: () -> Void
    let onOpen: () -> Void
    let onBack: () -> Void
    var onSubmit: () -> Void = {}

    var body: some View {
        HStack(spacing: 0) {
            if active {
                Button(action: onBack) {
                    Image(systemName: "arrow.left").plimailFont(20)
                        .foregroundStyle(Color.ink)
                        .frame(width: 48, height: 48)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("Retour")
                .accessibilityIdentifier("searchCancelButton")
                TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Color.ink2))
                    .plimailFont(16)
                    .foregroundStyle(Color.ink)
                    .autocorrectionDisabled()
                    .textInputAutocapitalization(.never)
                    .submitLabel(.search)
                    .focused(focus)
                    .onSubmit(onSubmit)
                    .accessibilityLabel("Rechercher")
                    .accessibilityIdentifier(fieldIdentifier)
                if !text.isEmpty {
                    Button { text = "" } label: {
                        Image(systemName: "xmark").plimailFont(16)
                            .foregroundStyle(Color.ink2)
                            .frame(width: 48, height: 48)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Effacer")
                }
            } else {
                if hasMenu {
                    Button(action: onMenu) {
                        Image(systemName: "line.3.horizontal").plimailFont(20)
                            .foregroundStyle(Color.ink)
                            .frame(width: 48, height: 48)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(menuLabel)
                    .accessibilityIdentifier(menuIdentifier)
                } else {
                    Image(systemName: "magnifyingglass").plimailFont(18)
                        .foregroundStyle(Color.ink2)
                        .frame(width: 48, height: 48)
                        .accessibilityHidden(true)
                }
                Button(action: onOpen) {
                    Text(prompt).plimailFont(16)
                        .foregroundStyle(Color.ink2)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(prompt)
                .accessibilityIdentifier(tapIdentifier)
            }
        }
        .padding(.trailing, active ? 0 : 16)
        .frame(height: 48)
        .background(Color.surface2, in: RoundedRectangle(cornerRadius: 24))
        .padding(.horizontal, 16)
        .padding(.top, 4)
    }
}

/// The bar at the top of the full-screen editors (a message, an event, a contact): the round cross that closes on
/// the left, the title in the middle, the filled round button that sends or saves on the right. One component, so
/// the three look and sit the same.
struct EditorHeader<Center: View>: View {
    let close: () -> Void
    var closeIdentifier = "closeEditorButton"
    /// "arrow.up" to send, "checkmark" to save.
    let confirmSymbol: String
    let confirmLabel: String
    let confirmIdentifier: String
    /// False while the editor lacks what it needs (a recipient, a title): the button is dimmed and off.
    let canConfirm: Bool
    /// The send or the save is under way: a spinner in place of the symbol.
    let busy: Bool
    let confirm: () -> Void
    @ViewBuilder let center: Center

    var body: some View {
        HStack {
            Button(action: close) {
                Image(systemName: "xmark")
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(width: 36, height: 36)
                    .background(Color.surface2, in: Circle())
                    .frame(width: 44, height: 44)
            }
            .accessibilityLabel("Fermer")
            .accessibilityIdentifier(closeIdentifier)
            Spacer()
            center
            Spacer()
            Button(action: confirm) {
                Group {
                    if busy {
                        ProgressView().tint(Color.onPrimary)
                    } else {
                        Image(systemName: confirmSymbol).plimailFont(18, weight: .semibold)
                    }
                }
                .foregroundStyle(Color.onPrimary)
                .frame(width: 44, height: 44)
                .background(Color.primaryFill, in: Circle())
            }
            .disabled(busy || !canConfirm)
            .opacity(canConfirm ? 1 : 0.4)
            .accessibilityLabel(confirmLabel)
            .accessibilityIdentifier(confirmIdentifier)
        }
        .padding(.horizontal, 8)
        .padding(.top, 12)
        .padding(.bottom, 6)
    }
}

extension EditorHeader where Center == EditorTitle {
    init(
        title: String, close: @escaping () -> Void, closeIdentifier: String = "closeEditorButton",
        confirmSymbol: String = "checkmark", confirmLabel: String, confirmIdentifier: String, canConfirm: Bool,
        busy: Bool, confirm: @escaping () -> Void
    ) {
        self.init(
            close: close, closeIdentifier: closeIdentifier, confirmSymbol: confirmSymbol, confirmLabel: confirmLabel,
            confirmIdentifier: confirmIdentifier, canConfirm: canConfirm, busy: busy, confirm: confirm
        ) { EditorTitle(text: title) }
    }
}

/// The title in the middle of an editor's bar.
struct EditorTitle: View {
    let text: String

    var body: some View {
        Text(text)
            .plimailFont(17, weight: .semibold)
            .foregroundStyle(Color.ink)
            .lineLimit(1)
            .accessibilityAddTraits(.isHeader)
    }
}

/// A row of an editor, as in the composer: the label in grey on the left, the field, a line under it.
struct EditorRow<Content: View>: View {
    var label: String?
    var labelWidth: CGFloat = 44
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 10) {
            if let label {
                Text(label)
                    .plimailFont(15)
                    .foregroundStyle(Color.ink2)
                    .frame(minWidth: labelWidth, alignment: .leading)
                    .accessibilityHidden(true)
            }
            content
        }
        .frame(minHeight: 48)
        .overlay(alignment: .bottom) { RowDivider() }
    }
}

/// A plain text field of an editor row: the app's font and ink, the prompt in the faint ink.
struct EditorTextField: View {
    let prompt: String
    @Binding var text: String
    var size: CGFloat = 15
    var weight: Font.Weight = .regular

    var body: some View {
        TextField("", text: $text, prompt: Text(prompt).foregroundStyle(Color.ink3))
            .plimailFont(size, weight: weight)
            .foregroundStyle(Color.ink)
            .accessibilityLabel(prompt)
    }
}
