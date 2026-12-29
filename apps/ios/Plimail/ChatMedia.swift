import ImageIO
import PlimailKit
import SwiftUI
import UIKit

/// The pictures of the chat (files, GIFs, profile photos): fetched with the session, since the server serves them to
/// members only, then kept in memory. A `UIImage` made from a GIF holds all its frames, so an animated one plays.
@MainActor
final class ChatMedia {
    static let shared = ChatMedia()

    /// The longest side a tile, a card or a photo is drawn at; the full screen viewer asks for more.
    nonisolated static let tileSide = 1280
    nonisolated static let viewerSide = 4096

    /// Counted by the memory the pictures take, not by their number.
    private let cache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.totalCostLimit = 192 << 20
        return cache
    }()
    /// The profile photos and their decorations: small, on every row, and wanted at once. The system empties an `NSCache`
    /// when the app goes behind another one, and often says then that memory is short: these stay, unless they have grown
    /// (a large organisation) past `heldLimit`.
    private var held: [String: UIImage] = [:]
    private static let heldLimit = 32 << 20
    private var loading: [String: Task<UIImage?, Never>] = [:]
    /// Set by the store once signed in; nil in the previews, which show the placeholder.
    var client: PlimailClient?

    private init() {
        NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main
        ) { _ in
            MainActor.assumeIsolated { ChatMedia.shared.memoryIsShort() }
        }
    }

    private func memoryIsShort() {
        let size = held.values.reduce(0) { $0 + Self.cost(of: $1) }
        if size > Self.heldLimit { held = [:] }
    }

    /// The same session again changes nothing: SwiftUI makes a store it then drops each time the app comes back to the front
    /// (`MainView.init`), and what is on screen must not be emptied by it.
    func use(_ next: PlimailClient?) {
        guard next == nil || next !== client else { return }
        client = next
        held = [:]
        cache.removeAllObjects()
        loading = [:]
    }

    private static func key(_ path: String, _ side: Int) -> String { side == tileSide ? path : "\(side) \(path)" }

    /// A picture asked for with `keep`, if memory still has it.
    func kept(_ path: String) -> UIImage? { held[path] }

    /// Reads a picture and holds it for the session: a profile photo, a decoration.
    @discardableResult
    func keep(_ path: String) async -> UIImage? {
        if let hit = held[path] { return hit }
        let asked = client
        guard let found = await image(path), asked === client else { return nil }
        held[path] = found
        return found
    }

    func cached(_ path: String, side: Int = tileSide) -> UIImage? { cache.object(forKey: Self.key(path, side) as NSString) }

    func image(_ path: String, side: Int = tileSide) async -> UIImage? {
        if let hit = cached(path, side: side) { return hit }
        let key = Self.key(path, side)
        if let running = loading[key] { return await running.value }
        guard let client else { return nil }
        let task = Task { () -> UIImage? in
            guard let data = try? await client.chatFetch(path: path) else { return nil }
            return await Task.detached { Self.decode(data, side: side) }.value
        }
        loading[key] = task
        let found = await task.value
        // Another account since: this picture is not kept for it.
        guard self.client === client else { return found }
        loading[key] = nil
        if let found { cache.setObject(found, forKey: key as NSString, cost: Self.cost(of: found)) }
        return found
    }

    /// The raw bytes, for a file that is opened rather than drawn.
    func data(_ path: String) async throws -> Data {
        // A note recorded in the sample (offline) mode lives in a local file.
        if path.hasPrefix("file:"), let url = URL(string: path) { return try Data(contentsOf: url) }
        guard let client else { throw URLError(.userAuthenticationRequired) }
        return try await client.chatFetch(path: path)
    }

    /// An image, or an animated one when the bytes are a GIF with several frames, within the budget of `BoundedPicture`: nil for
    /// a picture too large to be drawn.
    nonisolated static func decode(_ data: Data, side: Int = tileSide) -> UIImage? {
        guard let picture = BoundedPicture.decode(data, maxSide: side) else { return nil }
        let frames = picture.frames.map { UIImage(cgImage: $0) }
        return frames.count > 1 ? UIImage.animatedImage(with: frames, duration: picture.duration) ?? frames.first : frames.first
    }

    private static func cost(of image: UIImage) -> Int {
        (image.images ?? [image]).reduce(0) { $0 + ($1.cgImage.map { $0.bytesPerRow * $0.height } ?? 0) }
    }
}

/// A picture of the chat loaded from a server path, a grey ground until it is there.
struct ChatImage: View {
    let path: String
    var contentMode = ContentMode.fill
    var animated = false
    /// Full screen: drawn larger, over the tile's picture until it is there.
    var large = false
    /// A profile photo: held for the session, drawn with the row and not after it.
    var kept = false
    @State private var image: UIImage?
    @State private var failed = false

    var body: some View {
        let shown = kept ? ChatMedia.shared.kept(path) ?? image : image
        ZStack {
            Color.surface2
            if failed, shown == nil {
                Image(systemName: "photo").plimailFont(20).foregroundStyle(Color.ink3)
            }
            if let shown {
                if animated, shown.images != nil {
                    AnimatedImageView(image: shown, contentMode: contentMode)
                } else {
                    Image(uiImage: shown.images?.first ?? shown).resizable().aspectRatio(contentMode: contentMode)
                }
            }
        }
        .task(id: path) {
            failed = false
            if kept {
                image = await ChatMedia.shared.keep(path)
                failed = image == nil && !Task.isCancelled
                return
            }
            image = ChatMedia.shared.cached(path)
            if large {
                if let full = await ChatMedia.shared.image(path, side: ChatMedia.viewerSide) { image = full }
            } else if image == nil {
                image = await ChatMedia.shared.image(path)
            }
            failed = image == nil && !Task.isCancelled
        }
    }
}

