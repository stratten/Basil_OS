import Foundation

// The icon a person chooses for a connection. Basil ships no icon for a service it has no official connector for; the person points at an image and the backend fetches and checks it. See `backend/src/api/services/mcp_connectors/connection_icon_service.py`.

extension ConnectionsSettingsViewModel {
    /// Asks the backend to fetch the image at `source` and keep it as the connection's icon. A refused icon leaves everything as it was and shows the backend's reason.
    func setConnectionIcon(for connection: APIClient.MCPConnection, source: String) async {
        errorMessage = nil
        statusMessage = nil
        do {
            let updated = try await APIClient.shared.setMCPConnectionIcon(connectionId: connection.id, source: source)
            replaceConnection(updated)
            statusMessage = "Updated the icon for \(updated.friendlyName)."
        } catch {
            errorMessage = "Could not set the icon for \(connection.friendlyName): \(error.localizedDescription)"
        }
    }

    /// Removes the icon the person chose.
    func clearConnectionIcon(for connection: APIClient.MCPConnection) async {
        errorMessage = nil
        statusMessage = nil
        do {
            let updated = try await APIClient.shared.clearMCPConnectionIcon(connectionId: connection.id)
            replaceConnection(updated)
            statusMessage = "Removed the icon for \(updated.friendlyName)."
        } catch {
            errorMessage = "Could not remove the icon for \(connection.friendlyName): \(error.localizedDescription)"
        }
    }
}
