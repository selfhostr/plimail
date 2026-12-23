import ImageIO
import PlimailKit
import SwiftUI
import UIKit

/// The animated emoji of the instance (`/emoji-anim/<name>.webp` and its `index.json`, see EmojiAnimation.swift for the
/// licence and the rules). Public files: asked of the instance without the session, never of another host, and never shipped
/// in the app. The index is read once; a file is fetched and decoded only when an emoji that is on screen plays, and at most
/// `EmojiAnimation.decodedLimit` stay decoded (the rest is dropped by the cache and fetched again if needed). Without an
/// index (an older server) or without the emoji's file the answer is nil, and the caller moves the still emoji.
@MainActor
final class EmojiAnimationCenter {
    static let shared = EmojiAnimationCenter()

    private var client: PlimailClient?
    /// Raised by `use`: what an account or a server left behind asked for is dropped when it arrives.
    private var generation = 0
    private var index = EmojiAnimationIndex()
    private var indexTask: Task<Void, Never>?
    private let decoded = NSCache<NSString, UIImage>()
    private var loading: [String: Task<UIImage?, Never>] = [:]
    /// The files the server does not have, or that are no animation: not asked for again in this session. A network failure
    /// is not one of them.
    private var missing: Set<String> = []

    init() { decoded.countLimit = EmojiAnimation.decodedLimit }

    /// Set by the chat store once signed in; another account or server starts again.
    func use(_ next: PlimailClient?) {
        generation += 1
        client = next
        index.reset()
        indexTask = nil
        decoded.removeAllObjects()
        loading = [:]
        missing = []
    }

    /// The frames of the emoji's animation and the length of one turn, nil when there is none to play.
    func frames(for glyph: String) async -> (frames: [UIImage], turn: TimeInterval)? {
        guard let client else { return nil }
        let asked = generation
        await readIndex(client)
        guard generation == asked, let found = index.current.animation(for: glyph), !missing.contains(found.name)
        else { return nil }
        let image: UIImage?
        if let hit = decoded.object(forKey: found.name as NSString) {
            image = hit
        } else {
            let task = loading[found.name] ?? load(found, client)
            image = await task.value
        }
        guard generation == asked, let frames = image?.images else { return nil }
        return (frames, found.turn)
    }

    private func load(_ file: EmojiAnimation.Animation, _ client: PlimailClient) -> Task<UIImage?, Never> {
        let asked = generation
        let task = Task { () -> UIImage? in
            var image: UIImage?
            var failed = false
            do {
                if let data = try await client.siteFetch(path: file.path) {
                    image = await Task.detached { Self.decode(data) }.value
                }
            } catch {
                failed = true
            }
            guard generation == asked else { return nil }
            loading[file.name] = nil
            if let image {
                decoded.setObject(image, forKey: file.name as NSString)
            } else if !failed {
                missing.insert(file.name)
            }
            return image
        }
        loading[file.name] = task
        return task
    }

    private func readIndex(_ client: PlimailClient) async {
        if let running = indexTask {
            await running.value
            return
        }
        guard index.needsFetch() else { return }
        let asked = generation
        let task = Task {
            let data = try? await client.siteFetch(path: EmojiAnimation.indexPath)
            guard generation == asked else { return }
            if let data { index.loaded(data) } else { index.failed() }
            indexTask = nil
        }
        indexTask = task
        await task.value
    }

    /// The frames, their pixels decoded here (off the main thread) and not when each is first drawn. Nil when the bytes are
    /// no animation: the still emoji moves instead.
    nonisolated private static func decode(_ data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        let count = CGImageSourceGetCount(source)
        guard count > 1, count <= EmojiAnimation.frameLimit else { return nil }
        let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        var frames: [UIImage] = []
        for index in 0..<count {
            guard let frame = CGImageSourceCreateImageAtIndex(source, index, options) else { return nil }
            frames.append(UIImage(cgImage: frame))
        }
        return UIImage.animatedImage(with: frames, duration: 1)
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
