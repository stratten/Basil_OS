import AVFoundation
import Foundation

/// A microphone problem that stops a meeting from starting, worded so the user knows what to change.
enum MicrophoneStartError: LocalizedError, Equatable {
    case accessDenied
    case noInputDevice

    var errorDescription: String? {
        switch self {
        case .accessDenied:
            return "Microphone access is off for Basil. Turn it on in System Settings, Privacy and Security, Microphone"
        case .noInputDevice:
            return "No microphone input is available. Connect a microphone or choose an input in System Settings, Sound, Input"
        }
    }
}

extension LiveTranscriptionViewModel {
    /// Makes sure the microphone can be used before a meeting starts, asking macOS for access when it has never been asked.
    ///
    /// Permission is otherwise requested only during setup and at launch, so a Mac where setup was skipped or access was denied would reach the audio engine with no access and fail without saying why.
    func ensureMicrophoneAccess() async throws {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized:
            return
        case .notDetermined:
            let granted = await AVCaptureDevice.requestAccess(for: .audio)
            if !granted { throw MicrophoneStartError.accessDenied }
        default:
            throw MicrophoneStartError.accessDenied
        }
    }

    /// True when an input format can carry audio; a zero rate or zero channels means macOS reports no usable microphone.
    nonisolated static func isUsableInputFormat(sampleRate: Double, channelCount: UInt32) -> Bool {
        sampleRate > 0 && channelCount > 0
    }
}
