public import Foundation

/// One share, from the extension's « Envoyer » to its message or its draft: `job.json` in the job's own folder of the App
/// Group's container (ShareOutbox), next to its files. It holds no session, no address of the server and no name of a
/// conversation, only ids.
public struct ShareJob: Codable, Equatable, Sendable, Identifiable {
    public static let currentVersion = 1

    public enum Destination: Codable, Equatable, Hashable, Sendable {
        /// The composer, with the files attached.
        case mail
        case conversation(String)
        /// A person without a direct message yet: it is opened when the share is sent.
        case person(String)
        /// Chosen in the app: the app lock is on, or nobody is signed in.
        case undecided

        public var isChat: Bool {
            switch self {
            case .conversation, .person: true
            case .mail, .undecided: false
            }
        }
    }

    /// A file of the share. On disk it is `file-<index>`: the name another app gave is never a path.
    public struct File: Codable, Equatable, Sendable {
        public var name: String
        public var contentType: String
        public var size: Int
        /// The server's id once uploaded to `uploadedTo`: a retry does not send the bytes again.
        public var attachmentId: String?

        public init(name: String, contentType: String, size: Int, attachmentId: String? = nil) {
            self.name = name
            self.contentType = contentType
            self.size = size
            self.attachmentId = attachmentId
        }
    }

    /// The message asked of the server, written down before it is asked. While it is there, the message may have been
    /// stored: nothing is sent again before the conversation was read (ShareDelivery.verdict).
    public struct Attempt: Codable, Equatable, Sendable {
        public var conversationId: String
        /// The newest message of the conversation just before.
        public var lastSeq: String
        public var startedAt: Date
        public var text: String
        public var attachmentIds: [String]
    }

    public var version = ShareJob.currentVersion
    public var id: UUID
    public var createdAt: Date
    /// The account it was shared with (ShareDirectory.owner); nil when nobody was signed in: the next sign-in takes it.
    public var owner: String?
    public var destination: Destination
    /// What the user wrote in the message field.
    public var note: String
    /// The title of the shared page.
    public var title: String?
    public var texts: [String]
    public var links: [String]
    public var files: [File]
    public var uploadedTo: String?
    public var attempt: Attempt?
    public var failure: ShareFailure?
    public var tries = 0
    /// Not before this, unless the user asks or the network comes back.
    public var nextTry: Date?

    public init(
        id: UUID = UUID(), createdAt: Date, owner: String?, destination: Destination, note: String = "", title: String? = nil,
        texts: [String] = [], links: [String] = [], files: [File] = []
    ) {
        self.id = id
        self.createdAt = createdAt
        self.owner = owner
        self.destination = destination
        self.note = note
        self.title = title
        self.texts = texts
        self.links = links
        self.files = files
    }

    public func isExpired(at now: Date, grace: TimeInterval = 0) -> Bool {
        abs(now.timeIntervalSince(createdAt)) > ShareLimits.lifetime + grace
    }

    /// The note, the shared texts, then the links the text does not already hold, a blank line between them.
    public var text: String {
        var parts = ([note] + texts).map(ShareText.clean).filter { !$0.isEmpty }
        for link in links where !parts.contains(where: { $0.contains(link) }) { parts.append(link) }
        return parts.joined(separator: "\n\n")
    }

    /// The subject of the draft: the page's title.
    public var subject: String { ShareText.title(title) ?? "" }

    /// The title of the post when the conversation is a posts channel, which wants one.
    public var postTitle: String {
        ShareText.title(title) ?? ShareText.title(text.split(separator: "\n").first.map(String.init)) ?? files.first?.name ?? String(localized: "Partage", bundle: .module)
    }

    /// Why it cannot go to `destination`, nil when it can. `chatFileBytes`: the server's limit when known.
    public func problem(to destination: Destination, chatFileBytes: Int?) -> ShareProblem? {
        if files.isEmpty && text.isEmpty { return .empty }
        if files.count > ShareLimits.maxFiles { return .tooManyFiles(ShareLimits.maxFiles) }
        let length = text.utf16.count
        switch destination {
        case .conversation, .person:
            let limit = chatFileBytes ?? ShareLimits.defaultFileBytes
            if let big = files.first(where: { $0.size > limit }) { return .fileTooLarge(big.name, limit) }
            if length > ShareLimits.maxChatText { return .textTooLong(ShareLimits.maxChatText) }
        case .mail:
            if files.reduce(0, { $0 + $1.size }) > ShareLimits.maxMailBytes { return .mailTooLarge(ShareLimits.maxMailBytes) }
            if length > ShareLimits.maxMailText { return .textTooLong(ShareLimits.maxMailText) }
        case .undecided:
            if length > ShareLimits.maxMailText { return .textTooLong(ShareLimits.maxMailText) }
        }
        return nil
    }
}

