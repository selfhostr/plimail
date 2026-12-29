import Foundation
import Observation
import PlimailKit
import PlimailWidgetData
import UIKit
import WidgetKit

/// What the signed-in screens share: the client, the accounts, the composer to open and the toast at the
/// bottom. An action that can be undone (archive, trash, a held send) waits for its toast to go before it
/// reaches the server, so that "Annuler" never has to put mail back.
@MainActor @Observable
final class MailStore {
    struct ComposeRequest: Identifiable {
        let id = UUID()
        var draft: Draft
        var files: [OutgoingMessage.File] = []
        /// Those that could not be read.
        var missed = UITestMissedFile.initial
        /// A send that was cancelled or refused: it is kept nowhere else as it stands.
        var reopened = false
        /// Why it is open again: said at the top of the composer.
        var failure: String?
        /// What is known of its last send, when it may have left: sent again, it asks or keeps its key.
        var sendKey: SendKey?
        /// Its name in the phone's copies (`LocalDraftStore`): the same from one opening to the next.
        var keptId = UUID().uuidString
        /// What stands in the recipient fields and is not an address yet.
        var typed = ["", "", ""]
        /// Only what the phone kept of it: its files are read when it is opened.
        var isOnDisk = false
    }

    struct Toast: Identifiable, LinedNotice {
        let id = UUID()
        var text: String
        var isError = false
        /// Until it is closed: something to read, and perhaps to do.
        var stays = false
        /// It comes back from under another one: neither felt nor announced again.
        var isBack = false
        /// Runs when "Annuler" is tapped.
        var undo: (@MainActor () -> Void)?
        /// Runs when the toast goes without "Annuler": the action itself.
        var commit: (@MainActor () async -> Void)?

        var canUndo: Bool { undo != nil }
    }

    /// The UI tests lengthen it with `-toastSeconds`: on a slow simulator a tap can take longer than a toast shows.
    static let toastSeconds = { () -> Double in
        let set = UserDefaults.standard.double(forKey: "toastSeconds")
        return set > 0 ? set : 4
    }()
    /// Longer when the toast offers "Annuler".
    static let undoSeconds = max(6, toastSeconds)

    let client: PlimailClient
    /// The signed-in user; the display name changes from the profile sheet.
    private(set) var user: User
    private(set) var accounts: [MailAccount] = []
    /// What the mail screens follow of the user's preferences (the sender's address beside the name).
    /// The clock the widgets were last given, until the server answers.
    private(set) var preferences = MailPreferences(timeFormat: TimeFormat.stored())
    /// The server has given the preferences (or there is no server, in the previews): until then the toggles that
    /// show them would show the defaults.
    private(set) var preferencesLoaded = false
    var compose: ComposeRequest?
    /// The messages that may have left, or did not, whose composer is closed: kept here whole until they are opened again or
    /// dismissed (DoubtBar).
    private(set) var doubtful: [ComposeRequest] = []

    func setDisplayName(_ name: String?) { user.displayName = name }

    /// Moves when the composer saved, deleted or sent a message: the lists read their mailbox again.
    private(set) var revision = 0
    var toast: Toast? { toasts.shown }
    private var toasts = NoticeLine<Toast>()
    /// Sample data instead of the server, for the previews.
    let sample: SampleData?
    /// What this phone keeps of the mail, to show it offline; nil in the previews.
    let cache: MailCache?
    /// The messages being written, or whose send is not over, as this phone keeps them; nil in the previews.
    let drafts: LocalDraftStore?
    /// The events being moved from one account to another; nil in the previews.
    let moves: KeptMoves?
    /// The form of one of them, opened again from its notice.
    var reopenedMove: ReopenedMove?
    /// Moves when an event was made without the agenda, or when the server says that a calendar account changed: the
    /// agenda reads its events again.
    private(set) var agendaRevision = 0
    @ObservationIgnored private var broughtBack = false
    /// The last write to the cache: each one waits for the one before, so that the newest list is the one kept.
    @ObservationIgnored private var saving: Task<Void, Never>?

    /// What the phone kept of the list the user left, for the first frame.
    let opening: MailCache.Opening?

