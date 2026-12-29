public import Foundation

/// An event deleted where it was and not known to be where it is wanted, kept on the phone from before the delete until the end:
/// the app killed, or the session refused in between, loses nothing.
public struct KeptMove: Sendable, Codable, Equatable, Identifiable {
    /// Told to the person: from then on they alone decide, and nothing is created by itself.
    public enum Notice: String, Sendable, Codable {
        /// The delete did not go: it is in its first calendar.
        case stillThere
        /// It is in no calendar.
        case removed
        /// A creation was sent, and nobody can tell what became of it.
        case unsure
    }

    static let format = 1
    static let event = "event"

    /// Of the file: another one is not read.
    var format = KeptMove.format
    var kind = KeptMove.event
    let userId: String
    let server: URL
    public internal(set) var content: NewEvent
    var progress: MoveProgress
    public internal(set) var notice: Notice?

    public var id: UUID { progress.id }

    /// What is said of it, its title apart; nil while there is nothing to say.
    public var text: String? { words?.text }

    var words: Translated? {
        switch notice {
        case nil: nil
        case .stillThere: titled { KeptMove.stillThere($0) }
        case .removed: CreateRemoved(unsure: false, cause: CreateProblem.noAnswer).words(forContact: false)
        case .unsure: CreateRemoved(unsure: true, cause: CreateProblem.noAnswer).words(forContact: false)
        }
    }

    public var title: String { titled { Translated(fr: $0, en: $0, de: $0, it: $0) }.text }

    private func titled(_ words: (String) -> Translated) -> Translated {
        let summary: String = content.summary.trimmingCharacters(in: .whitespacesAndNewlines)
        guard summary.isEmpty else { return words(summary) }
        let none = Self.untitled
        return Translated(fr: words(none.fr).fr, en: words(none.en).en, de: words(none.de).de, it: words(none.it).it)
    }

    private static let untitled = Translated(fr: "(sans titre)", en: "(untitled)", de: "(ohne Titel)", it: "(senza titolo)")

    static func stillThere(_ title: String) -> Translated {
        Translated(
            fr: "« \(title) » n'a pas changé d'agenda : l'événement est toujours dans son premier agenda.",
            en: "“\(title)” was not moved: the event is still in its first calendar.",
            de: "„\(title)“ wurde nicht verschoben: Der Termin steht noch in seinem ersten Kalender.",
            it: "«\(title)» non è stato spostato: l'evento è ancora nel suo primo calendario.")
    }

    /// The form was closed, and the server cannot be asked for now.
    public var underWayText: String { underWay.text }

    var underWay: Translated {
        titled {
            Translated(
                fr: "« \($0) » est en cours de déplacement et n'est pas encore enregistré.",
                en: "“\($0)” is being moved and is not saved yet.",
                de: "„\($0)“ wird gerade verschoben und ist noch nicht gespeichert.",
                it: "«\($0)» è in fase di spostamento e non è ancora salvato.")
        }
    }

    // MARK: Signing out

    /// What a sign-out loses. `isLocked`: the app is, and no title shows.
    public static func leavingText(_ moves: [KeptMove], isLocked: Bool) -> String { leaving(moves, isLocked: isLocked).text }

    static func leaving(_ moves: [KeptMove], isLocked: Bool) -> Translated {
        if moves.count == 1, let move = moves.first {
            let first = isLocked ? oneUnderWay : move.underWay
            return Translated(
                fr: first.fr + " Si vous vous déconnectez maintenant, il sera perdu.",
                en: first.en + " If you sign out now, it will be lost.",
                de: first.de + " Wenn Sie sich jetzt abmelden, geht er verloren.",
                it: first.it + " Se esci ora, andrà perso.")
        }
        let count = moves.count
        return Translated(
            fr: "\(count) événements sont en cours de déplacement et ne sont pas encore enregistrés. Si vous vous déconnectez maintenant, ils seront perdus.",
            en: "\(count) events are being moved and are not saved yet. If you sign out now, they will be lost.",
            de: "\(count) Termine werden gerade verschoben und sind noch nicht gespeichert. Wenn Sie sich jetzt abmelden, gehen sie verloren.",
            it: "\(count) eventi sono in fase di spostamento e non sono ancora salvati. Se esci ora, andranno persi.")
    }

    private static let oneUnderWay = Translated(
        fr: "Un événement est en cours de déplacement et n'est pas encore enregistré.",
        en: "An event is being moved and is not saved yet.",
        de: "Ein Termin wird gerade verschoben und ist noch nicht gespeichert.",
        it: "Un evento è in fase di spostamento e non è ancora salvato.")
    public static let retry = Translated(fr: "Réessayer", en: "Try again", de: "Erneut versuchen", it: "Riprova")
    public static let leaveAnyway = Translated(
        fr: "Se déconnecter quand même", en: "Sign out anyway", de: "Trotzdem abmelden", it: "Esci comunque")

    // MARK: The notice

