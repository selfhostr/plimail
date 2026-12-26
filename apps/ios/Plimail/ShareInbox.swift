import Foundation
import Observation
import PlimailKit
import PlimailShare
import SwiftUI
import UIKit
import UserNotifications

/// What other apps shared to Plimail (ShareExtension/ShareViewController.swift says how it gets here): the app opens a mail
/// in the composer, and sends to a conversation what the extension did not send itself, once signed in and unlocked. One
/// share at a time, claimed first (ShareOutbox), so that none is sent twice; what did not go stays on the phone for a day
/// and shows in `ShareBar`. It also writes what the extension may show of the account (ShareDirectory).
@MainActor @Observable
final class ShareInbox {
    static let shared = ShareInbox()

    /// The shares waiting, the oldest first; the one being sent and the one in the composer are not among them.
    private(set) var waiting: [ShareJob] = []
    /// The share on its way, and how far its files are (0 to 1).
    private(set) var sending: UUID?
    private(set) var progress = 0.0
    /// The share whose conversation is being chosen.
    var choosing: ShareJob?

    @ObservationIgnored private let outbox: ShareOutbox?
    @ObservationIgnored private weak var store: MailStore?
    @ObservationIgnored private weak var model: AppModel?
    @ObservationIgnored private var owner: String?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var timer: Task<Void, Never>?
    /// What goes next, and what the last tries said.
    @ObservationIgnored private var schedule = ShareSchedule()
    /// « Plus tard »: not asked again before the app comes back.
    @ObservationIgnored private var postponed: Set<UUID> = []
    /// The claimed share the composer shows, and the request it was opened with.
    @ObservationIgnored private var composing: (job: ShareJob, request: UUID)?
    @ObservationIgnored private var lastFeed: Date?

    private init() {
        outbox = ShareOutbox.main
        // Before the first claim of this process: whatever is claimed was, by one that died.
        outbox?.recover()
        // AppModel makes this object at each launch, signed in or not: what is too old goes in any case.
        outbox?.clean(now: .now)
        Connectivity.shared.onReconnect { ShareInbox.shared.wake() }
    }

    // MARK: The account

    /// The main screen of `store`'s user is there.
    func start(store: MailStore, model: AppModel) {
        guard outbox != nil, store.sample == nil else { return }
        self.store = store
        self.model = model
        owner = ShareDirectory.owner(serverURL: store.client.serverURL, userId: store.user.id)
    }

    /// Nobody is signed in any more. On a sign-out (`forget`) nothing shared stays; when the session was refused the shares
    /// wait for the next sign-in, which drops them if it is somebody else's.
    func signedOut(forget: Bool) {
        task?.cancel()
        timer?.cancel()
        task = nil
        timer = nil
        sending = nil
        owner = nil
        store = nil
        waiting = []
        choosing = nil
        schedule = ShareSchedule()
        postponed = []
        lastFeed = nil
        outbox?.clearDirectory()
        if forget {
            composing = nil
            outbox?.removeAll()
        } else if let open = composing {
            composing = nil
            outbox?.release(open.job)
        }
    }

    // MARK: Sending

    /// The app is in front, or the network is back: everything that can go is tried again, and what waits for a choice asks.
    func wake() {
        guard let outbox, let store, owner != nil else { return }
        if outbox.clean(now: .now) > 0 {
            store.show(String(localized: "Un partage non envoyé depuis plus de 24 heures a été effacé."), isError: true)
        }
        schedule.wake(outbox.waiting())
        postponed = []
        pump()
        Task { await Self.removeNotices() }
    }

