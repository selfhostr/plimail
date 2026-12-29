import PlimailKit
import PlimailWidgetData
import SwiftUI

// The pieces the screens of the mobile mockups share.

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

/// The title of the Agenda and Messagerie headers ("Décembre", "Messagerie"): 22 pt semibold, one line. Both screens
/// draw it with this view so that the two cannot drift apart.
struct TabHeaderTitle: View {
    let text: String
    var identifier: String?

    var body: some View {
        Text(text)
            .plimailFont(22, weight: .semibold)
            .foregroundStyle(Color.ink)
            .lineLimit(1)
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
    /// The small warning dot of an account whose last sync failed, as in the mailboxes.
    var alert = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title)
                    .plimailFont(13, weight: selected ? .semibold : .regular)
                    .lineLimit(1)
                if alert {
                    Circle().fill(Color.warning).frame(width: 6, height: 6)
                        .accessibilityLabel("Erreur de connexion")
                }
            }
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
    /// On a round ground, as the editors' cross: what must be seen over anything.
    var filled = false
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).plimailFont(size, weight: filled ? .semibold : .regular)
                .frame(width: 36, height: 36)
                .background(filled ? Color.surface2 : Color.clear, in: Circle())
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .foregroundStyle(color)
        .accessibilityLabel(label)
    }
}

/// The way back at the left of the top line of a pushed screen: an open mail, an open conversation.
struct BackButton: View {
    var identifier = "backButton"
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: "chevron.left")
                .font(.system(size: 19, weight: .semibold))
                .foregroundStyle(Color.ink)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Retour")
        .accessibilityIdentifier(identifier)
    }
}

/// Keeps the swipe back from the left edge on a screen that hides the navigation bar: the system bar that carries
/// the gesture is hidden, and its own delegate then refuses it.
/// Only while the screen is there and has a screen under it: a swipe that begins on the last screen of the stack leaves the
/// whole stack deaf to every touch, until the app is closed.
struct PopGestureEnabler: UIViewControllerRepresentable {
    func makeUIViewController(context: Context) -> UIViewController { Probe() }
    func updateUIViewController(_ controller: UIViewController, context: Context) {}

    private final class Probe: UIViewController, UIGestureRecognizerDelegate {
        private weak var gesture: UIGestureRecognizer?
        private weak var stack: UINavigationController?
        private weak var before: (any UIGestureRecognizerDelegate)?

        override func viewDidAppear(_ animated: Bool) {
            super.viewDidAppear(animated)
            guard let found = navigationController?.interactivePopGestureRecognizer, found.delegate !== self else { return }
            (gesture, stack, before) = (found, navigationController, found.delegate)
            found.delegate = self
            found.isEnabled = true
        }

        override func viewDidDisappear(_ animated: Bool) {
            super.viewDidDisappear(animated)
            if gesture?.delegate === self { gesture?.delegate = before }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let stack else { return false }
            return stack.viewControllers.count > 1 && stack.transitionCoordinator == nil
        }
    }
}

/// The new-thing button at the bottom right (a message, an event, a contact): a round « + » above the bar. It keeps its
/// place and its size while the list scrolls.
struct FloatingButton: View {
    let label: String
    let action: () -> Void
    @Environment(ShellPage.self) private var page: ShellPage?

    private var bottomInset: CGFloat { page?.hasBar == true ? ShellBar.contentHeight + 16 : 16 }

    var body: some View {
        Button(action: action) {
            Image(systemName: "plus").font(.system(size: 22, weight: .semibold))
                .foregroundStyle(Color.onPrimary)
                .frame(width: 56, height: 56)
                .background(Color.primaryFill, in: Circle())
                .shadow(color: .black.opacity(0.3), radius: 8, y: 4)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .padding(.trailing, 16)
        .padding(.bottom, bottomInset)
    }
}

/// The message at the bottom of the screen, with "Annuler" when the action can be undone. Dark on a light
/// screen and light on a dark one, so it reads apart from the list under it; a swipe down sends it away at once.
/// With "Annuler", a ring around its icon empties over the undo window.
struct ToastView: View {
    let toast: MailStore.Toast
    let undo: () -> Void
    var dismiss: () -> Void = {}
    /// How long the toast stays: the ring empties over this time.
    var seconds: Double = MailStore.undoSeconds

