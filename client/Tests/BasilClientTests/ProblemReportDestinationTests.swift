import AppKit
import XCTest
@testable import BasilClient

final class ProblemReportDestinationTests: XCTestCase {
    func testTheFirstTwoButtonsChooseEmailAndGitHub() {
        XCTAssertEqual(ProblemReportService.destination(forResponse: .alertFirstButtonReturn), .email)
        XCTAssertEqual(ProblemReportService.destination(forResponse: .alertSecondButtonReturn), .githubIssue)
    }

    func testCancelAndAnyOtherResponseSendNothing() {
        XCTAssertNil(ProblemReportService.destination(forResponse: .alertThirdButtonReturn))
        XCTAssertNil(ProblemReportService.destination(forResponse: .cancel))
        XCTAssertNil(ProblemReportService.destination(forResponse: .abort))
    }
}