    /// Does the next thing there is to do: nothing while the app is locked.
    func pump() {
        guard let outbox, let store, let model, let owner, !model.locked else { return }
        composerMayHaveClosed()
        // What the extension was sending when it was closed or killed; one it still sends is looked at again soon.
        let extensionSends = outbox.takeOver()
        // Shared while nobody was signed in, or as somebody else, even since this screen is there.
        outbox.adopt(owner: owner)
        waiting = schedule.waiting(outbox.waiting(), owner: owner)
        present(owner)
        timer?.cancel()
        timer = nil
        guard task == nil else { return }
        guard let next = schedule.next(waiting, at: .now) else {
            waitForNextTry(extensionSends: extensionSends)
            return
        }
        let id = next.id
        waiting.removeAll { $0.id == id }
        sending = id
        progress = 0
        let client = store.client
        let sender = ShareSender(outbox: outbox, server: ShareHTTPServer(owner: owner, session: { client.shareSession() }))
        // Leaving the app right after must not cut a short upload.
        let background = BackgroundTime("Plimail partage")
        task = Task {
            let result = await sender.send(id, owner: owner, prepare: Self.jpegs(outbox)) { share in
                Task { @MainActor in ShareInbox.shared.report(share, of: id) }
            }
            background.end()
            self.finished(id, result)
        }
    }

    private func waitForNextTry(extensionSends: Bool) {
        var times = [schedule.nextTry(waiting)].compactMap { $0 }
        if extensionSends { times.append(.now.addingTimeInterval(10)) }
        guard let first = times.min() else { return }
        timer = Task {
            // Never in a tight loop, even for a time already past.
            do { try await Task.sleep(for: .seconds(max(1, first.timeIntervalSinceNow))) } catch { return }
            self.timer = nil
            self.pump()
        }
    }

    private func report(_ share: Double, of id: UUID) {
        if sending == id { progress = max(progress, share) }
    }

    private func finished(_ id: UUID, _ result: ShareResult) {
        // Signed out meanwhile: this share is no longer this screen's.
        guard sending == id else { return }
        sending = nil
        task = nil
        schedule.record(result, of: id, at: .now)
        switch result {
        case .sent:
            store?.show(String(localized: "Partage envoyé"))
            // The live frame brings the message; this is for a socket that is not there.
            if let chat = store?.chat, chat.phase == .ready { Task { await chat.refresh() } }
        case .kept(.signedOut):
            model?.sessionEnded()
            return
        case .kept(let failure):
            if !failure.isAutomatic { store?.show(String(localized: "Partage non envoyé. \(failure.text)"), isError: true) }
        case .notClaimed: break
        }
        pump()
    }

    /// « Réessayer ».
    func retry(_ id: UUID) {
        outbox?.retry(id)
        schedule.reset(id)
        pump()
    }

    /// « Supprimer » : the share and its files leave the phone.
    func discard(_ id: UUID) {
        outbox?.discard(id)
        pump()
    }

    func choose(_ destination: ShareJob.Destination, for job: ShareJob) {
        choosing = nil
        outbox?.choose(destination, for: job.id)
        schedule.reset(job.id)
        sheetClosed()
    }

    func postpone(_ job: ShareJob) {
        postponed.insert(job.id)
        if choosing?.id == job.id { choosing = nil }
    }

    /// The photos the chat would not show (HEIC) go as JPEG, as when they are picked in the app.
    private nonisolated static func jpegs(_ outbox: ShareOutbox) -> @Sendable (inout ShareJob) -> Void {
        { job in
            for index in job.files.indices {
                let file = job.files[index]
                guard ["image/heic", "image/heif"].contains(file.contentType), file.attachmentId == nil else { continue }
                autoreleasepool {
                    guard let data = try? Data(contentsOf: outbox.file(job.id, index), options: .mappedIfSafe),
                        let jpeg = UIImage(data: data)?.jpegData(compressionQuality: 0.85)
                    else { return }
                    let name = (file.name as NSString).deletingPathExtension + ".jpg"
                    try? outbox.replace(jpeg, at: index, of: &job, name: name, contentType: "image/jpeg")
                }
            }
        }
    }

    // MARK: The composer and the choice

    /// Whether a sheet of the main screen hides it: a sheet cannot come over another.
    @ObservationIgnored var isCovered: @MainActor () -> Bool = { false }