    @State private var drag: CGFloat = 0
    @State private var remaining: CGFloat = 1

    var body: some View {
        HStack(spacing: 12) {
            if toast.isError {
                Image(systemName: "exclamationmark.circle.fill")
                    .plimailFont(17)
                    .foregroundStyle(Color.warning)
                    .accessibilityHidden(true)
            }
            Text(toast.text)
                .plimailFont(15)
                .foregroundStyle(Color.onPrimary)
                .lineLimit(toast.stays ? 10 : 2)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, toast.stays ? 12 : 0)
                .accessibilityIdentifier("toastText")
            if toast.stays {
                Button(action: dismiss) {
                    Image(systemName: "xmark")
                        .plimailFont(13, weight: .semibold)
                        .foregroundStyle(Color.onPrimary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(String(localized: "Fermer"))
                .accessibilityIdentifier("toastClose")
            }
            if toast.canUndo {
                Button(action: undo) {
                    HStack(spacing: 7) {
                        // The ring empties over the whole undo window, so the time left shows where the tap is.
                        ZStack {
                            Circle().stroke(Color.onPrimary.opacity(0.22), lineWidth: 2.5)
                            Circle()
                                .trim(from: 0, to: remaining)
                                .stroke(Color.onPrimary, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                                .rotationEffect(.degrees(-90))
                            Image(systemName: "arrow.uturn.backward")
                                .plimailFont(13, weight: .semibold)
                                .foregroundStyle(Color.onPrimary)
                        }
                        .frame(width: 34, height: 34)
                        .accessibilityHidden(true)
                        Text("Annuler")
                            .plimailFont(15, weight: .semibold)
                            .foregroundStyle(Color.onPrimary)
                    }
                    .padding(.leading, 4)
                    .padding(.trailing, 12)
                    .frame(minHeight: 46)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("toastUndo")
            }
        }
        .padding(.leading, 18)
        .padding(.trailing, toast.canUndo || toast.stays ? 6 : 18)
        .frame(minHeight: 56)
        .background(Color.primaryFill, in: RoundedRectangle(cornerRadius: 28))
        .shadow(color: .black.opacity(0.25), radius: 8, y: 6)
        .onAppear {
            guard toast.canUndo else { return }
            withAnimation(.linear(duration: seconds)) { remaining = 0 }
        }
        .padding(.horizontal, 12)
        .padding(.bottom, 8)
        .offset(y: max(drag, 0))
        .opacity(1 - Double(min(max(drag, 0) / 120, 0.6)))
        .gesture(
            DragGesture(minimumDistance: 6)
                .onChanged { drag = $0.translation.height }
                .onEnded { value in
                    if value.translation.height > 36 || value.predictedEndTranslation.height > 90 {
                        dismiss()
                    } else {
                        withAnimation(.spring(duration: 0.25)) { drag = 0 }
                    }
                })
        .accessibilityAction(named: String(localized: "Fermer")) { dismiss() }
    }
}

/// Under the status bar while a mail may have left, or was refused, after its composer was closed (`MailStore.doubtful`): the way back to the whole message.
struct DoubtBar: View {
    @Environment(MailStore.self) private var store
    /// Asked first: the message is kept nowhere else.
    @State private var discarding = false
    @State private var showingAll = false

    var body: some View {
        if let message = store.doubtful.first {
            HStack(spacing: 4) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(message.draft.subject.isEmpty ? String(localized: "(sans objet)") : message.draft.subject)
                        .plimailFont(14, weight: .semibold).foregroundStyle(Color.ink).lineLimit(1)
                    Text(message.failure ?? HeldSend.unknown.text)
                        .plimailFont(13).foregroundStyle(Color.ink2).lineLimit(3)
                    if store.doubtful.count > 1 {
                        Button(LocalDraft.seeAll(store.doubtful.count).text) { showingAll = true }
                            .plimailFont(13, weight: .medium)
                            .foregroundStyle(Color.info)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("doubtBarAll")
                    }
                }
                Spacer(minLength: 0)
                Button(HeldSend.reopen.text) { store.reopenDoubtful(message) }
                    .plimailFont(14, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("doubtBarReopen")
                Button {
                    discarding = true
                } label: {
                    Image(systemName: "xmark").plimailFont(15).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel("Abandonner")
                .accessibilityIdentifier("doubtBarClose")
            }
            .buttonStyle(.plain)
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .padding(.vertical, 4)
            .background(Color.warning.opacity(0.18))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("doubtBar")
            .sheet(isPresented: $showingAll) { KeptMessagesView(canReopen: true) }
            .themedConfirmation(
                String(localized: "Abandonner ce message ?"), isPresented: $discarding, cancel: String(localized: "Garder")
            ) {
                [
                    MenuAction(title: String(localized: "Abandonner"), role: .destructive, identifier: "doubtBarDiscard") {
                        store.forgetDoubtful(message)
                    }
                ]
            }
        }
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
    /// A button at the right end while the capsule is at rest (Courrier: the contacts).
    var trailing: Trailing?

    struct Trailing {
        let symbol: String
        let label: String
        let identifier: String
        let action: () -> Void
    }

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
                if let trailing {
                    Button(action: trailing.action) {
                        Image(systemName: trailing.symbol).plimailFont(20)
                            .foregroundStyle(Color.ink)
                            .frame(width: 48, height: 48)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel(trailing.label)
                    .accessibilityIdentifier(trailing.identifier)
                }
            }
        }
        .padding(.trailing, active || trailing != nil ? 0 : 16)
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

// MARK: Menus in the app's theme

/// One choice of a themed menu or action sheet.
struct MenuAction {
    enum Role { case normal, destructive }

    let title: String
    var subtitle: String?
    var symbol: String?
    /// A colour dot in the icon's place: an account, a calendar.
    var dot: Color?
    /// The current choice, ticked on the right.
    var checked = false
    var role = Role.normal
    var enabled = true
    /// For the UI tests; the title stands in without one.
    var identifier: String?
    let action: () -> Void
}

/// The keyboard of whatever field has it, wherever the field is.
@MainActor
enum Keyboard {
    static func close() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
    }
}

/// Choices that go together: a thin line, or the section's title, sets them apart from the next.
struct MenuSection {
    var title: String?
    var actions: [MenuAction]

    init(_ actions: [MenuAction]) {
        self.actions = actions
    }

    init(_ title: String, _ actions: [MenuAction]) {
        self.title = title
        self.actions = actions
    }
}

/// Shows the themed menus and action sheets in a window of their own over the app, so that one opens the same over a
/// screen, a sheet or a toolbar, and the app's own presentations (a sheet, the keyboard) stay as they are under it.
@MainActor @Observable
final class MenuPresenter {
    static let shared = MenuPresenter()

    enum Style {
        /// Under or over the button it came from, in screen coordinates.
        case popover(anchor: CGRect)
        /// From the bottom, with "Annuler" apart: what asks to confirm.
        case sheet(title: String?, message: String?, cancel: String?)
    }

    struct Shown: Identifiable {
        let id = UUID()
        let style: Style
        let sections: [MenuSection]
        let onDismiss: (() -> Void)?
    }

    private(set) var shown: Shown?
    /// The top of the keyboard on screen, in screen points; nil while it is down. The keyboard's window sits over the
    /// menu's: a menu stops above it.
    private(set) var keyboardTop: CGFloat?
    @ObservationIgnored private var window: UIWindow?

    private init() {
        NotificationCenter.default.addObserver(
            forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main
        ) { note in
            guard let frame = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? CGRect else { return }
            let top = frame.minY < UIScreen.main.bounds.height ? frame.minY : nil
            MainActor.assumeIsolated { MenuPresenter.shared.keyboardTop = top }
        }
    }

    func present(_ style: Style, sections: [MenuSection], onDismiss: (() -> Void)? = nil) {
        let sections = sections.filter { !$0.actions.isEmpty }
        guard !sections.isEmpty, let window = makeWindow() else { return }
        let previous = shown
        // The keyboard's window sits over this one: a sheet from the bottom would hide under it.
        if case .sheet = style {
            Keyboard.close()
        }
        window.isHidden = false
        withAnimation(.snappy(duration: 0.2)) { shown = Shown(style: style, sections: sections, onDismiss: onDismiss) }
        previous?.onDismiss?()
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    /// Closes what is shown; `id` closes it only if it is still that one.
    func dismiss(_ id: UUID? = nil) {
        guard let current = shown, id == nil || id == current.id else { return }
        withAnimation(.snappy(duration: 0.16)) { shown = nil }
        // Hidden once the card has faded; meanwhile the window lets every touch through (MenuWindow).
        Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            if self?.shown == nil { self?.window?.isHidden = true }
        }
        current.onDismiss?()
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    /// The choice's action runs first, as a system dialog's does before its binding goes back to false.
    func choose(_ action: MenuAction) {
        guard let current = shown else { return }
        action.action()
        dismiss(current.id)
    }

    private func makeWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return nil }
        let app = scene.windows.first { $0.isKeyWindow } ?? scene.windows.first
        if window?.windowScene !== scene {
            let made = MenuWindow(windowScene: scene)
            made.isOpen = { [weak self] in self?.shown != nil }
            made.windowLevel = .alert + 1
            made.backgroundColor = .clear
            let host = UIHostingController(rootView: MenuOverlay(presenter: self))
            host.view.backgroundColor = .clear
            made.rootViewController = host
            window = made
        }
        // The app's own light or dark (Réglages › Apparence), not only the system's.
        window?.overrideUserInterfaceStyle = app?.traitCollection.userInterfaceStyle ?? .unspecified
        return window
    }
}

/// Takes touches only while a menu is open: closing, it fades out without holding the next tap.
private final class MenuWindow: UIWindow {
    var isOpen: () -> Bool = { false }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        isOpen() ? super.hitTest(point, with: event) : nil
    }
}

/// The window's content: the dimmed backdrop that closes on a tap, and the menu or the sheet.
private struct MenuOverlay: View {
    let presenter: MenuPresenter
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        GeometryReader { proxy in
            ZStack(alignment: .topLeading) {
                if let shown = presenter.shown {
                    Color.black.opacity(dimming(shown.style))
                        .contentShape(Rectangle())
                        .onTapGesture { presenter.dismiss(shown.id) }
                        .accessibilityHidden(true)
                        .transition(.opacity)
                    switch shown.style {
                    case .popover(let anchor):
                        MenuPopover(
                            shown: shown, anchor: anchor, bounds: proxy.size, insets: proxy.safeAreaInsets,
                            keyboardTop: presenter.keyboardTop, presenter: presenter)
                            .id(shown.id)
                    case .sheet(let title, let message, let cancel):
                        ActionSheetCard(
                            shown: shown, title: title, message: message, cancel: cancel ?? String(localized: "Annuler"),
                            presenter: presenter)
                            .padding(.bottom, max(proxy.safeAreaInsets.bottom, 12))
                            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .bottom)
                            .transition(.move(edge: .bottom).combined(with: .opacity))
                            .id(shown.id)
                    }
                }
            }
            .frame(width: proxy.size.width, height: proxy.size.height, alignment: .topLeading)
        }
        .ignoresSafeArea()
    }

