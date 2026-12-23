import Observation
import PlimailKit
import SwiftUI
import UIKit

/// Who wears which decoration (`chat.decorationDirectory`), read once per session and again on the `profile` event, and
/// the images that failed to load (not asked for again for the same version). Display only: nothing here writes.
@MainActor @Observable
final class DecorationStore {
    static let shared = DecorationStore()

    private(set) var directory = DecorationDirectory.empty
    @ObservationIgnored private var client: PlimailClient?
    @ObservationIgnored private var missing: Set<String> = []

    /// Set by the chat store once signed in; the decorations of another account must not show.
    func use(_ next: PlimailClient?) {
        client = next
        directory = .empty
        missing = []
    }

    /// Reads the directory when the server has decorations (`features.decorations`), else forgets it. A failure keeps what
    /// is shown (the feature is never an error for the user).
    func reload(enabled: Bool) async {
        guard enabled, let client else {
            directory = .empty
            return
        }
        guard let next = try? await client.chatDecorationDirectory(), next != directory else { return }
        if next.version != directory.version { missing = [] }
        directory = next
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
    let size: CGFloat
    @Binding var active: Bool
    @State private var loaded: UIImage?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let store = DecorationStore.shared
        let found: (id: String, path: String)?
        if let forced {
            found = store.image(id: forced, size: size)
        } else {
            found = store.image(userId: userId, address: address, size: size)
        }
        let shown = found != nil ? loaded : nil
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
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private func load(_ path: String?) async {
        guard let path else {
            loaded = nil
            return
        }
        if let hit = ChatMedia.shared.cached(path) {
            loaded = hit
            return
        }
        loaded = nil
        if let image = await ChatMedia.shared.image(path) {
            loaded = image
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
    func decorated(id: String, size: CGFloat) -> some View {
        modifier(DecorationModifier(userId: nil, address: nil, forced: id, size: size, active: .constant(false)))
    }
}