    init(client: PlimailClient, user: User, sample: SampleData? = nil, opening: MailCache.Opening? = nil) {
        self.client = client
        self.user = user
        self.sample = sample
        chat = ChatStore(client: client, sample: sample != nil)
        chat.activity = activity
        cache = sample == nil ? MailCache(root: MailCache.root, serverURL: client.serverURL, userId: user.id) : nil
        drafts = sample == nil ? LocalDraftStore(root: LocalDraftStore.root, serverURL: client.serverURL, userId: user.id) : nil
        moves = sample == nil ? KeptMoves(root: KeptMoves.root, client: client, userId: user.id) : nil
        // Only this user's, on this server.
        let mine = opening?.userId == user.id && opening?.serverURL == client.serverURL
        self.opening = mine ? opening : nil
        if let sample {
            accounts = sample.accounts
            preferencesLoaded = true
        } else if let kept = self.opening {
            accounts = kept.accounts
            folders = kept.mailboxes
            labels = kept.labels
            preferences.keepConversationsTogether = kept.conversationsTogether
        }
        agenda.changed = { [weak self] in self?.keepAgenda() }
    }

    // MARK: Agenda

    /// The events of the agenda, for as long as the user is signed in.
    let agenda = AgendaFeed()
    /// The calendars as the server gave them last; nil until it did.
    @ObservationIgnored var agendaCalendars: [CalendarInfo]? { didSet { keepAgenda() } }
    @ObservationIgnored private var restoringAgenda: Task<[CalendarInfo]?, Never>?
    @ObservationIgnored private var keepingAgenda: Task<Void, Never>?

    /// Puts the phone's copy in `agenda`, once, and returns its calendars. A copy that could not be read (the phone was
    /// locked) is tried again at the next call.
    func restoreAgenda() async -> [CalendarInfo]? {
        guard let cache else { return nil }
        let agenda = self.agenda
        let restoring = restoringAgenda ?? Task {
            guard let kept = await Task.detached(operation: { cache.agenda() }).value else { return nil }
            await agenda.restore(kept)
            return kept.calendars
        }
        restoringAgenda = restoring
        let calendars = await restoring.value
        if calendars == nil { restoringAgenda = nil }
        return calendars
    }

    /// Writes the copy a moment after the last change, so that a year read in several requests is written once.
    private func keepAgenda() {
        guard cache != nil, agendaCalendars != nil else { return }
        keepingAgenda?.cancel()
        keepingAgenda = Task { [weak self] in
            guard (try? await Task.sleep(for: .seconds(3))) != nil else { return }
            self?.writeAgenda()
        }
    }

    /// What waits is written at once: the app leaves the screen.
    func keepAgendaNow() {
        guard keepingAgenda != nil else { return }
        writeAgenda()
    }

    private func writeAgenda() {
        keepingAgenda?.cancel()
        keepingAgenda = nil
        guard let cache, let calendars = agendaCalendars else { return }
        let agenda = self.agenda
        Task(priority: .utility) {
            if let kept = await agenda.kept(calendars: calendars) { await cache.save(agenda: kept) }
        }
    }

    /// What the user does with the app (in front or not, which conversation is open), told to the server over the live
    /// socket so that it does not push what the user is looking at.
    let activity = LiveActivity()

    /// The conversation with the assistant (AssistantSheet), for as long as the user is signed in.
    let assistant = AIConversation()

    /// The team chat of the user's organisation (the Messagerie tab).
    let chat: ChatStore

    var identities: [SenderIdentity] { SenderIdentity.all(accounts) }

    /// The user's own addresses, left out of a reply to all.
    var ownAddresses: Set<String> { Set(identities.map { $0.email.lowercased() }) }

    func account(_ id: String) -> MailAccount? { accounts.first { $0.id == id } }

    /// The user's labels; empty until the server has answered.
    private(set) var labels: [MailLabel] = []

    func loadLabels() async {
        guard sample == nil, let list = try? await client.labels() else { return }
        labels = list
        remember { await $0.save(labels: list) }
    }

    /// The labels of `ids`, in the order of the message; an unknown id is left out.
    func labels(of ids: [String]?) -> [MailLabel] {
        (ids ?? []).compactMap { id in labels.first { $0.id == id } }
    }

