public import Foundation

/// What the app's settings keep of a person, among the choices about the phone (its look, its clock), which stay.
public enum AccountTraces {
    /// The words searched for in the mail.
    public static let recentSearches = "recentSearches"
    /// The volume given to each person in a call, by user id.
    public static let callVolumes = "callVolumes"

    public static func forget(in defaults: UserDefaults) {
        for key in [recentSearches, callVolumes] { defaults.removeObject(forKey: key) }
        SavedMailView.forget(in: defaults)
    }

    /// At a sign-in: they stay only for the person they are known to belong to.
    public static func signedIn(_ user: User, server: URL?, after kept: MailCache.Session?, in defaults: UserDefaults) {
        if let kept, kept.user.id == user.id, kept.serverURL == server { return }
        forget(in: defaults)
    }
}
