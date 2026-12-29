import Foundation

/// A file the user picked, not read yet.
enum PickedFile {
    /// Its size, 0 when it cannot be told (the reading then says what is wrong).
    static func bytes(of url: URL) -> Int {
        (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0
    }
}
