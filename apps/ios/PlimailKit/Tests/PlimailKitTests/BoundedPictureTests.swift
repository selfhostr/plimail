#if canImport(ImageIO)
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import PlimailKit

@Suite struct BoundedPictures {
    private func picture(_ width: Int, _ height: Int) throws -> CGImage {
        let context = try #require(
            CGContext(
                data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceGray(),
                bitmapInfo: CGImageAlphaInfo.none.rawValue))
        context.setFillColor(gray: 0.5, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: width, height: height))
        return try #require(context.makeImage())
    }

    private func file(_ images: [CGImage], _ type: UTType) throws -> Data {
        let data = NSMutableData()
        let target = try #require(CGImageDestinationCreateWithData(data, type.identifier as CFString, images.count, nil))
        for image in images {
            CGImageDestinationAddImage(
                target, image, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFUnclampedDelayTime: 0.05]] as CFDictionary)
        }
        #expect(CGImageDestinationFinalize(target))
        return data as Data
    }

    /// A small file, a huge picture.
    @Test func aHugePictureIsNotDecoded() throws {
        let data = try file([picture(10_000, 10_000)], .png)
        #expect(data.count < 1 << 20, "it passes any limit on the size of a file")
        #expect(BoundedPicture.decode(data, maxSide: 1280) == nil)
    }

    @Test func aPhotoIsDrawnAtTheSizeOfAScreen() throws {
        let shown = try #require(BoundedPicture.decode(file([picture(4000, 3000)], .jpeg), maxSide: 1280))
        #expect(shown.frames.count == 1 && shown.frames[0].width == 1280 && shown.frames[0].height == 960)
        let small = try #require(BoundedPicture.decode(file([picture(40, 30)], .png), maxSide: 1280))
        #expect(small.frames[0].width == 40, "never made larger")
        #expect(BoundedPicture.decode(Data("not a picture".utf8), maxSide: 1280) == nil)
    }

    @Test func theFramesOfAnAnimationShareOneBudget() throws {
        let data = try file(Array(repeating: picture(1600, 1200), count: 60), .gif)
        let shown = try #require(BoundedPicture.decode(data, maxSide: 1280))
        #expect(shown.frames.count == 60)
        #expect(shown.frames.reduce(0) { $0 + $1.width * $1.height } <= PictureLimits.animationPixels)
        #expect(abs(shown.duration - 3) < 0.2, "its length stays")
    }

    @Test func aPictureTheServerKnowsToBeHugeIsAFile() {
        let file = { (width: Int?, height: Int?) in
            ChatAttachment(id: "a", filename: "a.png", contentType: "image/png", size: 1, width: width, height: height, inline: true, url: "/a")
        }
        #expect(file(4032, 3024).isImage && file(nil, nil).isImage)
        #expect(!file(30_000, 30_000).isImage && !file(Int.max, 3).isImage)
    }
}
#endif
