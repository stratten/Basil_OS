import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Turns an image file a person picked into the small inline PNG that Basil stores as a connection's icon.
///
/// An icon is drawn at 14 to 28 points, so a photo or a large logo is shrunk before it leaves the Mac: the longest side is brought down to at most `dimensionSteps[0]` pixels (never enlarged), the aspect ratio and any transparency are kept, and the result is always re-encoded as PNG. If the PNG is still larger than `maximumPNGBytes`, the image is shrunk step by step until it fits. The backend repeats its own checks on whatever it receives (`backend/src/api/services/mcp_connectors/server_icon.py`), so this only has to land under its 48 KiB limit with room to spare.
enum ConnectionIconImageEncoder {
    enum EncodingError: LocalizedError, Equatable {
        case unreadable
        case fileTooLarge
        case tooDetailed

        var errorDescription: String? {
            switch self {
            case .unreadable:
                return "Basil could not read that file as an image. Choose a PNG, JPEG, GIF, TIFF, HEIC or WebP image."
            case .fileTooLarge:
                return "That file is too large to use as an icon. Choose an image under 50 MB."
            case .tooDetailed:
                return "Basil could not shrink that image small enough to use as an icon. Choose a simpler image."
            }
        }
    }

    /// Longest side, in pixels, tried in order. 128 is four times the largest tile an icon is drawn on, so it stays sharp on a Retina display.
    static let dimensionSteps = [128, 96, 64, 48, 32]

    /// Largest PNG sent. The base64 text of this many bytes is about 48,000 characters, under the backend's 72 KiB limit on inline text, and the bytes are under its 48 KiB limit on the image.
    static let maximumPNGBytes = 36 * 1024

    /// The largest file read at all, so a huge file is refused up front instead of being decoded.
    static let maximumFileBytes = 50 * 1024 * 1024

    /// The file types the chooser offers. Basil re-encodes everything as PNG, so the stored icon is always a PNG whatever was picked.
    static let selectableTypes: [UTType] = [.png, .jpeg, .gif, .tiff, .bmp, .heic, .webP]

    /// The picked image as `data:image/png;base64,...`, shrunk to fit.
    static func dataURL(forImageAt url: URL) throws -> String {
        let fileBytes = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        if fileBytes > maximumFileBytes { throw EncodingError.fileTooLarge }
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(source) > 0 else {
            throw EncodingError.unreadable
        }
        guard let longestSide = longestSidePixels(of: source), longestSide > 0 else {
            throw EncodingError.unreadable
        }
        var tried = Set<Int>()
        for step in dimensionSteps {
            let target = min(step, longestSide)
            if !tried.insert(target).inserted { continue }
            guard let image = thumbnail(of: source, longestSide: target),
                  let png = pngData(for: image) else {
                throw EncodingError.unreadable
            }
            if png.count <= maximumPNGBytes {
                return "data:image/png;base64," + png.base64EncodedString()
            }
        }
        throw EncodingError.tooDetailed
    }

    private static func longestSidePixels(of source: CGImageSource) -> Int? {
        guard let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue,
              let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue else {
            return nil
        }
        return max(width, height)
    }

    private static func thumbnail(of source: CGImageSource, longestSide: Int) -> CGImage? {
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: longestSide,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    private static func pngData(for image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        return data as Data
    }
}
