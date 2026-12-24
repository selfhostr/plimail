import ImageIO
import PlimailKit
import SwiftUI
import UIKit

/// The pictures of the chat (files, GIFs, profile photos): fetched with the session, since the server serves them to
/// members only, then kept in memory. A `UIImage` made from a GIF holds all its frames, so an animated one plays.
@MainActor
final class ChatMedia {
    static let shared = ChatMedia()

    private let cache = NSCache<NSString, UIImage>()
    private var loading: [String: Task<UIImage?, Never>] = [:]
    /// Set by the store once signed in; nil in the previews, which show the placeholder.
    var client: PlimailClient?

    func use(_ next: PlimailClient?) {
        client = next
        cache.removeAllObjects()
        loading = [:]
    }

    func cached(_ path: String) -> UIImage? { cache.object(forKey: path as NSString) }

    func image(_ path: String) async -> UIImage? {
        if let hit = cached(path) { return hit }
        if let running = loading[path] { return await running.value }
        guard let client else { return nil }
        let task = Task { () -> UIImage? in
            guard let data = try? await client.chatFetch(path: path) else { return nil }
            return await Task.detached { Self.decode(data) }.value
        }
        loading[path] = task
        let found = await task.value
        // Another account since: this picture is not kept for it.
        guard self.client === client else { return found }
        loading[path] = nil
        if let found { cache.setObject(found, forKey: path as NSString) }
        return found
    }

    /// The raw bytes, for a file that is opened rather than drawn.
    func data(_ path: String) async throws -> Data {
        // A note recorded in the sample (offline) mode lives in a local file.
        if path.hasPrefix("file:"), let url = URL(string: path) { return try Data(contentsOf: url) }
        guard let client else { throw URLError(.userAuthenticationRequired) }
        return try await client.chatFetch(path: path)
    }

    /// An image, or an animated one when the bytes are a GIF with several frames.
    nonisolated static func decode(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return UIImage(data: data) }
        let count = CGImageSourceGetCount(source)
        guard count > 1 else { return UIImage(data: data) }
        var frames: [UIImage] = []
        var duration = 0.0
        for index in 0..<min(count, 120) {
            guard let frame = CGImageSourceCreateImageAtIndex(source, index, nil) else { continue }
            frames.append(UIImage(cgImage: frame))
            let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
            let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
            let delay = (gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double) ?? (gif?[kCGImagePropertyGIFDelayTime] as? Double) ?? 0.1
            duration += max(delay, 0.02)
        }
        return UIImage.animatedImage(with: frames, duration: duration) ?? frames.first
    }
}

/// A picture of the chat loaded from a server path, a grey ground until it is there.
struct ChatImage: View {
    let path: String
    var contentMode = ContentMode.fill
    var animated = false
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Color.surface2
            if let image {
                if animated, image.images != nil {
                    AnimatedImageView(image: image, contentMode: contentMode)
                } else {
                    Image(uiImage: image.images?.first ?? image).resizable().aspectRatio(contentMode: contentMode)
                }
            }
        }
        .task(id: path) {
            image = ChatMedia.shared.cached(path)
            if image == nil { image = await ChatMedia.shared.image(path) }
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
    @State private var hasDecoration = false

    var body: some View {
        let chat = store.chat
        let status = chat.status(of: userId, fallbackOnline: fallbackOnline)
        ZStack {
            if showsPhoto, let path = chat.photoPath(of: userId) {
                ChatImage(path: path)
                    .frame(width: size, height: size)
                    .clipShape(Circle())
                    .accessibilityIdentifier("avatarPhoto")
            } else {
                InitialAvatar(initial: initial, size: size)
                    .accessibilityIdentifier("avatarInitial")
            }
        }
        // The badge is the Messagerie's: wherever the photo is not shown (every other tab, the mail's profile) it is not either.
        .decorated(userId: showsPhoto ? userId : nil, size: size, active: $hasDecoration)
        // The ring is wider than the photo's box (the photo takes 75 % of it, the ring's hole 41 % of the image): a decorated
        // avatar keeps a margin on every side so that the ring is not cut off by the screen's edge, nor over the name or the
        // row above and below. An avatar without a decoration takes the room it always did.
        .padding(hasDecoration ? size * 0.2 : 0)
        .overlay(alignment: .bottomTrailing) {
            if showsStatus {
                let inset: CGFloat = hasDecoration ? CGFloat(ChatDecorations.dotInset(avatarSize: Double(size))) + size * 0.2 : 0
                PresenceDot(status: status, size: max(10, size * 0.28)).offset(x: -inset, y: -inset)
            }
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

/// A picture in full screen, on a dark ground, pinched to zoom; the close button is always there.
struct ChatImageViewer: View {
    let path: String
    let title: String
    @Environment(\.dismiss) private var dismiss
    @State private var scale: CGFloat = 1
    @State private var base: CGFloat = 1

    var body: some View {
        ZStack(alignment: .topTrailing) {
            Color.black.ignoresSafeArea()
            ChatImage(path: path, contentMode: .fit, animated: true)
                .background(Color.clear)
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
            Button { dismiss() } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 17, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 44, height: 44)
                    .background(.black.opacity(0.5), in: Circle())
            }
            .padding(16)
            .accessibilityLabel("Fermer")
            .accessibilityIdentifier("chatImageClose")
        }
    }
}
