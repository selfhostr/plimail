import Observation
import PlimailKit
import SwiftUI
import UIKit

/// Who wears which decoration (`chat.decorationDirectory`), read once per session and again on the `profile` event, and
/// the images that failed to load (asked for again only after the next read of the directory: it may have been the
/// network). Display only: nothing here writes.
@MainActor @Observable
final class DecorationStore {
    static let shared = DecorationStore()

    private(set) var directory = DecorationDirectory.empty
    @ObservationIgnored private var client: PlimailClient?
    /// Observed: an image asked for again (after a read of the directory) shows where it was missing.
    private var missing: Set<String> = []
    /// The reads of the directory, numbered: an answer older than what is shown is dropped.
    @ObservationIgnored private var asked = 0
    @ObservationIgnored private var shownFrom = 0

    /// Set by the chat store once signed in; the decorations of another account must not show.
    func use(_ next: PlimailClient?) {
        client = next
        shownFrom = asked
        directory = .empty
        missing = []
    }

    /// Reads the directory when the server has decorations (`features.decorations`), else forgets it. A failure keeps what
    /// is shown (the feature is never an error for the user).
    func reload(enabled: Bool) async {
        guard enabled, let client else {
            shownFrom = asked
            directory = .empty
            return
        }
        asked += 1
        let turn = asked
        guard let next = try? await client.chatDecorationDirectory(), turn > shownFrom else { return }
        shownFrom = turn
        if !missing.isEmpty { missing = [] }
        guard next != directory else { return }
        directory = next
    }

    /// Whether the directory is the one of this session (another account may have signed in meanwhile).
    func isUsed(by other: PlimailClient) -> Bool { client === other }

    /// The server said that the user wears `id` (nil: none): shown at once, even if the next read fails.
    func wore(_ id: String?, userId: String) {
        shownFrom = asked
        directory.wear(id, userId: userId)
    }

    /// The image to draw for a member or an address, at an avatar of `size`; nil for none (so the photo stays as it is).
    func image(userId: String?, address: String?, size: CGFloat) -> (id: String, path: String)? {
        guard let id = directory.id(userId: userId, address: address) else { return nil }
        return image(id: id, size: size)
    }

    /// The image of a given decoration (the picker draws each one around a photo), nil when none must be drawn.
    func image(id: String, size: CGFloat) -> (id: String, path: String)? {
        guard ChatDecorations.shows(avatarSize: size), let version = directory.version,
            let path = ChatDecorations.imagePath(id: id, big: ChatDecorations.usesBigImage(avatarSize: size), version: version),
            !missing.contains(path)
        else { return nil }
        return (id, path)
    }

    func markMissing(_ path: String) { missing.insert(path) }
}

/// The decoration around a photo: the photo shrinks to three quarters of its box and the image is drawn centred on it,
/// overflowing the box. It takes no room and no touch, is hidden from VoiceOver, and appears (with the shrunk photo) only
/// once its image is loaded: until then, and for a 404 or an unknown id, the photo is as it was. The images come from the
/// instance through the chat's own loader and cache. An animated image plays only without Reduce Motion.
private struct DecorationModifier: ViewModifier {
    let userId: String?
    let address: String?
    /// A decoration to draw whoever wears it (the picker); nil: the one the member or the address wears.
    var forced: String?
    /// Worn by somebody else (the picker): the image is grey and pale, the photo inside stays readable.
    var dimmed = false
    let size: CGFloat
    @Binding var active: Bool
    /// The image read last and its path: an avatar that changes person (a mail opened in place of another) never wears the
    /// ring of the one before, not even while its own is read.
    @State private var loaded: Loaded?

    private struct Loaded {
        var path: String
        var image: UIImage
    }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var found: (id: String, path: String)? {
        let store = DecorationStore.shared
        if let forced { return store.image(id: forced, size: size) }
        return store.image(userId: userId, address: address, size: size)
    }

    func body(content: Content) -> some View {
        let found = self.found
        let shown = loaded.flatMap { $0.path == found?.path ? $0.image : nil }
        content
            .scaleEffect(shown != nil ? CGFloat(ChatDecorations.photoShare) : CGFloat(1))
            .overlay {
                if let found, let shown {
                    ring(shown, side: CGFloat(ChatDecorations.side(avatarSize: Double(size), id: found.id)))
                }
            }
            .task(id: found?.path) { await load(found?.path) }
            .onChange(of: shown != nil) { _, now in active = now }
    }

    @ViewBuilder
    private func ring(_ image: UIImage, side: CGFloat) -> some View {
        Group {
            if image.images != nil, !reduceMotion {
                AnimatedImageView(image: image, contentMode: .fit)
            } else {
                Image(uiImage: image.images?.first ?? image).resizable().aspectRatio(contentMode: .fit)
            }
        }
        .frame(width: side, height: side)
        .grayscale(dimmed ? 1 : 0)
        .opacity(dimmed ? 0.45 : 1)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func load(_ path: String?) async {
        guard let path else {
            loaded = nil
            return
        }
        if let hit = ChatMedia.shared.cached(path) {
            loaded = Loaded(path: path, image: hit)
            return
        }
        loaded = nil
        if let image = await ChatMedia.shared.image(path) {
            // Asked for a path that is not shown any more: the read of the new one is already under way.
            if !Task.isCancelled { loaded = Loaded(path: path, image: image) }
        } else if !Task.isCancelled {
            DecorationStore.shared.markMissing(path)
        }
    }
}

extension View {
    /// Draws the decoration of a member (`userId`) or of the person behind a mail address around this avatar of `size`
    /// points. `active` tells whether one is drawn, so that a status dot can move onto the photo's corner.
    func decorated(userId: String? = nil, address: String? = nil, size: CGFloat, active: Binding<Bool> = .constant(false))
        -> some View
    {
        modifier(DecorationModifier(userId: userId, address: address, size: size, active: active))
    }

    /// Draws the decoration `id` around this avatar of `size` points, whoever wears it (the choice of the picker).
    func decorated(id: String, size: CGFloat, dimmed: Bool = false) -> some View {
        modifier(DecorationModifier(userId: nil, address: nil, forced: id, dimmed: dimmed, size: size, active: .constant(false)))
    }
}
