import AppKit
import XCTest
@testable import BasilClient

final class ConversationPastedImageAttachmentWriterTests: XCTestCase {
    private var tempDirectory: URL!

    override func setUpWithError() throws {
        try super.setUpWithError()
        tempDirectory = FileManager.default.temporaryDirectory
            .appendingPathComponent("ConversationPastedImageAttachmentWriterTests", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(
            at: tempDirectory,
            withIntermediateDirectories: true
        )
    }

    override func tearDownWithError() throws {
        if let tempDirectory {
            try? FileManager.default.removeItem(at: tempDirectory)
        }
        tempDirectory = nil
        try super.tearDownWithError()
    }

    func testWritePastedImagesCreatesNonEmptyPngFiles() throws {
        let images = [
            makeImage(color: .systemBlue),
            makeImage(color: .systemGreen),
        ]
        let date = Date(timeIntervalSince1970: 1_781_624_580.123)

        let urls = try ConversationPastedImageAttachmentWriter.writePastedImages(
            images,
            date: date,
            directory: tempDirectory
        )

        XCTAssertEqual(urls.count, 2)
        XCTAssertEqual(Set(urls.map(\.lastPathComponent)).count, 2)
        for url in urls {
            XCTAssertEqual(url.pathExtension, "png")
            XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
            let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
            let fileSize = try XCTUnwrap(attributes[.size] as? NSNumber)
            XCTAssertGreaterThan(fileSize.intValue, 0)
        }
    }

    func testWritePastedImagesReturnsEmptyListForNoImages() throws {
        let urls = try ConversationPastedImageAttachmentWriter.writePastedImages(
            [],
            directory: tempDirectory
        )

        XCTAssertTrue(urls.isEmpty)
    }

    func testWritePastedImageDataCreatesPngFile() throws {
        let sourceImage = makeImage(color: .systemPurple)
        let sourceData = try ConversationPastedImageAttachmentWriter.pngData(for: sourceImage)

        let urls = try ConversationPastedImageAttachmentWriter.writePastedImageData(
            [sourceData],
            directory: tempDirectory
        )

        XCTAssertEqual(urls.count, 1)
        XCTAssertEqual(urls[0].pathExtension, "png")
        XCTAssertTrue(FileManager.default.fileExists(atPath: urls[0].path))
    }

    func testWritePastedImageDataRejectsMalformedBytes() {
        XCTAssertThrowsError(
            try ConversationPastedImageAttachmentWriter.writePastedImageData(
                [Data("not-an-image".utf8)],
                directory: tempDirectory
            )
        ) { error in
            XCTAssertEqual(
                error.localizedDescription,
                "The pasted image data is invalid."
            )
        }
    }

    func testWritePastedImageDataURLsSavesPngFilesWithTheGivenPrefix() throws {
        let png = try ConversationPastedImageAttachmentWriter.pngData(for: makeImage(color: .systemOrange))
        let dataUrl = "data:image/png;base64," + png.base64EncodedString()

        let urls = try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
            [dataUrl, dataUrl],
            filenamePrefix: "task_paste",
            directory: tempDirectory
        )

        XCTAssertEqual(urls.count, 2)
        XCTAssertEqual(Set(urls.map(\.lastPathComponent)).count, 2)
        for url in urls {
            XCTAssertTrue(url.lastPathComponent.hasPrefix("task_paste_"))
            XCTAssertEqual(url.pathExtension, "png")
            XCTAssertTrue(FileManager.default.fileExists(atPath: url.path))
        }
    }

    func testWritePastedImageDataURLsReturnsEmptyListForNoImages() throws {
        let urls = try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
            [],
            filenamePrefix: "task_paste",
            directory: tempDirectory
        )

        XCTAssertTrue(urls.isEmpty)
    }

    func testWritePastedImageDataURLsRejectsTooManyImages() throws {
        let png = try ConversationPastedImageAttachmentWriter.pngData(for: makeImage(color: .systemRed))
        let dataUrl = "data:image/png;base64," + png.base64EncodedString()
        let tooMany = Array(repeating: dataUrl, count: ConversationPastedImageAttachmentWriter.maximumImageCount + 1)

        XCTAssertThrowsError(
            try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
                tooMany,
                filenamePrefix: "task_paste",
                directory: tempDirectory
            )
        ) { error in
            XCTAssertEqual(error.localizedDescription, "Paste at most 10 images at once.")
        }
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: tempDirectory.path), [])
    }

    func testWritePastedImageDataURLsRejectsMalformedDataURLs() {
        for malformed in ["not a data url", "data:image/png,plain", "data:image/png;base64,"] {
            XCTAssertThrowsError(
                try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
                    [malformed],
                    filenamePrefix: "task_paste",
                    directory: tempDirectory
                ),
                malformed
            ) { error in
                XCTAssertEqual(error.localizedDescription, "The pasted image data is invalid.")
            }
        }
    }

    func testWritePastedImageDataURLsRejectsAnOversizedImage() {
        let oversized = Data(count: ConversationPastedImageAttachmentWriter.maximumImageBytes + 1)
        let dataUrl = "data:image/png;base64," + oversized.base64EncodedString()

        XCTAssertThrowsError(
            try ConversationPastedImageAttachmentWriter.writePastedImageDataURLs(
                [dataUrl],
                filenamePrefix: "task_paste",
                directory: tempDirectory
            )
        ) { error in
            XCTAssertEqual(error.localizedDescription, "Each pasted image must be 20 MiB or smaller.")
        }
    }

    private func makeImage(color: NSColor) -> NSImage {
        let size = NSSize(width: 12, height: 12)
        let image = NSImage(size: size)
        image.lockFocus()
        color.setFill()
        NSBezierPath(rect: NSRect(origin: .zero, size: size)).fill()
        image.unlockFocus()
        return image
    }
}
