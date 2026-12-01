import XCTest
@testable import BasilClient

final class MCPConnectionIconDecodingTests: XCTestCase {
    private func connectionJSON(extraFields: String) -> Data {
        Data(
            """
            {
              "id": "conn-1",
              "friendly_name": "Example",
              "description": null,
              "server_url": "https://example.test/mcp",
              "enabled": true,
              "registered_at": "2026-10-01T12:00:00",
              "last_tool_refresh_at": null,
              "last_connection_check_at": null,
              "last_connection_status": null,
              "last_connection_status_message": null,
              "server_name": null,
              "server_instructions": null,
              \(extraFields)
              "tools": []
            }
            """.utf8
        )
    }

    func testDecodesTheDisplayedAndTheChosenIcon() throws {
        let connection = try JSONDecoder().decode(
            APIClient.MCPConnection.self,
            from: connectionJSON(extraFields: "\"server_icon_data_url\": \"data:image/png;base64,AAAA\", \"custom_icon_data_url\": \"data:image/png;base64,AAAA\",")
        )
        XCTAssertEqual(connection.serverIconDataUrl, "data:image/png;base64,AAAA")
        XCTAssertEqual(connection.customIconDataUrl, "data:image/png;base64,AAAA")
    }

    func testAnAdvertisedIconIsNotReportedAsChosen() throws {
        let connection = try JSONDecoder().decode(
            APIClient.MCPConnection.self,
            from: connectionJSON(extraFields: "\"server_icon_data_url\": \"data:image/png;base64,BBBB\", \"custom_icon_data_url\": null,")
        )
        XCTAssertEqual(connection.serverIconDataUrl, "data:image/png;base64,BBBB")
        XCTAssertNil(connection.customIconDataUrl)
    }

    func testOlderBackendWithoutIconFieldsStillDecodes() throws {
        let connection = try JSONDecoder().decode(
            APIClient.MCPConnection.self,
            from: connectionJSON(extraFields: "")
        )
        XCTAssertNil(connection.serverIconDataUrl)
        XCTAssertNil(connection.customIconDataUrl)
        XCTAssertEqual(connection.friendlyName, "Example")
    }
}
