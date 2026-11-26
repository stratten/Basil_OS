import AppKit
import Foundation

enum ConversationPastedImageAttachmentWriter {
    /// The filename prefix the conversation uses. Other surfaces that attach pasted images pass their own so the files can be told apart.
    static let defaultFilenamePrefix = "conversation_paste"

    /// The most images one paste may attach.
    static let maximumImageCount = 10
    /// The largest single pasted image, in bytes.
    static let maximumImageBytes = 20 * 1024 * 1024

    enum PasteImageError: LocalizedError {
        case noWritableRepresentation
        case invalidImageData
        case tooManyImages
        case imageTooLarge

        var errorDescription: String? {
            switch self {
            case .noWritableRepresentation:
                return "The pasted image could not be converted to PNG data."
            case .invalidImageData:
                return "The pasted image data is invalid."
            case .tooManyImages:
                return "Paste at most \(ConversationPastedImageAttachmentWriter.maximumImageCount) images at once."
            case .imageTooLarge:
                return "Each pasted image must be 20 MiB or smaller."
            }
        }
    }

    /// Saves images that a web view sent as base64 data URLs, such as `data:image/png;base64,...`, and returns the files. Throws before writing anything when there are too many images, one is too large, or one cannot be decoded.
    static func writePastedImageDataURLs(
        _ dataUrls: [String],
        filenamePrefix: String,
        fileManager: FileManager = .default,
        date: Date = Date(),
        directory: URL? = nil
    ) throws -> [URL] {
        guard !dataUrls.isEmpty else { return [] }
        guard dataUrls.count <= maximumImageCount else { throw PasteImageError.tooManyImages }
        let imageData = try dataUrls.map { dataUrl -> Data in
            guard let commaIndex = dataUrl.firstIndex(of: ","),
                  dataUrl[..<commaIndex].contains(";base64"),
                  let decoded = Data(base64Encoded: String(dataUrl[dataUrl.index(after: commaIndex)...])),
                  !decoded.isEmpty else {
                throw PasteImageError.invalidImageData
            }
            guard decoded.count <= maximumImageBytes else { throw PasteImageError.imageTooLarge }
            return decoded
        }
        return try writePastedImageData(
            imageData,
            fileManager: fileManager,
            date: date,
            directory: directory,
            filenamePrefix: filenamePrefix
        )
    }

    static func writePastedImageData(
        _ imageData: [Data],
        fileManager: FileManager = .default,
        date: Date = Date(),
        directory: URL? = nil,
        filenamePrefix: String = defaultFilenamePrefix
    ) throws -> [URL] {
        let images = try imageData.map { data in
            guard let image = NSImage(data: data) else {
                throw PasteImageError.invalidImageData
            }
            return image
        }
        return try writePastedImages(
            images,
            fileManager: fileManager,
            date: date,
            directory: directory,
            filenamePrefix: filenamePrefix
        )
    }

    static func writePastedImages(
        _ images: [NSImage],
        fileManager: FileManager = .default,
        date: Date = Date(),
        directory: URL? = nil,
        filenamePrefix: String = defaultFilenamePrefix
    ) throws -> [URL] {
        guard !images.isEmpty else { return [] }

        let outputDirectory = directory ?? defaultPasteDirectory(fileManager: fileManager)
        try fileManager.createDirectory(
            at: outputDirectory,
            withIntermediateDirectories: true
        )

        let timestamp = filenameTimestamp(for: date)
        return try images.enumerated().map { index, image in
            let data = try pngData(for: image)
            let url = outputDirectory.appendingPathComponent(
                "\(filenamePrefix)_\(timestamp)_\(index + 1).png"
            )
            try data.write(to: url, options: .atomic)
            return url
        }
    }

    static func pngData(for image: NSImage) throws -> Data {
        guard let tiffData = image.tiffRepresentation,
              let bitmap = NSBitmapImageRep(data: tiffData),
              let pngData = bitmap.representation(using: .png, properties: [:]),
              !pngData.isEmpty
        else {
            throw PasteImageError.noWritableRepresentation
        }
        return pngData
    }

    private static func defaultPasteDirectory(fileManager: FileManager) -> URL {
        fileManager.temporaryDirectory
            .appendingPathComponent("Basil", isDirectory: true)
            .appendingPathComponent("conversation-paste", isDirectory: true)
    }

    private static func filenameTimestamp(for date: Date) -> String {
        let formatter = DateFormatter()
        formatter.calendar = Calendar(identifier: .gregorian)
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "yyyyMMdd_HHmmss_SSS"
        return formatter.string(from: date)
    }
}