    /// Réglages › Apparence › Format de l'heure: shown at once, written to the server, back as it was if it fails.
    func setTimeFormat(_ format: TimeFormat) async throws {
        let previous = preferences.timeFormat
        guard format != previous else { return }
        preferences.timeFormat = format
        guard sample == nil else { return }
        do {
            try await client.setTimeFormat(format)
            keepForWidgets(format)
        } catch {
            preferences.timeFormat = previous
            throw error
        }
    }

    /// Réglages › Courrier › Garder les conversations ensemble: shown at once (the list reads it again), written to
    /// the server, back as it was if that fails.
    func setKeepConversationsTogether(_ together: Bool) async throws {
        let previous = preferences.keepConversationsTogether
        guard together != previous else { return }
        preferences.keepConversationsTogether = together
        guard sample == nil else { return }
        do {
            try await client.setKeepConversationsTogether(together)
            remember { await $0.save(conversationsTogether: together) }
        } catch {
            preferences.keepConversationsTogether = previous
            throw error
        }
    }

    /// Réglages › Agenda › Heures de travail: the grids follow at once; back as they were if the server refuses.
    func setWorkingHours(_ hours: WorkingHours) async throws {
        let previous = preferences.workingHours
        guard hours != previous else { return }
        preferences.workingHours = hours
        guard sample == nil else { return }
        do {
            try await client.setWorkingHours(hours)
        } catch {
            preferences.workingHours = previous
            throw error
        }
    }

    /// Réglages › Agenda › Rappel par défaut: shown at once, written to the server, back as it was if that fails.
    /// The agenda's reminders (the bell, the phone's own) are read again once the server has it.
    func setEventReminderMinutes(_ minutes: Int) async throws {
        let previous = preferences.eventReminderMinutes
        guard minutes != previous else { return }
        preferences.eventReminderMinutes = minutes
        guard sample == nil else { return }
        do {
            try await client.setEventReminderMinutes(minutes)
            ReminderCenter.shared.refresh(client: client, format: preferences.timeFormat, force: true)
        } catch {
            preferences.eventReminderMinutes = previous
            throw error
        }
    }

    /// The widgets read the clock from the App Group: they are drawn again when it changes.
    private func keepForWidgets(_ format: TimeFormat) {
        if format.store() { WidgetCenter.shared.reloadAllTimelines() }
    }

    func loadAccounts() async throws {
        guard sample == nil else { return }
        do {
            let loaded = try await client.accounts()
            accounts = loaded
            remember { await $0.save(accounts: loaded) }
            // Unreadable, the defaults stay: the address shown, as on the web.
            if let read = try? await client.mailPreferences() {
                preferences = read
                preferencesLoaded = true
                keepForWidgets(read.timeFormat)
                remember { await $0.save(conversationsTogether: read.keepConversationsTogether) }
            }
        } catch {
            await restoreAccounts()
            throw error
        }
    }

    /// The accounts this phone kept, while the server has not given them.
    func restoreAccounts() async {
        guard accounts.isEmpty, let kept = await cache?.accounts(), accounts.isEmpty else { return }
        accounts = kept
    }

    /// Newsletters and Promotions: nil until a server that has them says so (an older one answers 404).
    var promotions: PromotionsState?

    /// Reads it again; offline, or when the server fails, the last one stays.
    func loadPromotions() async {
        guard sample == nil else { return }
        if promotions == nil, let kept = await cache?.promotions() { promotions = kept }
        do {
            let state = try await client.promotions()
            promotions = state
            if let state { remember { await $0.save(promotions: state) } }
        } catch {}
    }

    /// The folders of each account as last read, to tell the mail that sits in Junk.
    private(set) var folders: [String: [Mailbox]] = [:]
    /// What is open in the folder menu, for as long as the app runs.
    var folderExpansion = FolderExpansion()

    /// Reads the folders of the accounts of `ids` that are not known yet.
    func learnFolders(of ids: some Sequence<String>) async {
        guard sample == nil else { return }
        for id in Set(ids) where folders[id] == nil { _ = try? await mailboxes(accountId: id) }
    }

