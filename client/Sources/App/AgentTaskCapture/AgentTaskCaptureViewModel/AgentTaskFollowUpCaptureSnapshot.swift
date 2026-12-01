import Combine
import Foundation

/// What the result window's inline recording bar needs from a follow-up capture while it is running: the words heard so far, the live audio level, and the seconds left in the end-of-speech countdown (0 when no countdown is running).
struct AgentTaskFollowUpCaptureSnapshot: Equatable {
    let words: String
    let audioLevel: Float
    let silenceSecondsRemaining: Float
}

extension AgentTaskCaptureViewModel {
    /// Re-emits whenever the word list, the audio level, or the end-of-speech countdown changes, always carrying the latest of all three, so one capture-state message never clobbers a field with a stale value. The countdown is reported only while the backend says it is counting, because `silenceRemaining` keeps its last value after the speaker resumes. `$audioLevel` is already throttled to about 10 Hz at the source (AudioCaptureService.audioLevelUpdateInterval).
    var followUpCaptureSnapshots: AnyPublisher<AgentTaskFollowUpCaptureSnapshot, Never> {
        Publishers.CombineLatest4($wordsDetected, $audioLevel, $silenceDetectionActive, $silenceRemaining)
            .map { words, level, silenceActive, silenceRemaining in
                AgentTaskFollowUpCaptureSnapshot(
                    words: words.joined(separator: " "),
                    audioLevel: level,
                    silenceSecondsRemaining: silenceActive ? Float(max(0, silenceRemaining)) : 0
                )
            }
            .eraseToAnyPublisher()
    }
}
