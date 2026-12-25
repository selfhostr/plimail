import PlimailShare
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import UserNotifications

// « Partager › Plimail » from another app.
//
// The design. The extension sends a conversation's share at once; everything else, and whatever it could not finish, is a job
// for the app.
//
//  1. Session. The device token and the server's address are one item of a Keychain group that the app and this extension
//     alone have (`<PLIMAIL_BUNDLE_ID>.session`). The app writes it (SessionVault), this process only reads it
//     (SharedSessionItem.read), for each request; it goes in a header, never in a file, an address or a log.
//  2. Sending, in the foreground, with the progress on the screen. A background URLSession would outlive this process, but a
//     message takes several requests, each made from the answer of the one before, and iOS would write the header with the
//     token to its own files. So this process sends while it is there, with the time iOS grants after it leaves the screen,
//     and hands the job to the app when it cannot finish.
//  3. The job. The files are copied, never loaded, into `Share/staging/<id>` of the App Group's container, with a job.json
//     (ShareJob: ids, texts, clean names, no name of a conversation); one rename to `Share/ready` makes the job visible,
//     whole. The names other apps give are never paths: on disk a file is `file-0`, `file-1`…
//  4. Once only. A job is claimed by renaming its folder to `Share/claimed`. This process claims its own as it makes it, with
//     a file lock that dies with it (ShareLease): until then the app cannot take it. Whoever sends writes down each uploaded
//     file, then the message it is about to ask for; if the answer is lost, or the sender killed, the next one reads the
//     conversation before it sends anything again, not before 90 seconds, and asks the user when in doubt (ShareSender).
//     A mail only opens the composer, after any draft already open, and its job goes when the composer closes.
//  5. The app lock. What this process may show is in `Share/directory.json`, written by the app: with a code on the account
//     (or while the app does not know) the file holds no name at all, and the conversation is chosen in the app, unlocked,
//     which sends. The app's word may be old (a code set on the web): this process asks the server before it shows a name, and
//     again before it sends; a code, an error or no answer in a few seconds is the same as a lock. Signed out there is no file: the share waits for the sign-in.
//  6. Erased: when sent, when the composer closes, when cancelled, at sign-out, and after 24 hours, the next
//     time the app or the extension runs.

final class ShareViewController: UIViewController {
    private let model = ShareModel()

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemBackground
        // A swipe must not drop what was written: « Annuler » does.
        isModalInPresentation = true
        model.close = { [weak self] sent in
            guard let context = self?.extensionContext else { return }
            if sent {
                context.completeRequest(returningItems: [], completionHandler: nil)
            } else {
                context.cancelRequest(withError: CocoaError(.userCancelled))
            }
        }
        let host = UIHostingController(rootView: ShareForm(model: model))
        addChild(host)
        host.view.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(host.view)
        NSLayoutConstraint.activate([
            host.view.topAnchor.constraint(equalTo: view.topAnchor),
            host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
        ])
        host.didMove(toParent: self)
        let items = (extensionContext?.inputItems ?? []).compactMap { $0 as? NSExtensionItem }
        Task { await model.load(items) }
    }
}

/// What is being shared, and where to.
@MainActor @Observable
final class ShareModel {
    enum Phase: Equatable {
        case loading
        case editing
        case sending
        /// Handed over: what to do next.
        case done(String)
        /// Nothing can be kept here.
        case closed(String)
    }

    private(set) var phase = Phase.loading
    private(set) var directory: ShareDirectory?
    private(set) var files: [ShareJob.File] = []
    private(set) var links: [String] = []
    private(set) var texts: [String] = []
    private(set) var title: String?
    /// What was left out, and why.
    private(set) var refusals: [String] = []
    var note = ""
    var destination: ShareJob.Destination?
    var failure: String?
    @ObservationIgnored var close: @MainActor (_ sent: Bool) -> Void = { _ in }

    private let outbox = ShareOutbox.main
    private let id = UUID()
    /// How far the files are (0 to 1).
    private(set) var progress = 0.0
    @ObservationIgnored private var cancelled = false
    @ObservationIgnored private var sending: Task<Void, Never>?

    // MARK: Reading what is shared

