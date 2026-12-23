import PlimailKit
import UIKit

/// The animated emoji of the instance (`/emoji-anim/<name>.webp` and its `index.json`, see EmojiAnimation.swift for the
/// licence and the rules). Loaded from the instance with the session, never from another host, and never shipped in the
/// app. The index is read once; a file is fetched and decoded only when an emoji that is on screen plays, and at most
/// `EmojiAnimation.decodedLimit` stay decoded (the rest is dropped by the cache and fetched again if needed). Without an
/// index (an older server) or without the emoji's file the answer is nil, and the caller moves the still emoji.
@MainActor
final class EmojiAnimationCenter {
    static let shared = EmojiAnimationCenter()

    private var client: PlimailClient?
    private var index = EmojiAnimationIndex()
    private var indexTask: Task<Void, Never>?
    private let decoded = NSCache<NSString, UIImage>()
    private var loading: [String: Task<UIImage?, Never>] = [:]
    /// The files the server did not give, not asked for again in this session.
    private var missing: Set<String> = []

    init() { decoded.countLimit = EmojiAnimation.decodedLimit }

    /// Set by the chat store once signed in; another account or server starts again.
    func use(_ next: PlimailClient?) {
        client = next
        index.reset()
        indexTask?.cancel()
        indexTask = nil
        decoded.removeAllObjects()
        loading = [:]
        missing = []
    }

    /// The frames of the emoji's animation and the length of one turn, nil when there is none to play.
    func frames(for glyph: String) async -> (frames: [UIImage], turn: TimeInterval)? {
        guard client != nil else { return nil }
        await readIndex()
        guard let found = index.current.animation(for: glyph), !missing.contains(found.name) else { return nil }
        let key = found.name as NSString
        let image: UIImage?
        if let hit = decoded.object(forKey: key) {
            image = hit
        } else if let running = loading[found.name] {
            image = await running.value
        } else {
            let task = Task { [weak self] () -> UIImage? in
                guard let client = self?.client,
                    let data = try? await client.siteFetch(path: found.path)
                else { return nil }
                return await Task.detached { ChatMedia.decode(data) }.value
            }
            loading[found.name] = task
            image = await task.value
            loading[found.name] = nil
            if let image, image.images != nil { decoded.setObject(image, forKey: key) } else { missing.insert(found.name) }
        }
        // One frame is not an animation: the still emoji moves instead.
        guard let frames = image?.images, frames.count > 1 else { return nil }
        return (frames, found.turn)
    }

    private func readIndex() async {
        guard let client, index.needsFetch() else { return }
        if let running = indexTask {
            await running.value
            return
        }
        let task = Task { @MainActor [weak self] in
            if let data = try? await client.siteFetch(path: EmojiAnimation.indexPath) {
                self?.index.loaded(data)
            } else {
                self?.index.failed()
            }
        }
        indexTask = task
        await task.value
        indexTask = nil
    }
}

/// An animated image that plays its frames `EmojiAnimation.turns` times and stops on the last one.
struct EmojiFramesView: UIViewRepresentable {
    let frames: [UIImage]
    let turn: TimeInterval

    func makeUIView(context: Context) -> UIImageView {
        let view = UIImageView()
        view.contentMode = .scaleAspectFit
        view.clipsToBounds = true
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentHuggingPriority(.defaultLow, for: .vertical)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .vertical)
        view.image = frames.last
        view.animationImages = frames
        view.animationDuration = turn
        view.animationRepeatCount = EmojiAnimation.turns
        view.startAnimating()
        return view
    }

    func updateUIView(_ view: UIImageView, context: Context) {}
}