    /// The account's mailboxes from the server, else those this phone kept (offline, or when the server does not answer
    /// within a few seconds: the server's answer then replaces them).
    func mailboxes(accountId: String) async throws -> [Mailbox] {
        let client = self.client
        let request = Task { try await client.mailboxes(accountId: accountId) }
        do {
            let kept = await cache?.mailboxes(accountId: accountId)
            let boxes: [Mailbox]
            if let kept {
                let limit: Duration = AppModel.serverUnanswered ? .milliseconds(100) : AppModel.launchWait
                guard let answer = await Bounded.answer(of: request, within: limit) else {
                    if folders[accountId] == nil { folders[accountId] = kept }
                    Task { await self.finishMailboxes(request, accountId: accountId) }
                    return kept
                }
                boxes = try answer.get()
            } else {
                boxes = try await request.value
            }
            remember { await $0.save(mailboxes: boxes, accountId: accountId) }
            if folders[accountId] != boxes { folders[accountId] = boxes }
            return boxes
        } catch {
            if let kept = await cache?.mailboxes(accountId: accountId) {
                if folders[accountId] == nil { folders[accountId] = kept }
                return kept
            }
            throw error
        }
    }

    /// The server answered after the screen went on with the kept folders.
    private func finishMailboxes(_ request: Task<[Mailbox], any Error>, accountId: String) async {
        guard let boxes = try? await request.value else { return }
        remember { await $0.save(mailboxes: boxes, accountId: accountId) }
        if folders[accountId] != boxes { folders[accountId] = boxes }
    }

    // MARK: Offline

    /// Screens waiting for the server (a message being opened, a file being fetched): the download ahead of opening
    /// leaves the network to them.
    @ObservationIgnored private(set) var waiting = 0

    func whileWaitingBegan() { waiting += 1 }
    func whileWaitingEnded() { waiting = max(waiting - 1, 0) }

    /// After a list was read: the last days of the inbox and sent folders, and their attachments, are downloaded
    /// (`OfflineKeeper`), at most every few minutes, once at a time.
    func keepAhead() {
        guard sample == nil, let cache, !isOffline else { return }
        PhoneContacts.refresh(client: client, user: user)
        Task { await OfflineKeep.run(client: client, cache: cache, background: false, store: self) }
    }

    var isOffline: Bool { !Connectivity.shared.isOnline }

    /// Offline, an action that changes mail says so at once rather than seem done and come undone later: nothing
    /// waits to be sent.
    func requireOnline() -> Bool {
        guard sample == nil, isOffline else { return true }
        show(String(localized: "Hors ligne : cette action demande une connexion."), isError: true)
        return false
    }

    /// Keeps the list as the server gave it (a list read from the cache is not written back).
    func remember(_ feed: MessageFeed) {
        remember { await $0.save(feed) }
    }

    func remember(_ detail: MessageDetail, body: MessageBody) {
        remember { await $0.save(detail, body: body) }
    }

    func keptFeed(_ sources: [MessageFeed.Source]) async -> MessageFeed? {
        await cache?.feed(for: sources)
    }

    func keptMessage(id: String) async -> MailCache.OpenedMessage? {
        await cache?.message(id: id)
    }

    private func remember(_ write: @escaping @Sendable (MailCache) async -> Void) {
        guard let cache else { return }
        let previous = saving
        saving = Task {
            await previous?.value
            await write(cache)
        }
    }

    /// The account's Junk folder; nil when it has none.
    func junkMailbox(accountId: String) async -> Mailbox? {
        if let sample { return sample.mailboxes[accountId]?.first { $0.role == .junk } }
        let boxes = try? await client.mailboxes(accountId: accountId)
        return boxes?.first { $0.role == .junk }
    }

    func mailChanged() {
        revision += 1
    }

    /// The messages the user removed from a list whose action waits for its toast to go: a list read again meanwhile
    /// must not bring them back.
    private(set) var pendingRemovals: Set<String> = []

    func hold(_ ids: some Sequence<String>) { pendingRemovals.formUnion(ids) }
    func release(_ ids: some Sequence<String>) { pendingRemovals.subtract(ids) }

    /// Flag changes the server pushed (a read or a star on another device, or here): the lists apply them to their
    /// rows at once. `flagsRevision` moves with each batch.
    private(set) var liveFlags: [LiveEvent.FlagChange] = []
    private(set) var flagsRevision = 0