    func load(_ items: [NSExtensionItem]) async {
        guard let outbox else {
            phase = .closed(String(localized: "Cette version de Plimail ne peut pas recevoir de partage."))
            return
        }
        outbox.clean(now: .now)
        guard outbox.waitingCount < ShareLimits.maxWaiting else {
            phase = .closed(String(localized: "Trop de partages attendent déjà. Ouvrez Plimail pour les envoyer."))
            return
        }
        let account = outbox.directory()
        if account == nil { destination = .undecided }
        // Asked while the files are copied; no name is on the screen before the answer.
        let checked = Task { await self.checked(account, outbox: outbox) }
        directory = account?.locked()
        do {
            try outbox.stage(id)
        } catch {
            phase = .closed(ShareFailure.storage.text)
            return
        }
        // One after the other: this process has little memory, and the copies share one disk.
        for provider in items.flatMap({ $0.attachments ?? [] }) {
            await take(provider, outbox: outbox)
            if cancelled { return }
        }
        let given = items.compactMap { $0.attributedContentText?.string }.first
        title = ShareText.pageTitle(
            title: items.compactMap { $0.attributedTitle?.string }.first, text: given, hasLink: !links.isEmpty)
        // Some apps share a text as the content of the item, without an attachment.
        if files.isEmpty, links.isEmpty, texts.isEmpty, let given, fits(given) {
            let text = ShareText.clean(given)
            if !text.isEmpty { texts = [text] }
        }
        let names = ShareName.unique(files.map(\.name))
        for index in files.indices { files[index].name = names[index] }
        directory = await checked.value
        if cancelled { return }
        phase = .editing
    }

    /// `account` as it may be shown: without its names unless the server says, now, that it has no code.
    private func checked(_ account: ShareDirectory?, outbox: ShareOutbox) async -> ShareDirectory? {
        guard let account, !account.isLocked else { return account }
        switch await Self.server(account.owner).lock() {
        case .off: return account
        case .on:
            // The names of an account that has a code now leave the container too.
            outbox.save(account.locked())
            return account.locked()
        case .signedOut:
            refusals.append(ShareFailure.signedOut.text)
            return account.locked()
        case .unknown: return account.locked()
        }
    }

    private static func server(_ owner: String) -> ShareHTTPServer {
        ShareHTTPServer(owner: owner, session: { SharedSessionItem.read() })
    }

    private func take(_ provider: NSItemProvider, outbox: ShareOutbox) async {
        func offers(_ type: UTType) -> Bool { provider.hasItemConformingToTypeIdentifier(type.identifier) }
        let media = offers(.image) || offers(.audiovisualContent)
        switch ShareItemKind.of(
            fileURL: offers(.fileURL), media: media, url: offers(.url), plainText: offers(.plainText), data: offers(.data))
        {
        case .file:
            guard files.count < ShareLimits.maxFiles else {
                let text = ShareProblem.tooManyFiles(ShareLimits.maxFiles).text
                if !refusals.contains(text) { refusals.append(text) }
                return
            }
            await takeFile(provider, isImage: offers(.image), outbox: outbox)
        case .link:
            guard let address = await Self.address(provider)?.absoluteString else { return refuse(provider) }
            if let link = SharedLink.web(address) {
                if !links.contains(link) { links.append(link) }
            } else if let text = SharedLink.text(address) {
                texts.append(text)
            }
        case .text:
            guard let raw = await Self.string(provider) else { return refuse(provider) }
            guard fits(raw) else { return }
            let text = ShareText.clean(raw)
            // An address shared as text is a link too.
            if let link = SharedLink.web(text) {
                if !links.contains(link) { links.append(link) }
            } else if !text.isEmpty {
                texts.append(text)
            }
        case .unsupported:
            refuse(provider)
        }
    }

    /// Whether a text can be held with the others: past the length of a mail it goes nowhere, and would only fill the memory.
    private func fits(_ text: String) -> Bool {
        let held = texts.reduce(0) { $0 + $1.utf16.count }
        guard held + text.utf16.count > ShareLimits.maxMailText else { return true }
        refusals.append(ShareProblem.textTooLong(ShareLimits.maxMailText).text)
        return false
    }

