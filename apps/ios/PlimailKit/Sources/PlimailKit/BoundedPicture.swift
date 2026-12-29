/// The largest pictures the app opens.
public enum PictureLimits {
    /// A source: a phone's 48 megapixel photo passes.
    public static let sourcePixels = 64_000_000
    /// Each frame of an animation, whose frames are all composed at full size.
    static let frameSourcePixels = 16_000_000
    /// All the frames of an animation together once decoded (four bytes each).
    static let animationPixels = 32_000_000
    static let frames = 120

    /// Whether a picture of this size is opened; false for a size that makes no sense.
    public static func opens(width: Int, height: Int) -> Bool {
        guard width > 0, height > 0 else { return false }
        let pixels = width.multipliedReportingOverflow(by: height)
        return !pixels.overflow && pixels.partialValue <= sourcePixels
    }
}

#if canImport(ImageIO)
public import CoreGraphics
public import Foundation
import ImageIO

/// A picture somebody else sent, decoded within a budget of memory: its size is read first, it is drawn at the size a screen
/// can show, and one that is too large is not decoded at all.
public struct BoundedPicture {
    /// One image, or the frames of an animated one.
    public var frames: [CGImage]
    /// The length of one turn of the animation, in seconds.
    public var duration: Double

    /// Nil when the bytes are no picture, or one that is too large. `maxSide`: the longest side drawn.
    public static func decode(_ data: Data, maxSide: Int) -> BoundedPicture? {
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, options) else { return nil }
        let count = CGImageSourceGetCount(source)
        guard count > 0, let size = size(of: source, at: 0), PictureLimits.opens(width: size.width, height: size.height) else { return nil }
        let animated = count > 1 && size.width * size.height <= PictureLimits.frameSourcePixels
        guard animated else {
            return image(source, 0, maxSide: maxSide).map { BoundedPicture(frames: [$0], duration: 0) }
        }
        let shown = min(count, PictureLimits.frames)
        // The side at which all the frames fit the budget together.
        let ratio = Double(min(size.width, size.height)) / Double(max(size.width, size.height))
        let side = min(maxSide, max(1, Int((Double(PictureLimits.animationPixels / shown) / max(ratio, 0.001)).squareRoot())))
        var frames: [CGImage] = []
        var duration = 0.0
        for index in 0..<shown {
            // A frame may declare another size than the first.
            guard let own = Self.size(of: source, at: index), own.width <= size.width, own.height <= size.height,
                let frame = image(source, index, maxSide: side)
            else { continue }
            frames.append(frame)
            duration += delay(source, index)
        }
        return frames.isEmpty ? nil : BoundedPicture(frames: frames, duration: duration)
    }

    /// The first image as a JPEG.
    public func jpeg(quality: Double = 0.7) -> Data? {
        guard let image = frames.first else { return nil }
        let data = NSMutableData()
        guard let file = CGImageDestinationCreateWithData(data, "public.jpeg" as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        return CGImageDestinationFinalize(file) ? data as Data : nil
    }

    private static func size(of source: CGImageSource, at index: Int) -> (width: Int, height: Int)? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any],
            let width = properties[kCGImagePropertyPixelWidth] as? Int, let height = properties[kCGImagePropertyPixelHeight] as? Int
        else { return nil }
        return (width, height)
    }

    private static func image(_ source: CGImageSource, _ index: Int, maxSide: Int) -> CGImage? {
        CGImageSourceCreateThumbnailAtIndex(
            source, index,
            [
                kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: maxSide,
            ] as CFDictionary)
    }

    private static func delay(_ source: CGImageSource, _ index: Int) -> Double {
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [CFString: Any]
        let gif = properties?[kCGImagePropertyGIFDictionary] as? [CFString: Any]
        let delay = (gif?[kCGImagePropertyGIFUnclampedDelayTime] as? Double) ?? (gif?[kCGImagePropertyGIFDelayTime] as? Double) ?? 0.1
        return max(delay, 0.02)
    }
}
#endif