    /// Follows the server's live updates while it runs (the screen is on): flags are applied to the rows, anything
    /// else makes the lists read again, after a short wait so that a burst makes one read. The first connection
    /// needs no catch-up (the lists were just read); the later ones do, as events may have been missed.
    /// `sessionRefused`: the server closed the socket because the session is over for it.
    func followServer(sessionRefused: @escaping @MainActor () async -> Void) async {
        guard sample == nil else { return }
        var opened = false
        for await event in client.liveEvents(activity: activity) {
            switch event {
            case .connected:
                // The typing signals are not replayed: what was shown before the socket closed is forgotten.
                chat.forgetTypists()
                if opened {
                    scheduleRead()
                    Task { await chat.refresh() }
                } else {
                    // Back without a network at first: the conversation on screen may still wait to be read again.
                    chat.catchUp()
                }
                opened = true
            case .flags(let changes):
                liveFlags = changes
                flagsRevision += 1
            case .newMessages, .mailboxChanged:
                scheduleRead()
            case .agendaChanged:
                agendaRevision += 1
            case .chat(let event):
                chat.handle(event)
            case .typing(let event):
                chat.handle(typing: event)
            case .sessionRefused:
                await sessionRefused()
            }
        }
        chat.forgetTypists()
        readTask?.cancel()
        readTask = nil
    }

    @ObservationIgnored private var readTask: Task<Void, Never>?

    private func scheduleRead() {
        guard readTask == nil else { return }
        readTask = Task {
            try? await Task.sleep(for: .seconds(1.5))
            readTask = nil
            guard !Task.isCancelled else { return }
            mailChanged()
        }
    }

    func write(_ draft: Draft = Draft()) {
        compose = ComposeRequest(draft: draft)
    }

    /// Shows `text`; with `commit`, runs it once the toast has gone unless "Annuler" was tapped first. A new
    /// toast commits the one it replaces at once. `stays`: until it is closed; it comes
    /// back after the ones shown over it.
    func show(
        _ text: String, isError: Bool = false, stays: Bool = false, undo: (@MainActor () -> Void)? = nil,
        commit: (@MainActor () async -> Void)? = nil
    ) {
        let next = Toast(text: text, isError: isError, stays: stays, undo: undo, commit: commit)
        if let pending = toasts.show(next)?.commit {
            Task { await pending() }
        }
        if stays { return }
        let seconds = undo == nil ? Self.toastSeconds : Self.undoSeconds
        Task {
            try? await Task.sleep(for: .seconds(seconds))
            guard toast?.id == next.id else { return }
            toasts.leave()
            await next.commit?()
        }
    }

    /// Swiped away: the toast goes now, and what it was waiting to do is done now rather than lost.
    func dismissToast() {
        if let pending = toasts.leave()?.commit { Task { await pending() } }
    }

    /// Before a sign-out: what waits for its toast to go is done while the session still allows it. A slow server holds the
    /// sign-out for `limit` at most.
    func finishPending(within limit: Duration = .seconds(3)) async {
        guard let pending = toasts.leave()?.commit else { return }
        await Bounded.finish(within: limit, pending)
    }

    // MARK: Events being moved

    struct ReopenedMove: Identifiable {
        let move: KeptMove
        /// Those that can take it.
        let calendars: [CalendarInfo]
        var id: UUID { move.id }
    }

    func agendaChanged() { agendaRevision += 1 }

    func sayOfMove(_ said: KeptMoves.Said) {
        switch said {
        case .waiting(let move): show(move.underWayText)
        case .made(let title, let mail, let remindersSaved):
            agendaChanged()
            let reminders: String? = remindersSaved ? nil : String(localized: "Événement enregistré, mais pas ses rappels.")
            let parts: [String] = [mail.text(event: title), reminders].compactMap { $0 }
            if parts.isEmpty {
                show(String(localized: "Événement ajouté"))
            } else {
                show(parts.joined(separator: " "), isError: true, stays: true)
            }
        }
    }