/// What the user must change before the share can go.
public enum ShareProblem: Error, Equatable, Sendable {
    case empty
    case tooManyFiles(Int)
    case fileTooLarge(String, Int)
    case mailTooLarge(Int)
    case textTooLong(Int)

    public var text: String {
        switch self {
        case .empty: String(localized: "Rien à envoyer.", bundle: .module)
        case .tooManyFiles(let most): String(localized: "\(most) fichiers au plus à la fois.", bundle: .module)
        case .fileTooLarge(let name, let limit): String(localized: "« \(name) » est trop volumineux : \(Self.megabytes(limit)) au plus par fichier.", bundle: .module)
        case .mailTooLarge(let limit): String(localized: "Les pièces jointes d'un mail ne peuvent pas dépasser \(Self.megabytes(limit)).", bundle: .module)
        case .textTooLong(let limit): String(localized: "Le texte est trop long : \(limit) caractères au plus.", bundle: .module)
        }
    }

    static func megabytes(_ bytes: Int) -> String {
        bytes >= 1 << 20 ? String(localized: "\(bytes >> 20) Mo", bundle: .module) : String(localized: "\(max(1, bytes >> 10)) Ko", bundle: .module)
    }
}

/// Why a share was not sent.
public enum ShareFailure: Error, Codable, Equatable, Sendable {
    case offline
    /// The server did not answer, or answered that it cannot now.
    case server
    /// The message went and its answer did not come back: the conversation is read before anything else.
    case unconfirmed
    /// Read, and still not known: only the user can say.
    case unsure
    case problem(String)
    /// The conversation is gone, or the user may not write in it.
    case refused
    case noChat
    case signedOut
    /// The phone could not write (a full disk).
    case storage

    /// Tried again without the user.
    public var isAutomatic: Bool {
        switch self {
        case .offline, .server, .unconfirmed: true
        case .unsure, .problem, .refused, .noChat, .signedOut, .storage: false
        }
    }

    public var text: String {
        switch self {
        case .offline: String(localized: "Hors ligne : il partira au retour du réseau.", bundle: .module)
        case .server: String(localized: "Le serveur ne répond pas : nouvel essai bientôt.", bundle: .module)
        case .unconfirmed: String(localized: "Réponse du serveur perdue : vérification avant tout nouvel envoi.", bundle: .module)
        case .unsure: String(localized: "Il est peut-être déjà arrivé : regardez la conversation avant de le renvoyer.", bundle: .module)
        case .problem(let text): text
        case .refused: String(localized: "La conversation n'existe plus ou refuse ce message.", bundle: .module)
        case .noChat: String(localized: "La messagerie n'est pas disponible pour ce compte.", bundle: .module)
        case .signedOut: String(localized: "Reconnectez-vous dans Plimail : il est gardé jusque-là.", bundle: .module)
        case .storage: String(localized: "Le téléphone n'a plus de place.", bundle: .module)
        }
    }
}

public enum ShareRetry {
    /// The wait after the `tries`-th failure.
    public static func delay(after tries: Int) -> TimeInterval {
        let steps: [TimeInterval] = [5, 15, 60, 300, 900]
        return steps[min(max(tries, 1), steps.count) - 1]
    }

    /// Whether `job` goes now by itself. `nudged`: the app came back to the front, or the network did.
    public static func isDue(_ job: ShareJob, at now: Date, nudged: Bool) -> Bool {
        guard job.destination.isChat, !job.isExpired(at: now) else { return false }
        guard let failure = job.failure else { return true }
        // Signed in again since.
        if failure == .signedOut { return nudged }
        guard failure.isAutomatic else { return false }
        return nudged || (job.nextTry ?? .distantPast) <= now
    }
}