    /// Opens the next mail in the composer, else asks where the next share goes. An open draft is never replaced.
    private func present(_ owner: String) {
        guard let outbox, let store, store.compose == nil, composing == nil, choosing == nil, !isCovered(),
            MailtoRoute.shared.pending == nil
        else { return }
        if let mail = waiting.first(where: { $0.destination == .mail && $0.failure == nil }), let job = outbox.claim(mail.id) {
            guard job.owner == owner else { return outbox.release(job) }
            waiting.removeAll { $0.id == job.id }
            var files: [OutgoingMessage.File] = []
            var missed = MissedFiles()
            for (index, file) in job.files.enumerated() {
                guard let data = try? Data(contentsOf: outbox.file(job.id, index), options: .mappedIfSafe) else {
                    missed.miss(file.name)
                    continue
                }
                files.append(OutgoingMessage.File(filename: file.name, contentType: file.contentType, data: data))
            }
            let request = MailStore.ComposeRequest(draft: Draft(subject: job.subject, body: job.text), files: files, missed: missed)
            composing = (job, request.id)
            store.compose = request
            if files.count < job.files.count {
                store.show(String(localized: "Un fichier partagé n'a pas pu être lu."), isError: true)
            }
            return
        }
        choosing = waiting.first { $0.destination == .undecided && !postponed.contains($0.id) }
    }

    /// A sheet of the main screen closed: what it hid can come, once it is gone.
    func sheetClosed() {
        composerMayHaveClosed()
        Task {
            try? await Task.sleep(for: .milliseconds(500))
            self.pump()
        }
    }

    /// The composer closed on a share (sent, or given up): it is done. Until then its files stay, and an app that dies with
    /// the composer open opens it again.
    private func composerMayHaveClosed() {
        guard let open = composing, store?.compose?.id != open.request else { return }
        composing = nil
        outbox?.finish(open.job.id)
    }

    /// The message the composer opened on a share is kept on the phone by itself now, files included.
    func composerKept() {
        guard let open = composing, store?.compose?.id == open.request else { return }
        composing = nil
        outbox?.finish(open.job.id)
    }

    // MARK: What the extension may show

    /// Writes the channels and the people for the share sheet; with a code on the account, or while that is not known, that
    /// there is one and no name. Reads the server at most once a minute, unless the chat already did.
    func feed() async {
        guard let outbox, let store, let model, let owner else { return }
        let lock = model.lockSettings
        let chat = store.chat
        var me = chat.me
        var conversations = chat.conversations
        var members = chat.members
        // The chat reads its members after its list: without them the people would be missing.
        if chat.phase != .ready || members.isEmpty, lock?.hasPin == false {
            if let lastFeed, Date.now.timeIntervalSince(lastFeed) < 60 { return }
            guard let read = try? await store.client.chatMe() else { return }
            me = read
            if read.org != nil {
                guard let list = try? await store.client.chatConversations(), let people = try? await store.client.chatMembers()
                else { return }
                conversations = list
                members = people
            }
            // Signed out, or a code set, while the server answered.
            guard self.owner == owner, model.lockSettings == lock else { return }
            lastFeed = .now
        }
        if lock?.hasPin == false {
            guard me != nil else { return }
            outbox.save(ShareDirectory(owner: owner, lock: lock, me: me, conversations: conversations, members: members))
        } else {
            lastFeed = nil
            let kept = outbox.directory()
            outbox.save(
                ShareDirectory(
                    owner: owner, isLocked: true, hasChat: me.map { $0.org != nil } ?? kept?.hasChat ?? true,
                    maxFileBytes: me?.features.maxAttachmentBytes ?? kept?.maxFileBytes, places: []))
        }
    }

    /// The places as the extension would list them, for the choice made here, unlocked.
    func directory(of store: MailStore) -> ShareDirectory {
        ShareDirectory(
            owner: owner ?? "", lock: LockSettings(hasPin: false, minutes: 0), me: store.chat.me,
            conversations: store.chat.conversations, members: store.chat.members)
    }

    private static func removeNotices() async {
        let center = UNUserNotificationCenter.current()
        let ids = await center.deliveredNotifications().map(\.request.identifier).filter { $0.hasPrefix(ShareNotice.prefix) }
        if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
    }
}