    /// Follows a held send once its time of « Annuler » is over, while the app runs: says when the mail server takes its time,
    /// and brings the message back if it did not leave.
    /// `held`: the time of « Annuler », counted from now on this phone: the server's clock may say another hour. `key`: the
    /// send's.
    func watchSend(_ pendingId: String, held: Duration, reopen: ComposeRequest, key: SendKey) async {
        var said = 0
        let until = ContinuousClock.now + held
        try? await Task.sleep(until: until + .seconds(1), clock: .continuous)
        while client.hasCredential {
            let elapsed = TimeInterval(until.duration(to: .now).components.seconds)
            // A question that failed is asked again until the end.
            if let status = try? await client.heldSendStatus(pendingId: pendingId) {
                switch status.outcome {
                case .done?:
                    // « Le serveur vérifie » must not stay the last word.
                    if said > 0 { show(HeldSend.sent.text) }
                    if !status.isCancelled { forgetKept(reopen.keptId) }
                    // « Annuler », and the message did not come back: the app ended, or the server's answer was lost.
                    if status.isCancelled, let kept = await drafts?.draft(reopen.keptId), kept.pendingId == pendingId,
                        compose?.keptId != reopen.keptId
                    {
                        var again = reopen
                        again.failure = nil
                        settle(again, key: SendKey(), isAside: false)
                        await bringBack(again)
                    }
                    return
                case .failed(let reason)?:
                    var again = reopen
                    again.failure = [HeldSend.failed.text, reason?.text].compactMap { $0 }.joined(separator: " ")
                    settle(again, key: SendKey(), isAside: false)
                    // Never in place of a message being written.
                    if compose != nil { show(again.failure ?? "", isError: true) }
                    while compose != nil { try? await Task.sleep(for: .seconds(1)) }
                    guard client.hasCredential else { return }
                    await bringBack(again)
                    return
                case .unknown?:
                    var key = key
                    if status.checkSent { key.failed(.doubt) }
                    return doubt(reopen, key: key)
                case nil:
                    if status.awaitingServer, let notice = HeldSend.notice(after: elapsed, said: said) {
                        said = notice.said
                        show(notice.text.text)
                    }
                }
            }
            // After the question, not before: an app that comes back after an hour still learns the outcome.
            guard elapsed < HeldSend.watch else { return doubt(reopen, key: key) }
            try? await Task.sleep(for: .seconds(HeldSend.pause(after: elapsed)))
        }
    }

    /// Nobody knows whether it left: said, and kept to be opened again. Never opened by itself: sent once more, it could
    /// arrive twice.
    ///
    /// `failure`: what is known of it, a refusal too. The key keeps the doubt of an earlier try.
    func doubt(_ message: ComposeRequest, key: SendKey, failure: String = HeldSend.unknown.text) {
        var again = message
        again.sendKey = key
        again.failure = failure
        settle(again, key: key, isAside: true)
        setAside(again)
        show(failure, isError: true)
    }

    func reopenDoubtful(_ message: ComposeRequest) {
        guard compose == nil else { return }
        doubtful.removeAll { $0.id == message.id }
        guard message.isOnDisk else {
            compose = message
            return
        }
        Task { await open(message) }
    }

    /// « Abandonner » : the phone's copy goes too.
    func forgetDoubtful(_ message: ComposeRequest) {
        doubtful.removeAll { $0.id == message.id }
        forgetKept(message.keptId)
    }

    // MARK: The phone's copies

    /// Keeps `message` as it stands. `mustReplace`: it is about to be sent, and the copy of before must not come back.
    @discardableResult
    func keep(
        _ message: ComposeRequest, isSaved: Bool = false, isAside: Bool = false, pendingId: String? = nil, mustReplace: Bool = false,
        onlyWithRoom: Bool = false
    ) async -> LocalDraftStore.Kept {
        guard let drafts else { return .whole }
        let copy = LocalDraft(
            id: message.keptId, draft: message.draft, typed: message.typed, missed: message.missed, sendKey: message.sendKey ?? SendKey(),
            isSaved: isSaved, isAside: isAside, pendingId: pendingId)
        let kept = await withCheckedContinuation { (continuation: CheckedContinuation<LocalDraftStore.Kept, Never>) in
            drafts.put(copy, files: message.files, mustReplace: mustReplace, onlyWithRoom: onlyWithRoom) { continuation.resume(returning: $0) }
        }
        // What was shared from another app is in this copy now: it must not open a second time from there.
        if kept.isWhole, compose?.keptId == message.keptId { ShareInbox.shared.composerKept() }
        return kept
    }

    /// It is over: sent, scheduled, deleted, or in the server's drafts.
    func forgetKept(_ id: String) {
        drafts?.drop(id)
        doubtful.removeAll { $0.keptId == id }
    }

    /// Nothing is left to keep, but its composer goes on.
    func eraseKept(_ id: String) { drafts?.erase(id) }

