import AppKit
import Foundation

extension SettingsShellWindowController {
    func wireConnectionIconCallbacks(_ webView: ReactConnectionsSettingsWebView) {
        webView.onRequestSetConnectionIcon = { [weak self] requestId, connectionId, source in
            self?.performConnectionsSetIcon(requestId: requestId, connectionId: connectionId, source: source)
        }
        webView.onRequestChooseConnectionIconFile = { [weak self] requestId, connectionId in
            self?.performConnectionsChooseIconFile(requestId: requestId, connectionId: connectionId)
        }
        webView.onRequestClearConnectionIcon = { [weak self] requestId, connectionId in
            self?.performConnectionsClearIcon(requestId: requestId, connectionId: connectionId)
        }
    }

    private func performConnectionsSetIcon(requestId: String, connectionId: String, source: String) {
        guard let webView = connectionsWebView else { return }
        if Self.isBlankOrWhitespace(source) {
            webView.sendIntentResult(requestId: requestId, status: "error", message: "Enter the address of an image.")
            return
        }
        guard let connection = connectionsViewModel.connections.first(where: { $0.id == connectionId }) else {
            webView.sendIntentResult(requestId: requestId, status: "error", message: "That connection no longer exists.")
            return
        }
        Task { @MainActor in
            await applyConnectionIcon(requestId: requestId, connection: connection, source: source)
        }
    }

    /// Lets the person pick an image file, shrinks it to icon size on this Mac, and sends the result to the backend as an inline image. The backend runs the same checks on it as on a downloaded one.
    private func performConnectionsChooseIconFile(requestId: String, connectionId: String) {
        guard let webView = connectionsWebView else { return }
        guard let connection = connectionsViewModel.connections.first(where: { $0.id == connectionId }) else {
            webView.sendIntentResult(requestId: requestId, status: "error", message: "That connection no longer exists.")
            return
        }
        let panel = NSOpenPanel()
        panel.applyBasilThemedAppearance()
        panel.allowsMultipleSelection = false
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.canCreateDirectories = false
        panel.allowedContentTypes = ConnectionIconImageEncoder.selectableTypes
        panel.title = "Choose Icon for \(connection.friendlyName)"
        panel.message = "Basil shrinks the image to icon size and keeps a copy on this Mac."
        panel.beginAboveFloatingWindows { [weak self] response in
            guard let self else { return }
            guard response == .OK, let url = panel.urls.first else {
                webView.sendIntentResult(requestId: requestId, status: "canceled", message: nil)
                return
            }
            Task { @MainActor in
                let source: String
                do {
                    source = try await Task.detached(priority: .userInitiated) {
                        try ConnectionIconImageEncoder.dataURL(forImageAt: url)
                    }.value
                } catch {
                    webView.sendIntentResult(requestId: requestId, status: "error", message: error.localizedDescription)
                    return
                }
                await self.applyConnectionIcon(requestId: requestId, connection: connection, source: source)
            }
        }
    }

    private func performConnectionsClearIcon(requestId: String, connectionId: String) {
        guard let webView = connectionsWebView else { return }
        guard let connection = connectionsViewModel.connections.first(where: { $0.id == connectionId }) else {
            webView.sendIntentResult(requestId: requestId, status: "error", message: "That connection no longer exists.")
            return
        }
        Task { @MainActor in
            let vm = connectionsViewModel
            await vm.clearConnectionIcon(for: connection)
            reportConnectionIconResult(requestId: requestId)
        }
    }

    @MainActor
    private func applyConnectionIcon(requestId: String, connection: APIClient.MCPConnection, source: String) async {
        await connectionsViewModel.setConnectionIcon(for: connection, source: source)
        reportConnectionIconResult(requestId: requestId)
    }

    @MainActor
    private func reportConnectionIconResult(requestId: String) {
        guard let webView = connectionsWebView else { return }
        let vm = connectionsViewModel
        let actionSucceeded = vm.errorMessage == nil
        webView.sendSnapshot(viewModel: vm, providerProfilesViewModel: providerProfilesViewModel)
        webView.sendIntentResult(
            requestId: requestId,
            status: actionSucceeded ? "success" : "error",
            message: actionSucceeded ? vm.statusMessage : vm.errorMessage
        )
    }
}
