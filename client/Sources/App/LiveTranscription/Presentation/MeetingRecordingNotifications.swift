import Foundation

extension Notification.Name {
    /// Posted once a recording genuinely starts so the meeting-detected join
    /// prompt can dismiss itself when any meeting is already being recorded.
    static let liveTranscriptionRecordingDidStart = Notification.Name("liveTranscriptionRecordingDidStart")

    /// Posted on every real change of a recorder's `isRecording`. The object is the `LiveTranscriptionViewModel` and `userInfo["isRecording"]` is the new `Bool`. Voice Mode listens so it can pause while any meeting is recorded.
    static let liveTranscriptionRecordingStateDidChange = Notification.Name("liveTranscriptionRecordingStateDidChange")
}
