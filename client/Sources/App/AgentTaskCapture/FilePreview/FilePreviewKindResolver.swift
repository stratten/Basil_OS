import AppKit
import Foundation

enum FilePreviewImageError: Error, Equatable {
    case tooLarge
    case undecodable

    var userMessage: String {
        switch self {
        case .tooLarge:
            return "This image is too large to preview here. Use Open File."
        case .undecodable:
            return "This image could not be opened for preview."
        }
    }
}

/// Single source of truth for which file extensions the in-app preview supports and how images are delivered to the web layer. Both the inline preview coordinator (Agent Task result widget and Basil Board) and the pop-out preview window delegate here so the two extension tables cannot drift apart.
enum FilePreviewKindResolver {
    /// Images are sent as a base64 data URL inside a JSON payload, so the cap is deliberately well below the size at which `evaluateJavaScript` payloads become a concern. Do not raise it without measuring.
    static let maximumImageBytes: UInt64 = 8_000_000

    static func kind(forExtension fileExtension: String) -> String {
        switch fileExtension.lowercased() {
        case "md", "markdown":
            return "markdown"
        case "html", "htm":
            return "htmlSource"
        // Keep this a superset of the extensions the backend snapshots for task review (`_EXTENSION_KIND` in `artifact_revision_capture.py`). A file the side panel can review must never be "unsupported" here; `filePreviewKindParity.contract.test.ts` (web-components/AgentTaskResult) fails when the two drift.
        case "js", "jsx", "ts", "tsx", "py", "swift", "sh", "sql", "css", "json", "yaml", "yml", "xml",
             "go", "rs", "java", "c", "cpp", "h", "rb", "toml", "ini":
            return "code"
        case "txt", "log":
            return "text"
        // Drawn as a table, with the raw text one click away. The web layer reads the delimiter from the file's name and first line.
        case "csv", "tsv":
            return "csv"
        case "pdf":
            return "pdf"
        case "png", "jpg", "jpeg", "gif", "webp", "bmp":
            return "image"
        default:
            return "unsupported"
        }
    }

    static func mimeType(forImageExtension fileExtension: String) -> String? {
        switch fileExtension.lowercased() {
        case "png":
            return "image/png"
        case "jpg", "jpeg":
            return "image/jpeg"
        case "gif":
            return "image/gif"
        case "webp":
            return "image/webp"
        case "bmp":
            return "image/bmp"
        default:
            return nil
        }
    }

    /// Reads a text file for preview. Every kind is read as UTF-8, and a file that is not UTF-8 is refused, because showing bytes of a binary file as text would be noise. A table file is the exception: spreadsheet programs often save CSV as UTF-16 or Windows-1252, and those are text, so they are read as such instead of failing.
    static func readText(at url: URL, kind: String) throws -> String {
        do {
            return try String(contentsOf: url, encoding: .utf8)
        } catch {
            guard kind == "csv" else { throw error }
            let data = try Data(contentsOf: url)
            let startsWithUTF16ByteOrderMark = data.starts(with: [0xFF, 0xFE]) || data.starts(with: [0xFE, 0xFF])
            if startsWithUTF16ByteOrderMark, let text = String(data: data, encoding: .utf16) { return text }
            // A byte that Windows-1252 leaves undefined makes that decoding fail, and ISO Latin 1 accepts every byte.
            if let text = String(data: data, encoding: .windowsCP1252) { return text }
            if let text = String(data: data, encoding: .isoLatin1) { return text }
            throw error
        }
    }

    /// Reads the image, enforces the size cap before decoding, verifies that AppKit can decode it, and returns a `data:` URL carrying the original bytes.
    static func imageDataURL(at url: URL) -> Result<String, FilePreviewImageError> {
        guard let mimeType = mimeType(forImageExtension: url.pathExtension) else {
            return .failure(.undecodable)
        }
        if let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
           let size = (attributes[.size] as? NSNumber)?.uint64Value,
           size > maximumImageBytes {
            return .failure(.tooLarge)
        }
        guard let data = try? Data(contentsOf: url) else {
            return .failure(.undecodable)
        }
        if UInt64(data.count) > maximumImageBytes {
            return .failure(.tooLarge)
        }
        guard NSImage(data: data) != nil else {
            return .failure(.undecodable)
        }
        return .success("data:\(mimeType);base64,\(data.base64EncodedString())")
    }
}
