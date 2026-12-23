import Foundation

/// The extension's hold on the share it sends: a file lock in the share's folder, which only a living process can keep. iOS
/// ends an extension that it would suspend with such a lock, and a dead process holds none, so the app can take the share
/// over as soon as it gets the lock, and never while the extension could still send. The app uses no lock for its own
/// claims (it may be suspended): it is the only one to take them back, at launch.
public final class ShareLease: Sendable {
    static let fileName = "extension.lock"
    private let descriptor: Int32

    private init(_ descriptor: Int32) { self.descriptor = descriptor }

    deinit { close(descriptor) }

    /// Creates the lock file of `folder` and takes it.
    static func take(in folder: URL) -> ShareLease? {
        lock(folder.appendingPathComponent(fileName), flags: O_RDWR | O_CREAT)
    }

    /// Takes the lock left in `folder` by an extension that is gone: nil while it is alive, or without a lock there.
    static func takeOver(in folder: URL) -> ShareLease? {
        let file = folder.appendingPathComponent(fileName)
        guard let lease = lock(file, flags: O_RDWR) else { return nil }
        // The file opened may have been removed since, and the share given back: the lock must be the one of this folder now.
        var held = stat()
        var there = stat()
        guard fstat(lease.descriptor, &held) == 0, stat(file.path, &there) == 0, held.st_ino == there.st_ino else { return nil }
        return lease
    }

    private static func lock(_ file: URL, flags: Int32) -> ShareLease? {
        let descriptor = open(file.path, flags | O_CLOEXEC, 0o600)
        guard descriptor >= 0 else { return nil }
        guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else {
            close(descriptor)
            return nil
        }
        return ShareLease(descriptor)
    }
}
