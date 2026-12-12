import AppKit
import Foundation

/// The facts the app sends when the user reports a problem. `detail` is a native return code or similar and never conversation or prompt text.
struct ProblemReportRequestBody: Encodable, Equatable {
    let source: String
    let detail: String?
    let appVersion: String
    let macosVersion: String
}

/// What the backend returns after it wrote the diagnostics bundle on this Mac.
struct ProblemReportResult: Decodable, Equatable {
    let bundlePath: String
    let issueUrl: String
    let logExcerptAvailable: Bool
}

/// Where a problem report is sent. Email is the default because it reaches the person who can help without needing a GitHub account.
enum ProblemReportDestination: Equatable {
    case email
    case githubIssue
}

/// Report a problem: asks the backend for a redacted diagnostics bundle, shows it in Finder, and opens a pre-filled email (or, when asked, a pre-filled GitHub issue).
/// Nothing is uploaded. The user attaches the bundle to the message if they choose to.
enum ProblemReportService {
    static let supportEmailAddress = "stratten@basil.ac"
    static let issueRepositoryPath = "/stratten/Basil_OS/issues/new"
    static let fallbackIssueURL = URL(string: "https://github.com/stratten/Basil_OS/issues/new")!

    static func appVersionDescription(bundle: Bundle = .main) -> String {
        let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        let build = bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String
        guard let build, !build.isEmpty, build != version else { return version }
        return "\(version) (\(build))"
    }

    static func macOSVersionDescription(processInfo: ProcessInfo = .processInfo) -> String {
        let version = processInfo.operatingSystemVersion
        return "macOS \(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
    }

    static func makeRequestBody(
        source: String,
        detail: String?,
        bundle: Bundle = .main,
        processInfo: ProcessInfo = .processInfo
    ) -> ProblemReportRequestBody {
        let trimmedDetail = detail?.trimmingCharacters(in: .whitespacesAndNewlines)
        return ProblemReportRequestBody(
            source: source,
            detail: (trimmedDetail?.isEmpty ?? true) ? nil : trimmedDetail,
            appVersion: appVersionDescription(bundle: bundle),
            macosVersion: macOSVersionDescription(processInfo: processInfo)
        )
    }

    @MainActor
    private static func offerReportWithoutMailApp(workspace: NSWorkspace) {
        let alert = NSAlert()
        alert.messageText = "Basil couldn't open your mail app"
        alert.informativeText = "Email \(supportEmailAddress) and attach the diagnostics bundle from the Finder window, or report it on GitHub instead."
        alert.alertStyle = .informational
        alert.addButton(withTitle: "Report on GitHub")
        alert.addButton(withTitle: "Copy Email Address")
        alert.addButton(withTitle: "Cancel")
        switch alert.runModal() {
        case .alertFirstButtonReturn:
            _ = BridgeOpenPolicy.openExternalURL(fallbackIssueURL, workspace: workspace)
        case .alertSecondButtonReturn:
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(supportEmailAddress, forType: .string)
        default:
            break
        }
    }

    /// The issue link to open. Only a GitHub new-issue link for this repository is accepted, so a malformed or unexpected backend value falls back to the plain new-issue page.
    static func issueURLToOpen(from result: ProblemReportResult?) -> URL {
        guard let result,
              let url = URL(string: result.issueUrl),
              url.scheme?.lowercased() == "https",
              url.host?.lowercased() == "github.com",
              url.path == issueRepositoryPath else {
            return fallbackIssueURL
        }
        return url
    }

    /// Everything that is not a letter or digit is percent-encoded, so `&`, `+`, `=`, and line breaks in a value cannot break the mailto query or be read as a space.
    private static let mailtoValueAllowed = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~")

    static func emailSubject(for body: ProblemReportRequestBody) -> String {
        "Basil problem report (version \(body.appVersion))"
    }