    private func dimming(_ style: MenuPresenter.Style) -> Double {
        switch style {
        case .popover: scheme == .dark ? 0.35 : 0.12
        case .sheet: scheme == .dark ? 0.55 : 0.3
        }
    }
}

/// The menu card next to its button: under it in the upper part of the screen, over it lower down; on the button's
/// side, so it grows out of it. Too long for the room left, it scrolls.
private struct MenuPopover: View {
    let shown: MenuPresenter.Shown
    let anchor: CGRect
    let bounds: CGSize
    let insets: EdgeInsets
    let keyboardTop: CGFloat?
    let presenter: MenuPresenter
    @ScaledMetric(relativeTo: .body) private var idealWidth: CGFloat = 256
    @State private var appeared = false

    private let gap: CGFloat = 6
    private let margin: CGFloat = 8

    var body: some View {
        let width = min(idealWidth, bounds.width - 2 * margin)
        let trailing = anchor.midX > bounds.width / 2
        let x = min(max(trailing ? anchor.maxX - width : anchor.minX, margin), bounds.width - margin - width)
        let top = max(insets.top, 20) + margin
        let bottom = min(bounds.height - max(insets.bottom, 12), keyboardTop ?? .infinity) - margin
        let roomBelow = bottom - (anchor.maxY + gap)
        let roomAbove = (anchor.minY - gap) - top
        // Under the button in the upper part of the screen, unless the keyboard leaves too little room there.
        let below = anchor.midY < bounds.height * 0.55 ? (roomBelow >= 180 || roomBelow >= roomAbove) : roomAbove < 180 && roomBelow > roomAbove
        let room = below ? roomBelow : roomAbove
        let card = MenuCard(shown: shown, presenter: presenter, maxHeight: max(room, 120))
            .frame(width: width)
            .scaleEffect(appeared ? 1 : 0.6, anchor: UnitPoint(x: trailing ? 1 : 0, y: below ? 0 : 1))
            .opacity(appeared ? 1 : 0)
            .onAppear { withAnimation(.snappy(duration: 0.22, extraBounce: 0.04)) { appeared = true } }
        Group {
            if below {
                card.padding(.top, anchor.maxY + gap)
                    .frame(width: bounds.width, height: bounds.height, alignment: .topLeading)
            } else {
                card.frame(width: bounds.width, height: max(anchor.minY - gap, 0), alignment: .bottomLeading)
            }
        }
        .offset(x: x)
        .transition(.opacity)
    }
}

