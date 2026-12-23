import Foundation
import ImageIO
import PlimailShare
import UniformTypeIdentifiers

/// The photos the chat would not show (HEIC) go as JPEG, as from the app, within the little memory of an extension: a
/// decoded photo takes four bytes a pixel.
enum SharePhotos {
    private static let maxPixels = 25_000_000
    private static let maxSide = 4096

    private static func isHEIC(_ file: ShareJob.File) -> Bool { ["image/heic", "image/heif"].contains(file.contentType) }

    /// Whether every photo to convert can be converted here; a larger one is left to the app.
    static func fit(_ job: ShareJob, in outbox: ShareOutbox) -> Bool {
        job.files.indices.allSatisfy { index in
            guard isHEIC(job.files[index]) else { return true }
            guard let source = CGImageSourceCreateWithURL(outbox.stagedFile(job.id, index) as CFURL, nil),
                let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int
            else { return false }
            return width * height <= maxPixels
        }
    }

    static func jpegs(_ outbox: ShareOutbox) -> @Sendable (inout ShareJob) -> Void {
        { job in
            for index in job.files.indices {
                let file = job.files[index]
                guard isHEIC(file), file.attachmentId == nil else { continue }
                autoreleasepool {
                    guard let data = jpeg(outbox.file(job.id, index)) else { return }
                    let name = (file.name as NSString).deletingPathExtension + ".jpg"
                    try? outbox.replace(data, at: index, of: &job, name: name, contentType: "image/jpeg")
                }
            }
        }
    }

    private static func jpeg(_ url: URL) -> Data? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxSide,
        ]
        let data = NSMutableData()
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
            let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary),
            let target = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil)
        else { return nil }
        CGImageDestinationAddImage(target, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
        return CGImageDestinationFinalize(target) ? data as Data : nil
    }
}
