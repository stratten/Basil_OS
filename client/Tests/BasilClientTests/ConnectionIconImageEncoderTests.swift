import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers
import XCTest
@testable import BasilClient

final class ConnectionIconImageEncoderTests: XCTestCase {
    private var directory: URL!

    override func setUpWithError() throws {
        directory = FileManager.default.temporaryDirectory.appendingPathComponent("connection-icon-tests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: directory)
    }

    /// Writes a PNG of the given size. A clear background with an opaque square keeps it small and transparent; `noisy` fills every pixel with random bytes, which does not compress.
    private func writePNG(named name: String, width: Int, height: Int, noisy: Bool = false) throws -> URL {
        var pixels = [UInt8](repeating: 0, count: width * height * 4)
        for row in 0..<height {
            for column in 0..<width {
                let offset = (row * width + column) * 4
                if noisy {
                    pixels[offset] = UInt8.random(in: 0...255)
                    pixels[offset + 1] = UInt8.random(in: 0...255)
                    pixels[offset + 2] = UInt8.random(in: 0...255)
                    pixels[offset + 3] = 255
                } else if column > width / 4 && column < width / 2 && row > height / 4 && row < height / 2 {
                    pixels[offset] = 255
                    pixels[offset + 3] = 255
                }
            }
        }
        let provider = try XCTUnwrap(CGDataProvider(data: Data(pixels) as CFData))
        let image = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        let url = directory.appendingPathComponent(name)
        let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, image, nil)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return url
    }

    private func pngBytes(from dataURL: String) throws -> Data {
        let prefix = "data:image/png;base64,"
        XCTAssertTrue(dataURL.hasPrefix(prefix))
        return try XCTUnwrap(Data(base64Encoded: String(dataURL.dropFirst(prefix.count))))
    }

    private func decodedImage(from dataURL: String) throws -> CGImage {
        let source = try XCTUnwrap(CGImageSourceCreateWithData(try pngBytes(from: dataURL) as CFData, nil))
        return try XCTUnwrap(CGImageSourceCreateImageAtIndex(source, 0, nil))
    }

    func testALargeImageIsShrunkToTheLongestSideAndKeepsItsShape() throws {
        let url = try writePNG(named: "wide.png", width: 1600, height: 800)
        let image = try decodedImage(from: try ConnectionIconImageEncoder.dataURL(forImageAt: url))
        XCTAssertEqual(image.width, 128)
        XCTAssertEqual(image.height, 64)
    }

    func testATallImageIsShrunkOnItsHeight() throws {
        let url = try writePNG(named: "tall.png", width: 300, height: 900)
        let image = try decodedImage(from: try ConnectionIconImageEncoder.dataURL(forImageAt: url))
        XCTAssertEqual(image.height, 128)
        XCTAssertEqual(image.width, 43, accuracy: 1)
    }

    func testASmallImageIsNeverEnlarged() throws {
        let url = try writePNG(named: "small.png", width: 16, height: 16)
        let image = try decodedImage(from: try ConnectionIconImageEncoder.dataURL(forImageAt: url))
        XCTAssertEqual(image.width, 16)
        XCTAssertEqual(image.height, 16)
    }

    func testTransparencyIsKept() throws {
        let url = try writePNG(named: "clear.png", width: 400, height: 400)
        let image = try decodedImage(from: try ConnectionIconImageEncoder.dataURL(forImageAt: url))
        XCTAssertFalse([CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(image.alphaInfo))
        var pixels = [UInt8](repeating: 255, count: image.width * image.height * 4)
        let context = try XCTUnwrap(CGContext(
            data: &pixels,
            width: image.width,
            height: image.height,
            bitsPerComponent: 8,
            bytesPerRow: image.width * 4,
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        context.clear(CGRect(x: 0, y: 0, width: image.width, height: image.height))
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        let squareCenter = ((image.height * 3 / 8) * image.width + (image.width * 3 / 8)) * 4
        XCTAssertEqual(pixels[3], 0, "The top-left corner of the picture was clear and must still be clear.")
        XCTAssertEqual(pixels[squareCenter + 3], 255, "The square in the picture was opaque and must still be opaque.")
    }

    func testTheResultFitsWhatTheBackendAccepts() throws {
        let url = try writePNG(named: "ordinary.png", width: 1000, height: 1000)
        let dataURL = try ConnectionIconImageEncoder.dataURL(forImageAt: url)
        let bytes = try pngBytes(from: dataURL)
        XCTAssertEqual(Array(bytes.prefix(8)), [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        XCTAssertLessThanOrEqual(bytes.count, ConnectionIconImageEncoder.maximumPNGBytes)
        XCTAssertLessThanOrEqual(bytes.count, 48 * 1024, "The backend's server_icon.MAX_ICON_BYTES")
        XCTAssertLessThanOrEqual(dataURL.utf8.count, 72 * 1024, "The backend's connection_icon_service.MAX_INLINE_IMAGE_LENGTH")
    }

    func testAnImageThatDoesNotCompressIsShrunkFurtherUntilItFits() throws {
        let url = try writePNG(named: "noise.png", width: 512, height: 512, noisy: true)
        let dataURL = try ConnectionIconImageEncoder.dataURL(forImageAt: url)
        let bytes = try pngBytes(from: dataURL)
        let image = try decodedImage(from: dataURL)
        XCTAssertLessThanOrEqual(bytes.count, ConnectionIconImageEncoder.maximumPNGBytes)
        XCTAssertLessThan(max(image.width, image.height), 128)
    }

    func testAFileThatIsNotAnImageIsRefusedWithAPlainReason() throws {
        let url = directory.appendingPathComponent("notes.png")
        try Data("this is not an image".utf8).write(to: url)
        XCTAssertThrowsError(try ConnectionIconImageEncoder.dataURL(forImageAt: url)) { error in
            XCTAssertEqual(error as? ConnectionIconImageEncoder.EncodingError, .unreadable)
            XCTAssertTrue(error.localizedDescription.contains("could not read"))
        }
    }

    func testAMissingFileIsRefused() {
        let url = directory.appendingPathComponent("missing.png")
        XCTAssertThrowsError(try ConnectionIconImageEncoder.dataURL(forImageAt: url)) { error in
            XCTAssertEqual(error as? ConnectionIconImageEncoder.EncodingError, .unreadable)
        }
    }

    func testTheChooserOffersImageTypesOnly() {
        XCTAssertTrue(ConnectionIconImageEncoder.selectableTypes.allSatisfy { $0.conforms(to: .image) })
        XCTAssertFalse(ConnectionIconImageEncoder.selectableTypes.contains(.svg), "SVG is not decoded by ImageIO, so the chooser does not offer it.")
    }
}
