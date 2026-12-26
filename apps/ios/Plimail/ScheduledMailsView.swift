import PlimailKit
import PlimailWidgetData
import SwiftUI

/// The scheduled mails, as on the web (`ScheduledScreen.tsx`): what will leave, when, and what went wrong. A tap on one shows
/// what can be done with it. Shown over « Boîtes » and over the composer.
struct ScheduledMailsView: View {
    @Environment(AppModel.self) private var model
    @Environment(MailStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.timeFormat) private var timeFormat
    /// A mail was taken back: what covers the app closes too.
    var onTakenBack: () -> Void = {}

    @State private var mails: [ScheduledMail]?
    @State private var failure: String?
    /// The mails an action runs on, or waits for.
    @State private var queue = ActionQueue()
    @State private var picking: ScheduledMail?
    @State private var confirming: Confirmation?
    @State private var plain: TakingBack?
    @State private var notice: Notice?
    @State private var showingKept = false

    /// It may have left already: `date` for a new date, nil to send it now.
    private struct Confirmation {
        var mail: ScheduledMail
        var date: Date?
    }

    /// Taken back without its formatting: asked first.
    private struct TakingBack {
        var mail: ScheduledMail
        var content: ScheduledContent
    }

    private struct Notice: Identifiable {
        let id = UUID()
        var text: String
        var isError = false
        var undo: (@MainActor () -> Void)?
    }