/// The rows of a menu on the raised surface, rounded, with a soft shadow.
private struct MenuCard: View {
    let shown: MenuPresenter.Shown
    let presenter: MenuPresenter
    let maxHeight: CGFloat
    /// The rows' own height, measured; until then about what they take at the default text size.
    @State private var contentHeight: CGFloat?

    private var estimate: CGFloat {
        let rows = shown.sections.reduce(0) { $0 + $1.actions.count + ($1.title == nil ? 0 : 1) }
        return CGFloat(rows) * 46 + CGFloat(shown.sections.count - 1) * 6 + 4
    }

    var body: some View {
        let height = contentHeight ?? estimate
        ScrollView {
            rows.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { contentHeight = $0 }
        }
        .scrollDisabled(height <= maxHeight)
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(height, maxHeight))
        .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 14))
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Color.lineStrong, lineWidth: 0.5))
        .shadow(color: .black.opacity(0.22), radius: 22, y: 10)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { presenter.dismiss(shown.id) }
        .accessibilityIdentifier("themedMenu")
    }

    private var rows: some View {
        VStack(spacing: 0) {
            ForEach(Array(shown.sections.enumerated()), id: \.offset) { index, section in
                if index > 0 { Rectangle().fill(Color.line).frame(height: 6) }
                if let title = section.title {
                    Text(title)
                        .plimailFont(12, weight: .medium)
                        .foregroundStyle(Color.ink2)
                        .lineLimit(1)
                        .padding(.horizontal, 14)
                        .padding(.top, 10)
                        .padding(.bottom, 2)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityAddTraits(.isHeader)
                }
                ForEach(Array(section.actions.enumerated()), id: \.offset) { row, action in
                    if row > 0 { Hairline().padding(.leading, 14) }
                    MenuRowButton(action: action, centered: false) { presenter.choose(action) }
                }
            }
        }
        .padding(.vertical, 2)
    }
}