    private func takeFile(_ provider: NSItemProvider, isImage: Bool, outbox: ShareOutbox) async {
        let index = files.count
        let limit = ShareLimits.largestCopy(chatFileBytes: directory?.maxFileBytes)
        // The item's own type, never its address (`public.file-url` is data too).
        let type = provider.registeredContentTypes.first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
        do {
            var copy: Copy
            do {
                copy = if let type {
                    try await Self.copy(provider, type: type.identifier, to: outbox, id: id, index: index, limit: limit)
                } else {
                    try await Self.copyFromAddress(provider, to: outbox, id: id, index: index, limit: limit)
                }
            } catch ShareCopyError.unreadable where isImage && provider.canLoadObject(ofClass: UIImage.self) {
                // A picture that exists in memory only (the screenshot editor).
                copy = try await Self.copyPicture(provider, to: outbox, id: id, index: index, limit: limit)
            }
            let ext = (copy.name as NSString).pathExtension
            let declared = type?.preferredMIMEType ?? UTType(filenameExtension: ext)?.preferredMIMEType
            let contentType = ShareType.resolve(declared: declared, head: copy.head)
            files.append(ShareJob.File(name: ShareName.clean(copy.name, contentType: contentType), contentType: contentType, size: copy.size))
        } catch ShareCopyError.tooLarge(let limit) {
            refusals.append(ShareProblem.fileTooLarge(Self.name(of: provider), limit).text)
        } catch {
            refuse(provider)
        }
    }

    private func refuse(_ provider: NSItemProvider) {
        refusals.append(String(localized: "« \(Self.name(of: provider)) » n'a pas pu être lu."))
    }

    private static func name(of provider: NSItemProvider) -> String {
        ShareText.title(provider.suggestedName) ?? String(localized: "Un élément")
    }

    private struct Copy: Sendable {
        var name: String
        var size: Int
        var head: Data
    }

    // The handlers below run on a queue of the item provider's, not on the main actor: they are `@Sendable` and hold only
    // values. A file handed to one is gone when it returns, so it is copied inside.