    /// The composer closes and the message stays on the phone, offered in `DoubtBar`; not when it could not be kept whole.
    func putAside(_ message: ComposeRequest) async -> LocalDraftStore.Kept {
        let kept = await keep(message, isAside: true)
        guard kept.isWhole else { return kept }
        var aside = message
        aside.failure = (message.sendKey?.mayHaveLeft ?? false) ? message.failure : LocalDraft.notSent.text
        setAside(aside)
        return kept
    }

    private func setAside(_ message: ComposeRequest) {
        doubtful.removeAll { $0.keptId == message.keptId }
        doubtful.append(message)
    }

    /// The held send of `message` is over, or nobody will know: its copy says so.
    private func settle(_ message: ComposeRequest, key: SendKey, isAside: Bool) {
        if message.isOnDisk {
            drafts?.update(message.keptId) {
                $0.sendKey = key
                $0.isAside = isAside
                $0.pendingId = nil
            }
        } else {
            var copy = message
            copy.sendKey = key
            Task { await keep(copy, isAside: isAside) }
        }
    }

    /// Once the app is unlocked for the first time: the message that was open when it ended comes back, those that were set aside
    /// are offered, and the sends that were not over are asked about.
    func bringBackKept() async {
        guard let drafts, !broughtBack else { return }
        broughtBack = true
        let all = await drafts.all().filter { kept in kept.id != compose?.keptId && !doubtful.contains { $0.keptId == kept.id } }
        guard !all.isEmpty else { return }
        // The composer names its sender from them.
        if accounts.isEmpty { await restoreAccounts() }
        if accounts.isEmpty { try? await loadAccounts() }
        var first: ComposeRequest?
        for kept in all {
            let request = Self.request(kept)
            if let pendingId = kept.pendingId {
                Task { await watchSend(pendingId, held: .zero, reopen: request, key: kept.sendKey) }
            } else if first == nil, !kept.isAside {
                first = request
            } else {
                setAside(request)
            }
        }
        if let first { await bringBack(first) }
    }

    /// « Remettre en brouillon » a scheduled mail: on the phone first, then cancelled on the server, so that it is never nowhere.
    /// Without an answer to the cancelling it may still leave: the phone's copy says so and asks before it goes again.
    func takeBack(_ mail: ScheduledMail, _ content: ScheduledContent) async throws -> ComposeRequest {
        var request = ComposeRequest(draft: content.draft, files: content.files, reopened: true)
        // Until the server says that it is cancelled, it may leave at its date: an app that ends here must still know it.
        let mayHaveLeft = mail.mayHaveLeft || content.mayHaveLeft
        request.sendKey = content.sendKey(mayHaveLeft: mayHaveLeft, stillScheduled: mail.sendAt)
        request.failure = HeldSend.unknownScheduled.text
        let kept = await keep(request, isAside: true, onlyWithRoom: true)
        guard kept.isWhole else {
            forgetKept(request.keptId)
            throw kept == .full ? TakeBackFailure.tooMany : TakeBackFailure.noRoom
        }
        setAside(request)
        // Written before the cancelling, as the copy is: the list never offers to restore it.
        takenBack.insert(mail.id)
        drafts?.setTakenBack(mail.id, true)
        do {
            try await client.cancelScheduled(id: mail.id)
        } catch let refusal as ScheduledFailure where refusal != .other {
            takenBack.remove(mail.id)
            drafts?.setTakenBack(mail.id, false)
            forgetKept(request.keptId)
            throw refusal
        }
        // Any other failure is no answer, or one that does not say (a gateway's): it may be cancelled already, and this copy the
        // only one. It stays as it is, with its doubt.
        request.sendKey = content.sendKey(mayHaveLeft: mayHaveLeft)
        request.failure = mayHaveLeft ? HeldSend.unknown.text : LocalDraft.notSent.text
        await keep(request, isAside: true)
        setAside(request)
        if !mayHaveLeft { request.failure = nil }
        return request
    }

    /// The scheduled mails turned back into a draft on this phone lately.
    private(set) var takenBack: Set<String> = []

    /// Those of an earlier run of the app too.
    func loadTakenBack() async {
        guard let drafts else { return }
        takenBack.formUnion(await drafts.takenBack())
    }

    enum TakeBackFailure: Error { case noRoom, tooMany }

