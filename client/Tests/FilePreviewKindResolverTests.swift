import AppKit
import XCTest
@testable import BasilClient

final class FilePreviewKindResolverTests: XCTestCase {
    private var temporaryDirectory: URL!

    override func setUpWithError() throws {
        temporaryDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("FilePreviewKindResolverTests-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: temporaryDirectory, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: temporaryDirectory)
    }

    private func onePixelPNGData() throws -> Data {
        let bitmap = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: 1,
            pixelsHigh: 1,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        return try XCTUnwrap(bitmap.representation(using: .png, properties: [:]))
    }

    func testSupportedImageExtensionsMapToImageCaseInsensitively() {
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "png"), "image")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "JPG"), "image")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "jpeg"), "image")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "gif"), "image")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "webp"), "image")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "bmp"), "image")
    }

    func testExcludedAndUnknownExtensionsStayUnsupported() {
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "svg"), "unsupported")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "heic"), "unsupported")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "tiff"), "unsupported")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "xyz"), "unsupported")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: ""), "unsupported")
    }

    func testExistingTextAndPDFKindsAreUnchanged() {
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "md"), "markdown")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "html"), "htmlSource")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "py"), "code")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "txt"), "text")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "log"), "text")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "pdf"), "pdf")
    }

    func testCSVAndTSVPreviewAsATableCaseInsensitively() {
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "csv"), "csv")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "CSV"), "csv")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "tsv"), "csv")
    }

    func testSpreadsheetWorkbooksAreStillNotPreviewable() {
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "xlsx"), "unsupported")
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "xls"), "unsupported")
    }

    func testReadTextReadsUTF8ForEveryKind() throws {
        let url = temporaryDirectory.appendingPathComponent("plain.txt")
        try "café, naïve".write(to: url, atomically: true, encoding: .utf8)

        XCTAssertEqual(try FilePreviewKindResolver.readText(at: url, kind: "text"), "café, naïve")
        XCTAssertEqual(try FilePreviewKindResolver.readText(at: url, kind: "csv"), "café, naïve")
    }

    func testReadTextRefusesANonUTF8FileOfAnyKindExceptATable() throws {
        let url = temporaryDirectory.appendingPathComponent("latin.txt")
        try XCTUnwrap("caf\u{E9}".data(using: .isoLatin1)).write(to: url)

        XCTAssertThrowsError(try FilePreviewKindResolver.readText(at: url, kind: "text"))
        XCTAssertThrowsError(try FilePreviewKindResolver.readText(at: url, kind: "code"))
    }

    func testReadTextReadsAWindows1252TableAndAUTF16Table() throws {
        let windows = temporaryDirectory.appendingPathComponent("excel.csv")
        // 0x93 and 0x94 are curly quotes in Windows-1252 and are not valid UTF-8 on their own.
        try Data([0x61, 0x2C, 0x93, 0x62, 0x94, 0x0A]).write(to: windows)
        XCTAssertEqual(try FilePreviewKindResolver.readText(at: windows, kind: "csv"), "a,\u{201C}b\u{201D}\n")

        let utf16 = temporaryDirectory.appendingPathComponent("sheet.csv")
        try XCTUnwrap("name,city\nZoë,Zürich\n".data(using: .utf16)).write(to: utf16)
        XCTAssertEqual(try FilePreviewKindResolver.readText(at: utf16, kind: "csv"), "name,city\nZoë,Zürich\n")
    }

    func testReadTextStillRefusesAMissingFile() {
        let missing = temporaryDirectory.appendingPathComponent("missing.csv")

        XCTAssertThrowsError(try FilePreviewKindResolver.readText(at: missing, kind: "csv"))
    }

    func testEveryBackendReviewableCodeExtensionPreviewsAsCode() {
        for fileExtension in ["jsx", "go", "rs", "java", "c", "cpp", "h", "rb", "toml", "ini"] {
            XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: fileExtension), "code", fileExtension)
        }
        XCTAssertEqual(FilePreviewKindResolver.kind(forExtension: "RS"), "code")
    }

    func testMimeTypesCoverEverySupportedImageExtension() {
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "PNG"), "image/png")
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "jpg"), "image/jpeg")
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "jpeg"), "image/jpeg")
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "gif"), "image/gif")
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "webp"), "image/webp")
        XCTAssertEqual(FilePreviewKindResolver.mimeType(forImageExtension: "bmp"), "image/bmp")
        XCTAssertNil(FilePreviewKindResolver.mimeType(forImageExtension: "svg"))
    }

    func testGeneratedPNGProducesDataURLThatRoundTripsToSameBytes() throws {
        let data = try onePixelPNGData()
        let url = temporaryDirectory.appendingPathComponent("pixel.png")
        try data.write(to: url)

        let result = FilePreviewKindResolver.imageDataURL(at: url)

        guard case .success(let dataURL) = result else {
            return XCTFail("Expected a data URL, got \(result)")
        }
        let prefix = "data:image/png;base64,"
        XCTAssertTrue(dataURL.hasPrefix(prefix))
        XCTAssertEqual(Data(base64Encoded: String(dataURL.dropFirst(prefix.count))), data)
    }

    func testTextBytesAtImagePathAreUndecodable() throws {
        let url = temporaryDirectory.appendingPathComponent("not-an-image.png")
        try Data("this is plain text".utf8).write(to: url)

        XCTAssertEqual(FilePreviewKindResolver.imageDataURL(at: url), .failure(.undecodable))
    }

    func testMissingFileIsUndecodable() {
        let url = temporaryDirectory.appendingPathComponent("missing.png")

        XCTAssertEqual(FilePreviewKindResolver.imageDataURL(at: url), .failure(.undecodable))
    }

    func testFileOneByteOverTheCapIsTooLargeBeforeDecoding() throws {
        let url = temporaryDirectory.appendingPathComponent("huge.png")
        let overCap = Int(FilePreviewKindResolver.maximumImageBytes) + 1
        try Data(count: overCap).write(to: url)

        XCTAssertEqual(FilePreviewKindResolver.imageDataURL(at: url), .failure(.tooLarge))
    }

    func testFailureMessagesMatchTheUserFacingCopy() {
        XCTAssertEqual(FilePreviewImageError.tooLarge.userMessage, "This image is too large to preview here. Use Open File.")
        XCTAssertEqual(FilePreviewImageError.undecodable.userMessage, "This image could not be opened for preview.")
    }
}