    public static let reopen = Translated(fr: "Rouvrir", en: "Open again", de: "Erneut öffnen", it: "Riapri")
    public static let discard = Translated(fr: "Abandonner", en: "Discard", de: "Verwerfen", it: "Elimina")

    /// Asked before it is given up.
    public var discardText: String { discardWords.text }

    var discardWords: Translated {
        let isUnsure: Bool = notice == .unsure
        return titled {
            if isUnsure {
                return Translated(
                    fr: "Abandonner « \($0) » ? S'il n'est pas dans l'agenda choisi, il sera perdu.",
                    en: "Discard “\($0)”? If it is not in the chosen calendar, it will be lost.",
                    de: "„\($0)“ verwerfen? Wenn der Termin nicht im gewählten Kalender steht, geht er verloren.",
                    it: "Eliminare «\($0)»? Se non è nel calendario scelto, andrà perso.")
            }
            return Translated(
                fr: "Abandonner « \($0) » ? Il n'est plus dans aucun agenda et sera perdu.",
                en: "Discard “\($0)”? It is no longer in any calendar and will be lost.",
                de: "„\($0)“ verwerfen? Der Termin steht in keinem Kalender mehr und geht verloren.",
                it: "Eliminare «\($0)»? Non è più in nessun calendario e andrà perso.")
        }
    }
}

/// The `KeptMove`s of one person on one server, one file each, written whole or not at all:
///
///     <root>/<user and server>/<move>.json
///
/// Out of the backups, and readable from the first unlock of the phone on, as the messages being written (`LocalDraftStore`): the
/// answer to a delete can come once the phone is locked again. A refused session leaves them; the sign-in of somebody else, or on
/// another server, erases them unread (`keepOnly`), and a sign-out too (`purge`): a store opened before writes nothing after it.
/// What does not decode is left alone and counts for nothing.
final class KeptMoveStore: Sendable {
    let directory: URL
    private let root: URL
    private let userId: String
    private let server: URL
    private let generation: Int
    private static let purges = MailCache.Purges()

    struct Closed: Error {}

    init(root: URL, server: URL, userId: String) {
        self.root = root
        self.userId = userId
        self.server = server
        directory = root.appendingPathComponent(Self.folder(server, userId), isDirectory: true)
        generation = Self.purges.count(root)
    }

    private static func folder(_ server: URL, _ userId: String) -> String { MailCache.key("\(server.absoluteString)|\(userId)") }

    private func file(_ id: UUID) -> URL { directory.appendingPathComponent("\(id.uuidString).json", isDirectory: false) }

    func write(_ content: NewEvent, _ progress: MoveProgress, notice: KeptMove.Notice?) throws {
        let data = try JSONEncoder().encode(KeptMove(userId: userId, server: server, content: content, progress: progress, notice: notice))
        var failure: (any Error)? = Closed()
        Self.purges.run(root, ifStill: generation) {
            do {
                try makeFolder()
                #if os(iOS)
                try data.write(to: file(progress.id), options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
                #else
                try data.write(to: file(progress.id), options: [.atomic])
                #endif
                failure = nil
            } catch {
                failure = error
            }
        }
        if let failure { throw failure }
    }

    func erase(_ id: UUID) {
        Self.purges.run(root, ifStill: generation) { try? FileManager.default.removeItem(at: file(id)) }
    }

    func move(_ id: UUID) -> KeptMove? {
        guard let data = try? Data(contentsOf: file(id)), let move = try? JSONDecoder().decode(KeptMove.self, from: data) else { return nil }
        guard move.format == KeptMove.format, move.kind == KeptMove.event else { return nil }
        return move.id == id && move.userId == userId && move.server.absoluteString == server.absoluteString ? move : nil
    }

    /// The oldest first.
    func all() -> [KeptMove] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: directory.path)) ?? []
        let ids = names.filter { $0.hasSuffix(".json") }.compactMap { UUID(uuidString: String($0.dropLast(5))) }
        return ids.compactMap { move($0) }.sorted { $0.progress.originalKey.at < $1.progress.originalKey.at }
    }

    static func purge(root: URL) {
        purges.run(root, closing: true) { try? FileManager.default.removeItem(at: root) }
    }

    static func keepOnly(root: URL, server: URL, userId: String) {
        let mine = folder(server, userId)
        let others = ((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []).filter { $0 != mine }
        guard !others.isEmpty else { return }
        purges.run(root, closing: true) {
            for name in others { try? FileManager.default.removeItem(at: root.appendingPathComponent(name)) }
        }
    }

    private func makeFolder() throws {
        let manager = FileManager.default
        #if os(iOS)
        let attributes: [FileAttributeKey: Any]? = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
        #else
        let attributes: [FileAttributeKey: Any]? = nil
        #endif
        try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: attributes)
        #if os(iOS)
        // Looked at each time: a first attempt cut short must not leave the folder in the backups.
        var excluded = root
        excluded.removeAllCachedResourceValues()
        if try excluded.resourceValues(forKeys: [.isExcludedFromBackupKey]).isExcludedFromBackup != true {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try excluded.setResourceValues(values)
        }
        #endif
    }
}