    private static func copy(
        _ provider: NSItemProvider, type: String, to outbox: ShareOutbox, id: UUID, index: Int, limit: Int
    ) async throws -> Copy {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Copy, any Error>) in
            _ = provider.loadFileRepresentation(forTypeIdentifier: type) { @Sendable url, _ in
                continuation.resume(with: Result {
                    guard let url else { throw ShareCopyError.unreadable }
                    let made = try outbox.stage(url, as: index, of: id, limit: limit)
                    return Copy(name: url.lastPathComponent, size: made.size, head: made.head)
                })
            }
        }
    }

    /// An item that says only where its file is.
    private static func copyFromAddress(
        _ provider: NSItemProvider, to outbox: ShareOutbox, id: UUID, index: Int, limit: Int
    ) async throws -> Copy {
        guard let url = await address(provider), url.isFileURL else { throw ShareCopyError.unreadable }
        return try await Task.detached {
            let access = url.startAccessingSecurityScopedResource()
            defer { if access { url.stopAccessingSecurityScopedResource() } }
            let made = try outbox.stage(url, as: index, of: id, limit: limit)
            return Copy(name: url.lastPathComponent, size: made.size, head: made.head)
        }.value
    }

    private static func copyPicture(
        _ provider: NSItemProvider, to outbox: ShareOutbox, id: UUID, index: Int, limit: Int
    ) async throws -> Copy {
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Copy, any Error>) in
            _ = provider.loadObject(ofClass: UIImage.self) { @Sendable object, _ in
                continuation.resume(with: Result {
                    guard let picture = object as? UIImage, SharePhotos.fits(picture), let data = picture.pngData() else {
                        throw ShareCopyError.unreadable
                    }
                    let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    defer { try? FileManager.default.removeItem(at: file) }
                    try data.write(to: file)
                    let made = try outbox.stage(file, as: index, of: id, limit: limit)
                    return Copy(name: "image.png", size: made.size, head: made.head)
                })
            }
        }
    }

    private static func address(_ provider: NSItemProvider) async -> URL? {
        guard provider.canLoadObject(ofClass: URL.self) else { return nil }
        return await withCheckedContinuation { (continuation: CheckedContinuation<URL?, Never>) in
            _ = provider.loadObject(ofClass: URL.self) { @Sendable url, _ in continuation.resume(returning: url) }
        }
    }

    private static func string(_ provider: NSItemProvider) async -> String? {
        guard provider.canLoadObject(ofClass: String.self) else { return nil }
        return await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
            _ = provider.loadObject(ofClass: String.self) { @Sendable text, _ in continuation.resume(returning: text) }
        }
    }

    // MARK: Handing over

    private func job(to destination: ShareJob.Destination) -> ShareJob {
        ShareJob(
            id: id, createdAt: .now, owner: directory?.owner, destination: destination, note: note, title: title, texts: texts,
            links: links, files: files)
    }

    /// Why « Envoyer » is off, nil when it is not or when nothing is chosen yet.
    var problem: String? {
        guard phase == .editing, let destination else { return nil }
        return job(to: destination).problem(to: destination, chatFileBytes: directory?.maxFileBytes)?.text
    }

    var canSend: Bool { phase == .editing && destination != nil && problem == nil }

    func send() {
        guard canSend, let destination, let outbox else { return }
        let job = job(to: destination)
        // Without a session here (a build without the group), or with a lock, the app sends.
        if destination.isChat, let account = directory, !account.isLocked, outbox.directory()?.isLocked == false,
            SharedSessionItem.read() != nil, SharePhotos.fit(job, in: outbox), let lease = try? outbox.commitClaimed(job)
        {
            sendNow(job, lease: lease, owner: account.owner, outbox: outbox)
            return
        }
        do {
            try outbox.commit(job)
        } catch {
            failure = ShareFailure.storage.text
            return
        }
        let next: String =
            if directory == nil {
                String(localized: "C'est gardé 24 heures. Ouvrez Plimail et connectez-vous pour l'envoyer.")
            } else {
                switch destination {
                case .mail: String(localized: "Votre mail est prêt. Ouvrez Plimail pour l'adresser et l'envoyer.")
                case .undecided: String(localized: "Ouvrez Plimail pour choisir la conversation et l'envoyer.")
                case .conversation, .person: String(localized: "Votre message est prêt. Il part dès que Plimail s'ouvre.")
                }
            }
        phase = .done(next)
        Self.notify(id, destination)
    }

    private func sendNow(_ job: ShareJob, lease: ShareLease, owner: String, outbox: ShareOutbox) {
        phase = .sending
        let server = Self.server(owner)
        let sender = ShareSender(outbox: outbox, server: server)
        let task = Task {
            // The share is claimed already: if this process dies meanwhile, the app has it.
            let lock = await server.lock()
            guard lock == .off, !Task.isCancelled else {
                outbox.release(job, lease)
                self.sent(lock == .signedOut ? .kept(.signedOut) : .notClaimed, job)
                return
            }
            let result = await sender.send(job, lease: lease, prepare: SharePhotos.jpegs(outbox)) { share in
                Task { @MainActor in self.report(share) }
            }
            self.sent(result, job)
        }
        sending = task
        // Off the screen, iOS still leaves some time; when it is over the share goes to the app.
        let done = DispatchSemaphore(value: 0)
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Plimail share") { @Sendable expired in
            if expired { task.cancel() } else { done.wait() }
        }
        Task {
            await task.value
            done.signal()
        }
    }

    private func report(_ share: Double) { progress = max(progress, share) }

    private func sent(_ result: ShareResult, _ job: ShareJob) {
        sending = nil
        switch result {
        case .sent:
            phase = .done(String(localized: "Message envoyé."))
            Task {
                try? await Task.sleep(for: .seconds(1))
                self.finish()
            }
            return
        case .kept(.signedOut):
            phase = .done(String(localized: "Reconnectez-vous dans Plimail. Votre partage est gardé 24 heures."))
        case .kept(let failure) where !failure.isAutomatic:
            phase = .done(String(localized: "\(failure.text) Votre partage est gardé 24 heures dans Plimail."))
        case .kept, .notClaimed:
            phase = .done(String(localized: "Votre message n'est pas encore parti. Plimail s'en charge dès qu'il s'ouvre."))
        }
        Self.notify(job.id, job.destination)
    }

    /// « Continuer dans Plimail » : stops here, the app goes on from what is already uploaded.
    func handOver() { sending?.cancel() }

    /// The way to the app: a share extension may not open it. No name and nothing of the content; without the permission
    /// nothing shows, and the screen has said what to do.
    private static func notify(_ id: UUID, _ destination: ShareJob.Destination) {
        let content = UNMutableNotificationContent()
        content.title = String(localized: "Partage prêt")
        content.body =
            destination == .mail
            ? String(localized: "Touchez pour finir votre mail.") : String(localized: "Touchez pour l'envoyer avec Plimail.")
        content.threadIdentifier = ShareNotice.prefix
        let request = UNNotificationRequest(identifier: ShareNotice.identifier(id), content: content, trigger: nil)
        UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
    }

    func finish() { close(true) }

    func cancel() {
        cancelled = true
        outbox?.abandon(id)
        close(false)
    }
}

