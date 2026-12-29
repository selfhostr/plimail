/// A message at the bottom of the app.
public protocol LinedNotice {
    var text: String { get }
    /// Until it is closed; it comes back after the ones shown over it.
    var stays: Bool { get }
    /// It was shown before, and is back: the person has felt and heard it already.
    var isBack: Bool { get set }
}

/// The message shown, and the ones that stay under it.
public struct NoticeLine<Notice: LinedNotice> {
    /// The most messages that stay: the oldest go.
    static var limit: Int { 3 }

    public private(set) var shown: Notice?
    private var covered: [Notice] = []

    public init() {}

    /// Shows `next`, and gives the one it takes the place of.
    @discardableResult
    public mutating func show(_ next: Notice) -> Notice? {
        let previous = shown
        if let previous, previous.stays { covered.append(previous) }
        // Said again, it is one message.
        if next.stays { covered.removeAll { $0.text == next.text } }
        let room: Int = next.stays ? Self.limit - 1 : Self.limit
        if covered.count > room { covered.removeFirst(covered.count - room) }
        shown = next
        return previous
    }

    /// The one shown goes, and is given; the one it covered is back.
    @discardableResult
    public mutating func leave() -> Notice? {
        let gone = shown
        shown = covered.popLast()
        shown?.isBack = true
        return gone
    }
}