/// Over the tabs while a share is on its way or could not go: how far it is, why it waits, and what can be done.
struct ShareBar: View {
    private let shares = ShareInbox.shared
    @State private var deleting: ShareJob?

    /// The first that needs to be seen: a mail opens by itself.
    private var stuck: ShareJob? { shares.waiting.first { $0.failure != nil || $0.destination == .undecided } }

    var body: some View {
        if shares.sending != nil {
            VStack(alignment: .leading, spacing: 6) {
                Text("Envoi du partage…").plimailFont(14).foregroundStyle(Color.ink)
                ProgressView(value: shares.progress).tint(Color.ink)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .background(Color.surface2)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("shareBarSending")
        } else if let job = stuck {
            HStack(spacing: 4) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).plimailFont(14, weight: .semibold).foregroundStyle(Color.ink)
                    Text(job.failure?.text ?? String(localized: "Choisissez où l'envoyer."))
                        .plimailFont(13).foregroundStyle(Color.ink2).lineLimit(3)
                }
                Spacer(minLength: 0)
                Button(job.failure == nil ? String(localized: "Choisir") : String(localized: "Réessayer")) {
                    if job.failure == nil { shares.choosing = job } else { shares.retry(job.id) }
                }
                .plimailFont(14, weight: .semibold)
                .foregroundStyle(Color.ink)
                .frame(minHeight: 44)
                .accessibilityIdentifier("shareBarRetry")
                Button {
                    deleting = job
                } label: {
                    Image(systemName: "trash").plimailFont(15).foregroundStyle(Color.ink2)
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .accessibilityLabel(String(localized: "Supprimer ce partage"))
                .accessibilityIdentifier("shareBarDelete")
            }
            .buttonStyle(.plain)
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .padding(.vertical, 4)
            .background(Color.warning.opacity(0.18))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("shareBar")
            .themedConfirmation(
                String(localized: "Supprimer ce partage ?"),
                isPresented: Binding(get: { deleting != nil }, set: { if !$0 { deleting = nil } }),
                message: String(localized: "Il ne sera pas envoyé et ses fichiers seront effacés de Plimail.")
            ) {
                guard let id = deleting?.id else { return [] }
                return [
                    MenuAction(title: String(localized: "Supprimer"), symbol: "trash", role: .destructive, identifier: "shareBarDeleteConfirm") {
                        shares.discard(id)
                    }
                ]
            }
        }
    }

    private var title: String {
        let count = shares.waiting.filter { $0.failure != nil || $0.destination == .undecided }.count
        return count == 1 ? String(localized: "Un partage n'est pas envoyé") : String(localized: "\(count) partages ne sont pas envoyés")
    }
}

/// Where a share goes, when the extension could not ask: the app lock was on, or nobody was signed in.
struct ShareChoiceSheet: View {
    let job: ShareJob
    @Environment(MailStore.self) private var store
    @State private var selection: ShareJob.Destination?

    private var problem: String? {
        selection.flatMap { job.problem(to: $0, chatFileBytes: store.chat.me?.features.maxAttachmentBytes) }?.text
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(Array(job.files.enumerated()), id: \.offset) { _, file in
                        LabeledContent(file.name, value: Int64(file.size).formatted(.byteCount(style: .file)))
                    }
                    if !job.text.isEmpty { Text(job.text).lineLimit(4) }
                } footer: {
                    if let problem { Text(problem).foregroundStyle(Color.warningInk) }
                }
                SharePlacePicker(directory: ShareInbox.shared.directory(of: store), selection: $selection)
            }
            .navigationTitle("Votre partage")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Plus tard") { ShareInbox.shared.postpone(job) }.accessibilityIdentifier("shareLater")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Envoyer") {
                        if let selection { ShareInbox.shared.choose(selection, for: job) }
                    }
                    .disabled(selection == nil || problem != nil)
                    .accessibilityIdentifier("shareChoose")
                }
            }
        }
        .task { if store.chat.phase != .ready { await store.chat.refresh() } }
        // Swiped down is « Plus tard » too: it stays in the bar.
        .onDisappear { ShareInbox.shared.postpone(job) }
    }
}