/// The screen: what is shared, a message, where to.
struct ShareForm: View {
    @Bindable var model: ShareModel

    var body: some View {
        NavigationStack {
            Group {
                switch model.phase {
                case .loading: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                case .editing: form
                case .sending: sending
                case .done(let text): message("checkmark.circle", text) { model.finish() }
                case .closed(let text): message("exclamationmark.circle", text) { model.cancel() }
                }
            }
            .navigationTitle("Plimail")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if model.phase == .loading || model.phase == .editing {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Annuler") { model.cancel() }.accessibilityIdentifier("shareCancel")
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button(model.destination == .undecided ? String(localized: "Garder") : String(localized: "Envoyer")) { model.send() }
                            .disabled(!model.canSend)
                            .accessibilityIdentifier("shareSend")
                    }
                }
            }
        }
        .tint(.primary)
    }

    private var sending: some View {
        VStack(spacing: 20) {
            Text("Envoi…").accessibilityIdentifier("shareSending")
            ProgressView(value: model.progress)
            Button("Continuer dans Plimail") { model.handOver() }.buttonStyle(.bordered).accessibilityIdentifier("shareHandOver")
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var form: some View {
        List {
            Section {
                ForEach(Array(model.files.enumerated()), id: \.offset) { _, file in
                    row(Self.symbol(file.contentType), file.name, Int64(file.size).formatted(.byteCount(style: .file)))
                }
                ForEach(model.links, id: \.self) { row("link", model.title ?? $0, model.title == nil ? nil : $0) }
                ForEach(Array(model.texts.enumerated()), id: \.offset) { _, text in row("text.alignleft", text, nil) }
                TextField("Votre message", text: $model.note, axis: .vertical)
                    .lineLimit(1...6)
                    .accessibilityIdentifier("shareNote")
            } footer: {
                let notes = model.refusals + [model.problem, model.failure].compactMap { $0 }
                if !notes.isEmpty {
                    Text(notes.joined(separator: "\n")).foregroundStyle(.red).accessibilityIdentifier("shareProblem")
                }
            }
            if let directory = model.directory {
                SharePlacePicker(directory: directory, selection: $model.destination)
            } else {
                Section {
                    Text("Vous n'êtes pas connecté à Plimail. Ce que vous partagez peut être gardé 24 heures sur ce téléphone, jusqu'à votre connexion.")
                        .accessibilityIdentifier("shareSignedOut")
                }
            }
        }
    }

    private func row(_ symbol: String, _ title: String, _ detail: String?) -> some View {
        HStack(spacing: 12) {
            Image(systemName: symbol).foregroundStyle(.secondary).frame(width: 24).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).lineLimit(2)
                if let detail { Text(detail).font(.footnote).foregroundStyle(.secondary).lineLimit(1) }
            }
        }
        .accessibilityElement(children: .combine)
    }

    private static func symbol(_ type: String) -> String {
        if type.hasPrefix("image/") { return "photo" }
        if type.hasPrefix("video/") { return "film" }
        return type.hasPrefix("audio/") ? "waveform" : "doc"
    }

    private func message(_ symbol: String, _ text: String, _ close: @escaping () -> Void) -> some View {
        VStack(spacing: 16) {
            Image(systemName: symbol).font(.largeTitle).foregroundStyle(.secondary).accessibilityHidden(true)
            Text(text).multilineTextAlignment(.center).accessibilityIdentifier("shareMessage")
            Button("OK", action: close).buttonStyle(.bordered).accessibilityIdentifier("shareClose")
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}
