public import Foundation

/// Whether the widgets show what the mail, the agenda and the tasks say (Réglages › Verrouillage › Masquer le
/// contenu des widgets). Off by default, also with the app's PIN: iOS already hides the lock screen's widgets
/// while the phone is locked when the user asks it to, and that choice is the user's.
public enum WidgetPrivacy {
    public static let hideContentKey = "widgetsHideContent"

    public static func hidesContent(in defaults: UserDefaults) -> Bool {
        defaults.bool(forKey: hideContentKey)
    }

    public static func setHidesContent(_ hides: Bool, in defaults: UserDefaults) {
        defaults.set(hides, forKey: hideContentKey)
    }
}