/// A `UIImageView`, which plays the frames of an animated image (SwiftUI's `Image` shows the first).
struct AnimatedImageView: UIViewRepresentable {
    let image: UIImage
    var contentMode = ContentMode.fit

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView()
        view.clipsToBounds = true
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .vertical)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {
        view.contentMode = contentMode == .fill ? .scaleAspectFill : .scaleAspectFit
        if view.image !== image { view.image = image }
    }
}

/// A member's round mark in the chat: their photo when they have set one, else their initial, with the status dot.
struct ChatPerson: View {
    let initial: String
    var userId: String?
    var size: CGFloat = 40
    /// Draw the status dot (nothing for an offline member).
    var showsStatus = true
    var fallbackOnline = false
    /// The chat photo shows only in the Messagerie tab (and the profile opened from it): everywhere else the member
    /// is their initial, whatever photo they have set.
    var showsPhoto = true
    @Environment(MailStore.self) private var store

    var body: some View {
        let chat = store.chat
        let status = chat.status(of: userId, fallbackOnline: fallbackOnline)
        ZStack {
            if showsPhoto, let path = chat.photoPath(of: userId) {
                ChatImage(path: path, kept: true)
                    .frame(width: size, height: size)
                    .clipShape(Circle())
                    .accessibilityIdentifier("avatarPhoto")
            } else {
                InitialAvatar(initial: initial, size: size)
                    .accessibilityIdentifier("avatarInitial")
            }
        }
        // The badge is the Messagerie's: wherever the photo is not shown (every other tab, the mail's profile) it is not either.
        .decorated(userId: showsPhoto ? userId : nil, size: size)
        .overlay(alignment: .bottomTrailing) {
            if showsStatus { PresenceDot(status: status, size: max(10, size * 0.28)) }
        }
        .accessibilityHidden(true)
    }
}

/// A person of a voice room: their chat photo (the Messagerie's own component and cache), the initial when they have none
/// or are a bot. A member's media identity is their user id, as on the web; `userId` wins when the server gives it.
struct RoomPersonAvatar: View {
    let identity: String
    var userId: String?
    let name: String
    var size: CGFloat = 40

    var body: some View {
        ChatPerson(
            initial: String(name.first ?? "?").uppercased(), userId: Self.memberId(identity: identity, userId: userId),
            size: size, showsStatus: false)
    }

    /// The user behind a media identity: nil for a bot.
    static func memberId(identity: String, userId: String?) -> String? {
        if let userId { return userId }
        return identity.hasPrefix("bot:") ? nil : identity
    }
}

/// The status of a member: green online, orange away, red do-not-disturb; nothing when offline.
struct PresenceDot: View {
    let status: ChatPresenceStatus
    var size: CGFloat = 12

    var body: some View {
        if let color = Self.color(status) {
            Circle().fill(color).frame(width: size, height: size)
                .overlay(Circle().stroke(Color.canvas, lineWidth: 2))
                .accessibilityIdentifier("presence-\(status.rawValue)")
        }
    }

    /// The web's status colours, the same in light and dark; nothing for offline (the lists draw a grey ring).
    static func color(_ status: ChatPresenceStatus) -> Color? {
        switch status {
        case .online: Color(red: 0x3f / 255, green: 0xb9 / 255, blue: 0x50 / 255)  // #3fb950
        case .away: Color(red: 0xd2 / 255, green: 0x99 / 255, blue: 0x22 / 255)  // #d29922
        case .dnd: Color(red: 0xf8 / 255, green: 0x51 / 255, blue: 0x49 / 255)  // #f85149
        case .offline: nil
        }
    }

    static func title(_ status: ChatPresenceStatus) -> String {
        switch status {
        case .online: String(localized: "En ligne")
        case .away: String(localized: "Absent")
        case .dnd: String(localized: "Ne pas déranger")
        case .offline: String(localized: "Hors ligne")
        }
    }
}

/// A picture in full screen, pinched to zoom, under the bar of every preview.
struct ChatImageViewer: View {
    let path: String
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var scale: CGFloat = 1
    @State private var base: CGFloat = 1
    @State private var shared: SharedFile?
    @State private var preparing = false

    var body: some View {
        VStack(spacing: 0) {
            PreviewHeader(title: title, closeIdentifier: "chatImageClose", preparing: preparing, close: { dismiss() }) {
                Task { await share() }
            }
            ChatImage(path: path, contentMode: .fit, animated: true, large: true)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .scaleEffect(scale)
                .gesture(
                    MagnifyGesture()
                        .onChanged { scale = max(1, min(5, base * $0.magnification)) }
                        .onEnded { _ in
                            base = scale
                            if scale < 1.05 { withAnimation { scale = 1; base = 1 } }
                        }
                )
                .onTapGesture(count: 2) { withAnimation { scale = scale > 1 ? 1 : 2.5; base = scale } }
                .accessibilityLabel(title)
                .accessibilityIdentifier("chatImageViewer")
                // Zoomed, it stays under the bar.
                .clipped()
        }
        // The ground of `ChatImage`, down to the edge.
        .background(Color.surface2.ignoresSafeArea())
        .sheet(item: $shared) { file in ActivitySheet(url: file.url).presentationDetents([.medium, .large]) }
    }

    /// The file itself, not the picture drawn from it. The copy stays until the next launch: another app may still be reading it.
    private func share() async {
        guard !preparing else { return }
        preparing = true
        defer { preparing = false }
        guard let data = try? await ChatMedia.shared.data(path) else { return }
        shared = (try? AttachmentFile.write(
            data, for: Attachment(part: "image", filename: title, type: "", size: data.count), messageId: "chat",
            in: FileManager.default.temporaryDirectory)).map(SharedFile.init)
    }
}