    /// Opens a message set aside once the screens that cover the app are gone; it stays offered when one stays, or when the composer
    /// is taken. Looked at, not timed: two screens close one after the other.
    func openTakenBack(_ message: ComposeRequest) {
        Task {
            for _ in 0..<50 {
                try? await Task.sleep(for: .milliseconds(100))
                if !Self.isCovered { return reopenDoubtful(message) }
            }
        }
    }

    /// A screen is over the tabs, or still closing.
    private static var isCovered: Bool {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
            .contains { $0.rootViewController?.presentedViewController != nil }
    }

    private static func request(_ kept: LocalDraft) -> ComposeRequest {
        ComposeRequest(
            draft: kept.draft, missed: kept.missed, reopened: true, failure: kept.doubt ?? LocalDraft.notSent.text, sendKey: kept.sendKey,
            keptId: kept.id, typed: kept.typed, isOnDisk: true)
    }

    /// Opens it, or offers it when something else is on screen.
    func bringBack(_ message: ComposeRequest) async {
        if message.isOnDisk { return await open(message, failure: message.failure) }
        guard compose != nil else { return compose = message }
        var aside = message
        aside.failure = message.failure ?? LocalDraft.notSent.text
        setAside(aside)
    }

    /// How long the server is asked what became of the draft before the phone's copy opens as it is.
    private static let standingWait: Duration = .seconds(4)

    /// Opens a message from the phone's copy. `failure`: what a send that is over ended in.
    private func open(_ message: ComposeRequest, failure: String? = nil) async {
        guard let drafts else { return }
        guard let kept = await drafts.draft(message.keptId) else {
            if client.hasCredential { show(LocalDraft.notHere.text, isError: true) }
            return
        }
        var standing = LocalDraftStanding.phone(kept.draft.saved, isElsewhere: false)
        if !isOffline {
            let client = self.client
            let request = Task { try await client.standing(of: kept) }
            if case .success(let found)? = await Bounded.answer(of: request, within: Self.standingWait) { standing = found }
        }
        guard client.hasCredential else { return }
        // Something was opened while the server was asked, or covers the screen: offered instead.
        guard compose == nil, ShareInbox.shared.choosing == nil, !ShareInbox.shared.isCovered() else { return setAside(message) }
        switch standing {
        case .over:
            forgetKept(kept.id)
        case .newer(let draft):
            if kept.isSaved {
                forgetKept(kept.id)
            } else {
                // Never lost: as a message of its own, that no longer replaces the server's.
                drafts.update(kept.id) {
                    $0.isAside = true
                    $0.draft.saved = nil
                }
                setAside(message)
            }
            compose = ComposeRequest(draft: draft, failure: kept.isSaved ? nil : LocalDraft.newerElsewhere.text)
        case .phone(let pointer, let isElsewhere):
            let found = await drafts.files(of: kept)
            guard compose == nil else { return setAside(message) }
            var next = Self.request(kept)
            next.isOnDisk = false
            next.draft.saved = pointer
            next.files = found.files
            next.missed = found.missed
            let said = failure == LocalDraft.notSent.text ? nil : failure
            next.failure = [said ?? kept.doubt, found.lost, isElsewhere ? LocalDraft.changedElsewhere.text : nil].compactMap { $0 }
                .joined(separator: " ").nilIfBlank
            // Offered, not opened, at the next launch should showing it end the app; the composer's first copy says otherwise.
            drafts.update(kept.id) { $0.isAside = true }
            compose = next
        }
    }

    func undoToast() {
        toasts.leave()?.undo?()
    }
}

private extension String {
    var nilIfBlank: String? { isEmpty ? nil : self }
}

extension LocalDraftStore {
    /// Application Support/LocalDrafts: one folder per user and server.
    static var root: URL {
        URL.applicationSupportDirectory.appending(path: "LocalDrafts", directoryHint: .isDirectory)
    }
}

extension KeptMoves {
    /// Application Support/KeptMoves: one folder per user and server.
    static var root: URL {
        URL.applicationSupportDirectory.appending(path: "KeptMoves", directoryHint: .isDirectory)
    }
}

extension MailCache {
    /// Application Support/MailCache: one folder per user and server, and the last session.
    static var root: URL {
        URL.applicationSupportDirectory.appending(path: "MailCache", directoryHint: .isDirectory)
    }
}
