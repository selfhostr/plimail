public import Foundation

/// The user's clock (`timeFormat` in the API's preferences, Réglages › Apparence): the phone's own, or 24 or 12
/// hours whatever the language. Every time the app and the widgets show goes through it. It lives here, with no
/// dependency, so that the widget extension formats as the app does; the app keeps the choice in the App Group's
/// defaults, where the widgets read it.
public enum TimeFormat: String, Sendable, CaseIterable, Hashable, Identifiable {
    /// The language's clock, and the phone's 24-hour setting.
    case auto
    case twelveHour = "12"
    case twentyFourHour = "24"

    public static let key = "timeFormat"

    public var id: String { rawValue }

    /// The API's value; missing or unknown: automatic.
    public init(preference: String?) {
        self = preference.flatMap(TimeFormat.init(rawValue:)) ?? .auto
    }

    // MARK: Formatting

    /// "09:30" or "9:30 AM".
    public func time(_ date: Date, locale: Locale = .autoupdatingCurrent, timeZone: TimeZone = .current) -> String {
        Self.formatter(template: timeTemplate, locale: locale, timeZone: timeZone).string(from: date)
    }

    /// "09:30 – 10:00" or "9:30 AM – 10:00 AM".
    public func range(
        _ start: Date, _ end: Date, locale: Locale = .autoupdatingCurrent, timeZone: TimeZone = .current
    ) -> String {
        "\(time(start, locale: locale, timeZone: timeZone)) – \(time(end, locale: locale, timeZone: timeZone))"
    }

    /// An hour on the agenda's grid: "09:00" or "9 AM".
    public func hour(_ date: Date, locale: Locale = .autoupdatingCurrent, timeZone: TimeZone = .current) -> String {
        uses24Hour(locale: locale)
            ? time(date, locale: locale, timeZone: timeZone)
            : Self.formatter(template: "ha", locale: locale, timeZone: timeZone).string(from: date)
    }

    /// "vendredi 15 janvier, 13:05": a moment chosen for later (a snooze, a scheduled send).
    public func dayAndTime(_ date: Date, locale: Locale = .autoupdatingCurrent, timeZone: TimeZone = .current) -> String {
        var style = Date.FormatStyle(locale: locale, timeZone: timeZone)
        style = style.weekday(.wide).day().month(.wide)
        return "\(date.formatted(style)), \(time(date, locale: locale, timeZone: timeZone))"
    }

    /// Whether the clock runs to 24: always or never, or as the language (and the phone's setting) has it.
    public func uses24Hour(locale: Locale = .autoupdatingCurrent) -> Bool {
        switch self {
        case .twelveHour: return false
        case .twentyFourHour: return true
        case .auto:
            let pattern = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: locale) ?? "H"
            return pattern.contains("H") || pattern.contains("k")
        }
    }

    /// `j` is the language's own hour: with the phone's 24-hour setting on iOS.
    private var timeTemplate: String {
        switch self {
        case .auto: "jmm"
        case .twelveHour: "hmma"
        case .twentyFourHour: "HHmm"
        }
    }

    private static let cache = FormatterCache()

    private static func formatter(template: String, locale: Locale, timeZone: TimeZone) -> DateFormatter {
        cache.formatter(template: template, locale: locale, timeZone: timeZone)
    }

    // MARK: Shared with the widgets

    /// The App Group's defaults of the running app or extension (its Info.plist's `PlimailAppGroup`); nil without one.
    public static var sharedDefaults: UserDefaults? {
        let group = (Bundle.main.object(forInfoDictionaryKey: "PlimailAppGroup") as? String)?
            .trimmingCharacters(in: .whitespaces) ?? ""
        return group.isEmpty ? nil : UserDefaults(suiteName: group)
    }

    /// What the app last kept; automatic until it has read the user's preferences.
    public static func stored(in defaults: UserDefaults? = sharedDefaults) -> TimeFormat {
        TimeFormat(preference: defaults?.string(forKey: key))
    }

    /// Keeps it for the widgets; true when it changed (their timelines are then reloaded).
    @discardableResult
    public func store(in defaults: UserDefaults? = TimeFormat.sharedDefaults) -> Bool {
        guard let defaults, defaults.string(forKey: Self.key) != rawValue else { return false }
        defaults.set(rawValue, forKey: Self.key)
        return true
    }
}

/// One formatter per template, language and time zone: making one costs more than using it, and the mail list
/// formats a time per row. DateFormatter formats safely from several threads; the lock guards the dictionary.
private final class FormatterCache: @unchecked Sendable {
    private let lock = NSLock()
    private var formatters: [String: DateFormatter] = [:]

    /// The phone's language or its 24-hour setting changed: "automatic" formats anew.
    init() {
        _ = NotificationCenter.default.addObserver(
            forName: NSLocale.currentLocaleDidChangeNotification, object: nil, queue: nil
        ) { [weak self] _ in self?.clear() }
    }

    private func clear() {
        lock.lock()
        defer { lock.unlock() }
        formatters = [:]
    }

    func formatter(template: String, locale: Locale, timeZone: TimeZone) -> DateFormatter {
        let key = "\(template)|\(locale.identifier)|\(timeZone.identifier)"
        lock.lock()
        defer { lock.unlock() }
        if let formatter = formatters[key] { return formatter }
        let formatter = DateFormatter()
        formatter.locale = locale
        formatter.timeZone = timeZone
        formatter.dateFormat = DateFormatter.dateFormat(fromTemplate: template, options: 0, locale: locale) ?? "HH:mm"
        formatters[key] = formatter
        return formatter
    }
}
