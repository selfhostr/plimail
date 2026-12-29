import Foundation

/// A save that failed once its form was closed, or a delete that failed once its screen was: nothing else on screen says it.
public enum LateFailure: Sendable, Equatable {
    /// Nothing was changed.
    case failed
    /// It may have been done, in whole or in part.
    case unsure

    public enum Place: Sendable { case agenda, contacts }

    /// `mayBeThere`: a part of it is done, or may be, whatever this last failure says.
    public init(_ error: any Error, mayBeThere: Bool = false) {
        // A call under way that was cancelled may have arrived.
        let cutShort: Bool = PlimailClient.networkError(error)?.code == .cancelled
        let noAnswer: Bool = (error as? CreateProblem) == .noAnswer
        let doubt: Bool = mayBeThere || cutShort || noAnswer || CreateRefusal.leavesDoubt(error)
        self = doubt ? .unsure : .failed
    }

    /// Of a save. `name`: the title of the event, or the name of the contact.
    public func saveText(_ name: String, in place: Place) -> String { saveWords(name, in: place).text }

    public func deleteText(_ name: String, in place: Place) -> String { deleteWords(name, in: place).text }

    func saveWords(_ name: String, in place: Place) -> Translated {
        let end = ending(in: place)
        switch self {
        case .failed:
            return Translated(
                fr: "L'enregistrement de « \(name) » a échoué après la fermeture du formulaire. \(end.fr)",
                en: "Saving “\(name)” failed after the form was closed. \(end.en)",
                de: "Das Speichern von „\(name)“ ist nach dem Schließen des Formulars fehlgeschlagen. \(end.de)",
                it: "Il salvataggio di «\(name)» non è riuscito dopo la chiusura del modulo. \(end.it)")
        case .unsure:
            return Translated(
                fr: "L'enregistrement de « \(name) » n'a pas abouti après la fermeture du formulaire. Il a peut-être été fait, en tout ou en partie : \(end.fr)",
                en: "Saving “\(name)” did not complete after the form was closed. It may have been done, fully or in part: \(end.en)",
                de: "Das Speichern von „\(name)“ wurde nach dem Schließen des Formulars nicht abgeschlossen. Möglicherweise ist es ganz oder teilweise erfolgt: \(end.de)",
                it: "Il salvataggio di «\(name)» non è stato completato dopo la chiusura del modulo. Potrebbe essere stato fatto, in tutto o in parte: \(end.it)")
        }
    }

    func deleteWords(_ name: String, in place: Place) -> Translated {
        let end = ending(in: place)
        switch self {
        case .failed:
            return Translated(
                fr: "La suppression de « \(name) » a échoué. \(end.fr)",
                en: "Deleting “\(name)” failed. \(end.en)",
                de: "Das Löschen von „\(name)“ ist fehlgeschlagen. \(end.de)",
                it: "L'eliminazione di «\(name)» non è riuscita. \(end.it)")
        case .unsure:
            return Translated(
                fr: "La suppression de « \(name) » n'a pas abouti. Elle a peut-être été faite, en tout ou en partie : \(end.fr)",
                en: "Deleting “\(name)” did not complete. It may have been done, fully or in part: \(end.en)",
                de: "Das Löschen von „\(name)“ wurde nicht abgeschlossen. Möglicherweise ist es ganz oder teilweise erfolgt: \(end.de)",
                it: "L'eliminazione di «\(name)» non è stata completata. Potrebbe essere stata fatta, in tutto o in parte: \(end.it)")
        }
    }

    private func ending(in place: Place) -> Translated {
        switch (self, place) {
        case (.failed, .agenda):
            return Translated(
                fr: "Rien n'a été modifié dans l'agenda.", en: "Nothing was changed in the calendar.",
                de: "Im Kalender wurde nichts geändert.", it: "Nel calendario non è cambiato nulla.")
        case (.failed, .contacts):
            return Translated(
                fr: "Rien n'a été modifié dans vos contacts.", en: "Nothing was changed in your contacts.",
                de: "In Ihren Kontakten wurde nichts geändert.", it: "Nei tuoi contatti non è cambiato nulla.")
        case (.unsure, .agenda):
            return Translated(
                fr: "vérifiez dans l'agenda avant de recommencer.", en: "check the calendar before trying again.",
                de: "Prüfen Sie den Kalender, bevor Sie es erneut versuchen.", it: "controlla il calendario prima di riprovare.")
        case (.unsure, .contacts):
            return Translated(
                fr: "vérifiez dans vos contacts avant de recommencer.", en: "check your contacts before trying again.",
                de: "Prüfen Sie Ihre Kontakte, bevor Sie es erneut versuchen.", it: "controlla i contatti prima di riprovare.")
        }
    }
}