    /// The email text the person sees and can edit. It holds the app facts and the short failure detail, never conversation or prompt text.
    static func emailBody(for body: ProblemReportRequestBody, bundleFileName: String?) -> String {
        var lines = [
            "What happened, in your own words:",
            "",
            "",
            "---",
            "Basil version: \(body.appVersion)",
            "macOS: \(body.macosVersion)",
            "Reported from: \(body.source)",
        ]
        if let detail = body.detail { lines.append("Detail: \(detail)") }
        if let bundleFileName {
            lines.append("Diagnostics: please attach \(bundleFileName) from the Finder window Basil opened.")
        } else {
            lines.append("Diagnostics: Basil could not save a diagnostics bundle, so there is nothing to attach.")
        }
        return lines.joined(separator: "\n")
    }

    static func mailtoURL(for body: ProblemReportRequestBody, bundleFileName: String?) -> URL {
        let subject = emailSubject(for: body).addingPercentEncoding(withAllowedCharacters: mailtoValueAllowed) ?? ""
        let text = emailBody(for: body, bundleFileName: bundleFileName).addingPercentEncoding(withAllowedCharacters: mailtoValueAllowed) ?? ""
        return URL(string: "mailto:\(supportEmailAddress)?subject=\(subject)&body=\(text)")!
    }

    /// Which destination a button in the Report a Problem window means. Cancel and any other response mean no report.
    static func destination(forResponse response: NSApplication.ModalResponse) -> ProblemReportDestination? {
        switch response {
        case .alertFirstButtonReturn: return .email
        case .alertSecondButtonReturn: return .githubIssue
        default: return nil
        }
    }

    /// The one Report a Problem entry point for the menu bar and Settings. It asks where the report should go before anything is written, so canceling leaves no diagnostics bundle behind.
    @MainActor
    static func reportChoosingDestination(source: String, detail: String?) async {
        let alert = NSAlert()
        alert.messageText = "Report a problem"
        alert.informativeText = "Basil saves a diagnostics bundle on this Mac and shows it in Finder. Choose where the report goes. Nothing is sent until you send the email or submit the issue."
        alert.alertStyle = .informational
        alert.addButton(withTitle: "Email")
        alert.addButton(withTitle: "GitHub Issue")
        alert.addButton(withTitle: "Cancel")
        guard let destination = destination(forResponse: alert.runModal()) else { return }
        await report(source: source, detail: detail, destination: destination)
    }

    /// Writes the bundle, reveals it in Finder, and opens the pre-filled report unless `openReport` is false (the Show logs action only reveals the bundle). If the backend cannot build the bundle, the report still opens so it is never lost. If no mail app can open the email, the person is told the address and offered the GitHub issue.
    @MainActor
    static func report(source: String, detail: String?, openReport: Bool = true, destination: ProblemReportDestination = .email, api: APIClient = .shared, workspace: NSWorkspace = .shared) async {
        let body = makeRequestBody(source: source, detail: detail)
        var result: ProblemReportResult?
        do {
            result = try await api.post("/diagnostics/problem-report", body: body, decoding: ProblemReportResult.self)
        } catch {
            DevLogger.shared.error("[ProblemReport] Could not build the diagnostics bundle: \(error)", context: "ProblemReport")
        }

        if result == nil && !openReport {
            let alert = NSAlert()
            alert.messageText = "Basil couldn't save the diagnostics bundle"
            alert.informativeText = "Please try again, or use Report a Problem from the Basil menu."
            alert.alertStyle = .warning
            alert.runModal()
        }

        if let result {
            let bundleURL = URL(fileURLWithPath: result.bundlePath)
            if FileManager.default.fileExists(atPath: bundleURL.path) {
                workspace.activateFileViewerSelecting([bundleURL])
            }
        }
        guard openReport else { return }
        switch destination {
        case .githubIssue:
            _ = BridgeOpenPolicy.openExternalURL(issueURLToOpen(from: result), workspace: workspace)
        case .email:
            let bundleFileName = result.map { URL(fileURLWithPath: $0.bundlePath).lastPathComponent }
            let opened = BridgeOpenPolicy.openExternalURL(mailtoURL(for: body, bundleFileName: bundleFileName), workspace: workspace)
            if !opened { offerReportWithoutMailApp(workspace: workspace) }
        }
    }
}