/// The confirmation from the bottom: the question and its choices on one card, "Annuler" on its own under it.
private struct ActionSheetCard: View {
    let shown: MenuPresenter.Shown
    let title: String?
    let message: String?
    let cancel: String
    let presenter: MenuPresenter

    var body: some View {
        VStack(spacing: 8) {
            VStack(spacing: 0) {
                if title != nil || message != nil {
                    VStack(spacing: 4) {
                        if let title {
                            Text(title).plimailFont(14, weight: .semibold).foregroundStyle(Color.ink)
                                .accessibilityAddTraits(.isHeader)
                        }
                        if let message {
                            Text(message).plimailFont(13).foregroundStyle(Color.ink2)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 20)
                    .padding(.vertical, 14)
                    .frame(maxWidth: .infinity)
                }
                ForEach(Array(shown.sections.flatMap(\.actions).enumerated()), id: \.offset) { index, action in
                    if index > 0 || title != nil || message != nil { Hairline() }
                    MenuRowButton(action: action, centered: true) { presenter.choose(action) }
                }
            }
            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.lineStrong, lineWidth: 0.5))
            Button { presenter.dismiss(shown.id) } label: {
                Text(cancel)
                    .plimailFont(16, weight: .semibold)
                    .foregroundStyle(Color.ink)
                    .frame(maxWidth: .infinity, minHeight: 54)
                    .contentShape(Rectangle())
            }
            .buttonStyle(MenuRowStyle())
            .background(Color.surfaceRaised, in: RoundedRectangle(cornerRadius: 16))
            .clipShape(RoundedRectangle(cornerRadius: 16))
            .overlay(RoundedRectangle(cornerRadius: 16).strokeBorder(Color.lineStrong, lineWidth: 0.5))
            .accessibilityIdentifier("actionSheetCancel")
        }
        .shadow(color: .black.opacity(0.18), radius: 24, y: 8)
        .padding(.horizontal, 10)
        .accessibilityElement(children: .contain)
        .accessibilityAddTraits(.isModal)
        .accessibilityAction(.escape) { presenter.dismiss(shown.id) }
    }
}