    var body: some View {
        NavigationStack {
            list
                .background(Color.canvas.ignoresSafeArea())
                .navigationTitle(ScheduledText.title.text)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Fermer") { dismiss() }.accessibilityIdentifier("closeScheduled")
                    }
                }
        }
        .tint(Color.ink)
        .presentationBackground(Color.canvas)
        .safeAreaInset(edge: .bottom) { noticeBar }
        .task { await follow() }
        .sheet(isPresented: $showingKept) { KeptMessagesView(isCrowded: true) }
        .sheet(item: $picking) { mail in
            SendLaterSheet { date in Task { await reschedule(mail, at: date) } }
        }
        .themedConfirmation(
            confirming?.date == nil ? ScheduledText.confirmTitle.text : ScheduledText.confirmDateTitle.text,
            isPresented: Binding(get: { confirming != nil }, set: { if !$0 { confirming = nil } }),
            message: confirming?.date == nil ? ScheduledText.confirmBody.text : ScheduledText.confirmDateBody.text
        ) { confirmActions }
        .themedConfirmation(
            ScheduledText.plainTitle.text, isPresented: Binding(get: { plain != nil }, set: { if !$0 { plain = nil } }),
            message: ScheduledText.plainBody.text
        ) { plainActions }
    }

    private var confirmActions: [MenuAction] {
        guard let confirming else { return [] }
        let title = confirming.date == nil ? ScheduledText.name(.sendNow).text : ScheduledText.schedule.text
        return [
            MenuAction(title: title, identifier: "confirmScheduled") {
                Task {
                    if let date = confirming.date {
                        await reschedule(confirming.mail, at: date, confirmed: true)
                    } else {
                        await sendNow(confirming.mail, confirmed: true)
                    }
                }
            }
        ]
    }

    private var plainActions: [MenuAction] {
        guard let plain else { return [] }
        return [
            MenuAction(title: ScheduledText.name(.backToDraft).text, identifier: "confirmBackToDraft") {
                Task { await takeBack(plain.mail, plain.content) }
            }
        ]
    }

    // MARK: The list

    private var list: some View {
        ScrollView {
            LazyVStack(spacing: 0) {
                if let mails {
                    if let failure { stale(failure) }
                    if mails.isEmpty {
                        EmptyState(text: ScheduledText.empty.text, symbol: "clock").frame(maxWidth: .infinity)
                    }
                    ForEach(mails) { mail in row(mail) }
                } else if let failure {
                    EmptyState(text: failure, symbol: "exclamationmark.circle") { Task { await load() } }.frame(maxWidth: .infinity)
                } else {
                    ProgressView().tint(Color.ink2).frame(maxWidth: .infinity).padding(40)
                }
            }
        }
        .refreshable { await load() }
    }

    /// The list stays when it cannot be read again.
    private func stale(_ text: String) -> some View {
        Text(text)
            .plimailFont(13)
            .foregroundStyle(Color.ink2)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.surface)
            .accessibilityIdentifier("scheduledStale")
    }

    private func row(_ mail: ScheduledMail) -> some View {
        let isTakenBack = store.takenBack.contains(mail.id)
        let actions = mail.actions(isTakenBack: isTakenBack)
        return ThemedMenu(actions: { actions.map { menuAction($0, mail) } }) {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(recipients(mail)).plimailFont(13).foregroundStyle(Color.ink2).lineLimit(1)
                    Text(subject(mail)).plimailFont(15, weight: .medium).foregroundStyle(Color.ink).lineLimit(2)
                    if let status = mail.statusText(isTakenBack: isTakenBack, when: { timeFormat.dayAndTime($0) }) {
                        Text(status).plimailFont(13).foregroundStyle(mail.isWarning ? Color.warningInk : Color.ink2)
                    }
                    if mail.status != .sent {
                        Text(timeFormat.dayAndTime(mail.sendAt)).plimailFont(13).foregroundStyle(Color.ink2)
                    }
                }
                Spacer(minLength: 0)
                if queue.isBusy(mail.id) {
                    ProgressView().tint(Color.ink2)
                } else if !actions.isEmpty {
                    Image(systemName: "ellipsis").plimailFont(15).foregroundStyle(Color.ink2).accessibilityHidden(true)
                }
            }
            .multilineTextAlignment(.leading)
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading)
            .contentShape(Rectangle())
            .overlay(alignment: .bottom) { RowDivider() }
        }
        .disabled(actions.isEmpty || queue.isBusy(mail.id))
        .accessibilityIdentifier("scheduled-\(mail.id)")
    }

    private func recipients(_ mail: ScheduledMail) -> String {
        let to = mail.summary?.to.joined(separator: ", ") ?? ""
        let account = store.accounts.count > 1 ? store.account(mail.accountId)?.name : nil
        return [to.isEmpty ? ScheduledText.noRecipient.text : to, account].compactMap { $0 }.joined(separator: " · ")
    }

    private func subject(_ mail: ScheduledMail) -> String {
        guard let summary = mail.summary else { return ScheduledText.contentGone.text }
        return summary.subject.isEmpty ? ScheduledText.noSubject.text : summary.subject
    }

    private func menuAction(_ action: ScheduledMail.Action, _ mail: ScheduledMail) -> MenuAction {
        let symbol: String =
            switch action {
            case .keepDate: "checkmark"
            case .changeDate: "clock"
            case .sendNow: "paperplane"
            case .backToDraft: "square.and.pencil"
            case .cancel: "xmark"
            case .restore: "arrow.uturn.backward"
            }
        return MenuAction(
            title: ScheduledText.name(action).text, symbol: symbol, role: action == .cancel ? .destructive : .normal,
            identifier: "scheduled-\(action.rawValue)"
        ) { run(action, mail) }
    }

    private func run(_ action: ScheduledMail.Action, _ mail: ScheduledMail) {
        switch action {
        // The screen may have been open for hours: a date that is past meanwhile is chosen again.
        case .keepDate where ScheduledMail.isAhead(mail.sendAt): Task { await reschedule(mail, at: mail.sendAt) }
        case .keepDate, .changeDate: picking = mail
        case .sendNow: Task { await sendNow(mail) }
        case .backToDraft: Task { await prepareTakingBack(mail) }
        case .cancel: Task { await cancel(mail) }
        case .restore: Task { await restore(mail) }
        }
    }

    @ViewBuilder private var noticeBar: some View {
        if let notice {
            HStack {
                Text(notice.text)
                    .plimailFont(14)
                    .foregroundStyle(notice.isError ? Color.warningInk : Color.ink)
                    .accessibilityIdentifier("scheduledNotice")
                Spacer()
                if let undo = notice.undo {
                    Button("Annuler") {
                        self.notice = nil
                        undo()
                    }
                    .plimailFont(15, weight: .medium)
                    .foregroundStyle(Color.info)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("scheduledUndo")
                }
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 8)
            .background(Color.surface)
            .overlay(alignment: .top) { RowDivider() }
            .task(id: notice.id) {
                try? await Task.sleep(for: .seconds(notice.undo == nil ? 5 : 8))
                if self.notice?.id == notice.id { self.notice = nil }
            }
        }
    }

    // MARK: The server

    /// Read again while it is on screen: often while a mail is leaving, else now and then.
    private func follow() async {
        while !Task.isCancelled {
            await load()
            let isMoving = mails?.contains { $0.isMoving() } ?? false
            do { try await Task.sleep(for: .seconds(isMoving ? 4 : 30)) } catch { return }
        }
    }

    private func load() async {
        let store = self.store
        let model = self.model
        guard store.sample == nil else {
            mails = []
            return
        }
        // Before the list, which would offer to restore them.
        await store.loadTakenBack()
        do {
            mails = try await store.client.scheduledMails()
            failure = nil
        } catch is CancellationError {
            return
        } catch {
            guard let text = model.failure(error) else { return }
            if mails != nil {
                failure = store.isOffline ? ScheduledText.stale.text : ScheduledText.loadError.text
            } else {
                failure = store.isOffline ? text : ScheduledText.loadError.text
            }
        }
    }

    /// Runs `action` on `mail`, after the one under way if there is one (« Annuler » must never be lost), says what went wrong, and
    /// reads the list again in any case. False when it failed.
    private func act(_ mail: ScheduledMail, date: Date? = nil, _ action: (PlimailClient) async throws -> Void) async -> Bool {
        let store = self.store
        await queue.begin(mail.id)
        defer {
            queue.end()
            Task { await load() }
        }
        do {
            try await action(store.client)
            return true
        } catch ScheduledFailure.mustConfirm {
            confirming = Confirmation(mail: mail, date: date)
        } catch {
            say(error)
        }
        return false
    }

    private func say(_ error: any Error) {
        if let refusal = error as? ScheduledFailure {
            notice = Notice(text: refusal.text, isError: true)
        } else if let failed = error as? MailStore.TakeBackFailure {
            if failed == .tooMany { showingKept = true } else { notice = Notice(text: LocalDraft.noRoom.text, isError: true) }
        } else if let text = model.failure(error) {
            notice = Notice(text: text, isError: true)
        }
    }

    private func sendNow(_ mail: ScheduledMail, confirmed: Bool = false) async {
        var token: String?
        guard await act(mail, { token = try await $0.sendScheduledNow(id: mail.id, confirmed: confirmed) }) else { return }
        guard let token else { return notice = Notice(text: ScheduledText.sendingSoon.text) }
        notice = Notice(
            text: ScheduledText.sendingSoon.text,
            undo: { Task { _ = await act(mail) { try await $0.undoScheduledSendNow(id: mail.id, token: token) } } })
    }

    private func reschedule(_ mail: ScheduledMail, at date: Date, confirmed: Bool = false) async {
        let done = await act(mail, date: date) {
            try await $0.reschedule(id: mail.id, at: date, timeZone: TimeZone.current.identifier, confirmed: confirmed)
        }
        if done { notice = Notice(text: ScheduledText.scheduled.text) }
    }

    private func cancel(_ mail: ScheduledMail) async {
        guard await act(mail, { try await $0.cancelScheduled(id: mail.id) }) else { return }
        notice = Notice(text: ScheduledText.sendCancelled.text, undo: { Task { await restore(mail) } })
    }

    private func restore(_ mail: ScheduledMail) async {
        _ = await act(mail) { try await $0.restoreScheduled(id: mail.id) }
    }

    private func prepareTakingBack(_ mail: ScheduledMail) async {
        var content: ScheduledContent?
        guard await act(mail, { content = try await $0.scheduledContent(mail) }), let content else { return }
        if content.losesFormatting {
            plain = TakingBack(mail: mail, content: content)
        } else {
            await takeBack(mail, content)
        }
    }

    private func takeBack(_ mail: ScheduledMail, _ content: ScheduledContent) async {
        let store = self.store
        var request: MailStore.ComposeRequest?
        guard await act(mail, { _ in request = try await store.takeBack(mail, content) }), let request else { return }
        // Written in the composer behind, another message is not replaced: this one waits at the top of the app.
        guard store.compose == nil else { return notice = Notice(text: LocalDraft.putAside.text) }
        dismiss()
        onTakenBack()
        store.openTakenBack(request)
    }
}

#Preview("Programmés") {
    ScheduledMailsView().previewEnvironment()
}