private struct MenuRowButton: View {
    let action: MenuAction
    let centered: Bool
    let choose: () -> Void

    private var tint: Color { action.role == .destructive ? Color.warningInk : Color.ink }

    var body: some View {
        Button(action: choose) {
            HStack(spacing: 12) {
                if let dot = action.dot {
                    Circle().fill(dot).frame(width: 10, height: 10).frame(width: 22)
                } else if let symbol = action.symbol {
                    Image(systemName: symbol).plimailFont(16).foregroundStyle(tint).frame(width: 22)
                }
                VStack(alignment: centered ? .center : .leading, spacing: 1) {
                    Text(action.title)
                        .plimailFont(centered ? 16 : 15, weight: action.checked ? .semibold : .regular)
                        .foregroundStyle(tint)
                        .lineLimit(2)
                    if let subtitle = action.subtitle {
                        Text(subtitle).plimailFont(12).foregroundStyle(Color.ink2).lineLimit(1).truncationMode(.middle)
                    }
                }
                .frame(maxWidth: .infinity, alignment: centered ? .center : .leading)
                if action.checked {
                    Image(systemName: "checkmark").plimailFont(14, weight: .semibold).foregroundStyle(Color.ink)
                }
            }
            .multilineTextAlignment(centered ? .center : .leading)
            .padding(.horizontal, 14)
            .padding(.vertical, 8)
            .frame(minHeight: centered ? 54 : 46)
            .contentShape(Rectangle())
        }
        .buttonStyle(MenuRowStyle())
        .disabled(!action.enabled)
        .opacity(action.enabled ? 1 : 0.4)
        .accessibilityLabel(action.title)
        .accessibilityAddTraits(action.checked ? .isSelected : [])
        .accessibilityIdentifier(action.identifier ?? action.title)
    }
}

private struct MenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.background(configuration.isPressed ? Color.selected : Color.clear)
    }
}

/// A line one pixel high.
private struct Hairline: View {
    @Environment(\.displayScale) private var scale

    var body: some View {
        Rectangle().fill(Color.lineStrong.opacity(0.7)).frame(height: 1 / scale)
    }
}

/// A button that opens a themed menu next to itself. The sections are read when it opens, so they are current.
struct ThemedMenu<Label: View>: View {
    let sections: () -> [MenuSection]
    @ViewBuilder let label: Label
    @State private var frame = CGRect.zero

    init(sections: @escaping () -> [MenuSection], @ViewBuilder label: () -> Label) {
        self.sections = sections
        self.label = label()
    }

    /// One section without a title.
    init(actions: @escaping () -> [MenuAction], @ViewBuilder label: () -> Label) {
        self.init(sections: { [MenuSection(actions())] }, label: label)
    }

    var body: some View {
        Button {
            MenuPresenter.shared.present(.popover(anchor: frame), sections: sections())
        } label: {
            label
        }
        .buttonStyle(.plain)
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame = $0 }
    }
}

extension View {
    /// The themed menu on a long press, in place of `contextMenu`: no lifted preview, the menu next to the row.
    /// VoiceOver offers it as the "Actions" action.
    func themedContextMenu(isEnabled: Bool = true, sections: @escaping () -> [MenuSection]) -> some View {
        modifier(ThemedContextMenu(isEnabled: isEnabled, sections: sections))
    }

    /// A confirmation in the app's theme from the bottom, in place of `confirmationDialog`. The actions are read when
    /// it opens; "Annuler" (or `cancel`) is always there, apart.
    func themedConfirmation(
        _ title: String?, isPresented: Binding<Bool>, message: String? = nil, cancel: String? = nil,
        actions: @escaping () -> [MenuAction]
    ) -> some View {
        modifier(ThemedConfirmation(title: title, message: message, cancel: cancel, isPresented: isPresented, actions: actions))
    }
}

private struct ThemedContextMenu: ViewModifier {
    let isEnabled: Bool
    let sections: () -> [MenuSection]
    @State private var frame = CGRect.zero

    func body(content: Content) -> some View {
        if isEnabled {
            content
                .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { frame = $0 }
                .onLongPressGesture(minimumDuration: 0.45) { open() }
                .accessibilityAction(named: Text("Actions")) { open() }
        } else {
            content
        }
    }

    private func open() {
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        MenuPresenter.shared.present(.popover(anchor: frame), sections: sections())
    }
}

private struct ThemedConfirmation: ViewModifier {
    let title: String?
    let message: String?
    let cancel: String?
    @Binding var isPresented: Bool
    let actions: () -> [MenuAction]
    @State private var shown: UUID?

    func body(content: Content) -> some View {
        content.onChange(of: isPresented, initial: true) { _, on in
            if on {
                MenuPresenter.shared.present(
                    .sheet(title: title, message: message, cancel: cancel), sections: [MenuSection(actions())],
                    onDismiss: { isPresented = false })
                shown = MenuPresenter.shared.shown?.id
            } else if let id = shown {
                shown = nil
                MenuPresenter.shared.dismiss(id)
            }
        }
    }
}

/// A choice among a few values as a themed menu: the value and a chevron, ticked in the menu.
struct ThemedPicker<Value: Hashable>: View {
    let title: String
    @Binding var selection: Value
    let options: [(value: Value, label: String)]
    var identifier: String?

    var body: some View {
        let current = options.first { $0.value == selection }?.label ?? ""
        ThemedMenu(actions: {
            options.map { option in
                MenuAction(title: option.label, checked: option.value == selection) { selection = option.value }
            }
        }) {
            HStack(spacing: 6) {
                Text(current).plimailFont(15).foregroundStyle(Color.ink2).lineLimit(1)
                Image(systemName: "chevron.up.chevron.down").plimailFont(11, weight: .semibold).foregroundStyle(Color.ink2)
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .accessibilityLabel(title)
        .accessibilityValue(current)
        .accessibilityIdentifier(identifier ?? "")
    }
}
