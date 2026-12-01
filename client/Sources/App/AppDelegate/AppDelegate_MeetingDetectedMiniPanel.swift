import AppKit
import Foundation

/// Wires the floating ``MeetingDetectedMiniPanelWindowController`` into the
/// AppDelegate lifecycle.
///
/// Responsibilities:
///   * Lazily create the controller the first time a meeting is detected.
///   * Observe ``NSNotification.Name("BasilMeetingDetectedWSEvent")`` (posted by
///     ``WebSocketService`` for `meeting_detected` / `meeting_ended` /
///     `meeting_prompt_expired`).
///   * On `meeting_detected`: if the backend mode is `auto_start`, skip the
///     panel and arm transcription directly; otherwise show the prompt panel.
///   * The panel's "Start transcription" action routes into the armed
///     live-transcription start.
extension AppDelegate {

    private static let meetingDetectedWSEventName = NSNotification.Name("BasilMeetingDetectedWSEvent")

    @MainActor
    func ensureMeetingDetectedMiniPanelController() -> MeetingDetectedMiniPanelWindowController {
        if let existing = meetingDetectedMiniPanelController {
            return existing
        }
        let controller = MeetingDetectedMiniPanelWindowController()
        controller.onStart = { meeting in
            Task { @MainActor in
                guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else { return }
                appDelegate.launchDetectedMeeting(meeting)
            }
        }
        controller.onDismissMeeting = { meeting in
            Task { @MainActor in
                guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else { return }
                await appDelegate.suppressDetectedMeetingPrompt(meeting)
            }
        }
        meetingDetectedMiniPanelController = controller
        return controller
    }

    /// Subscribe to meeting-detection WS events. Idempotent. The closure
    /// re-derives the AppDelegate (rather than capturing self) for the same
    /// Sendable reasons documented in the scheduled-run observer.
    @MainActor
    func registerMeetingDetectedMiniPanelObserver() {
        guard meetingDetectedObserverToken == nil else { return }
        let token = NotificationCenter.default.addObserver(
            forName: AppDelegate.meetingDetectedWSEventName,
            object: nil,
            queue: .main
        ) { note in
            guard let json = note.userInfo as? [String: Any] else { return }
            guard let eventType = json["event_type"] as? String else { return }
            Task { @MainActor in
                guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else { return }
                appDelegate.handleMeetingDetectedWSEvent(eventType: eventType, json: json)
            }
        }
        meetingDetectedObserverToken = token

        #if DEBUG
        DevLogger.shared.info("[MeetingDetectedMiniPanel] AppDelegate observer registered", context: "MeetingDetectedMiniPanel")
        #endif
    }

    @MainActor
    private func handleMeetingDetectedWSEvent(eventType: String, json: [String: Any]) {
        switch eventType {
        case "meeting_detected":
            guard let meeting = DetectedMeetingInfo(json: json) else {
                #if DEBUG
                DevLogger.shared.warning("[MeetingDetectedMiniPanel] meeting_detected payload could not be decoded", context: "MeetingDetectedMiniPanel")
                #endif
                return
            }
            if statusBarManager?.windowCoordinator.meetingSessionCoordinator.shouldSuppressDetectedMeetingPrompt == true {
                // The call a calendar launch just joined shows up here as an audio detection; tie it to that recording so it can end automatically.
                if meeting.calendarEventID == nil,
                   statusBarManager?.windowCoordinator.meetingSessionCoordinator.adoptDetectedMeetingAudioSource(bundleID: meeting.bundleID) == true {
                    #if DEBUG
                    DevLogger.shared.info(
                        "[MeetingDetectedMiniPanel] Bound \(meeting.bundleID) to the calendar-launched recording for automatic end",
                        context: "MeetingDetectedMiniPanel"
                    )
                    #endif
                }
                #if DEBUG
                DevLogger.shared.info(
                    "[MeetingDetectedMiniPanel] Suppressed detected meeting while another detected meeting is launching or recording",
                    context: "MeetingDetectedMiniPanel"
                )
                #endif
                return
            }
            if meeting.mode == "auto_start" {
                // Skip the prompt entirely and arm transcription immediately.
                launchDetectedMeeting(meeting)
            } else {
                let controller = ensureMeetingDetectedMiniPanelController()
                controller.present(meeting: meeting)
            }

        case "meeting_ended":
            // Backend only emits this when auto_end is enabled. If we
            // auto-started a recording for this app, finalize it via the normal
            // end-meeting path; otherwise leave any manual recording alone.
            let bundleID = json["bundle_id"] as? String ?? ""
            guard !bundleID.isEmpty else { return }
            statusBarManager?.windowCoordinator.finalizeLiveTranscription(forEndedBundleID: bundleID)

        case "meeting_ending":
            // The meeting app went quiet and the backend will end the meeting at `ends_at`. Show the countdown on the
            // recording detection started; the backend's later `meeting_ended` still decides when it actually stops.
            let bundleID = json["bundle_id"] as? String ?? ""
            guard !bundleID.isEmpty,
                  let endsAt = (json["ends_at"] as? NSNumber)?.doubleValue,
                  let totalSeconds = (json["seconds_until_end"] as? NSNumber)?.doubleValue else { return }
            statusBarManager?.windowCoordinator.meetingSessionCoordinator.beginAutoEndCountdown(
                bundleID: bundleID,
                deadline: Date(timeIntervalSince1970: endsAt),
                totalSeconds: totalSeconds
            )

        case "meeting_end_canceled":
            let bundleID = json["bundle_id"] as? String ?? ""
            guard !bundleID.isEmpty else { return }
            statusBarManager?.windowCoordinator.meetingSessionCoordinator.endAutoEndCountdown(bundleID: bundleID)

        case "meeting_prompt_expired":
            // Backend determined the calendar event backing an open join prompt
            // has ended with no user action; it has already suppressed the
            // prompt server-side. Just drop that card if it's currently showing.
            let promptKey = (json["prompt_key"] as? String) ?? (json["calendar_event_id"] as? String) ?? ""
            guard !promptKey.isEmpty else { return }
            meetingDetectedMiniPanelController?.hideForExpiredPrompt(promptKey: promptKey)

        default:
            break
        }
    }

    /// Open the live-transcription window and start recording the detected
    /// meeting's audio source. The armed-start implementation lives on the
    /// window coordinator/controller; this is the AppDelegate entry point the
    /// panel and auto_start mode both funnel through.
    @MainActor
    func launchDetectedMeeting(_ meeting: DetectedMeetingInfo) {
        guard let coordinator = statusBarManager?.windowCoordinator else {
            #if DEBUG
            DevLogger.shared.error("[MeetingDetectedMiniPanel] No window coordinator to launch detected meeting", context: "MeetingDetectedMiniPanel")
            #endif
            return
        }
        guard coordinator.meetingSessionCoordinator.reserveDetectedMeetingLaunch() else {
            #if DEBUG
            DevLogger.shared.info(
                "[MeetingDetectedMiniPanel] Ignored duplicate detected-meeting launch while another launch or recording is active",
                context: "MeetingDetectedMiniPanel"
            )
            #endif
            return
        }
        Task {
            await suppressDetectedMeetingPrompt(meeting, joined: true)
        }
        if let joinURL = meeting.calendarJoinURL {
            NSWorkspace.shared.open(joinURL)
        }
        coordinator.showLiveTranscriptionWindow(armWith: meeting)
        NSApp.activate(ignoringOtherApps: true)
    }

    /// Subscribe to the "a recording actively started" signal so an open
    /// meeting-detected join prompt is dismissed once a call is already being
    /// recorded elsewhere (any meeting, not just the one being prompted about --
    /// see `MeetingDetectedMiniPanelWindowController.hideForActiveRecording()`).
    /// Idempotent, mirroring `registerMeetingDetectedMiniPanelObserver()`.
    @MainActor
    func registerRecordingDidStartObserver() {
        guard recordingDidStartObserverToken == nil else { return }
        let token = NotificationCenter.default.addObserver(
            forName: .liveTranscriptionRecordingDidStart,
            object: nil,
            queue: .main
        ) { _ in
            Task { @MainActor in
                guard let appDelegate = NSApplication.shared.delegate as? AppDelegate else { return }
                appDelegate.meetingDetectedMiniPanelController?.hideForActiveRecording()
            }
        }
        recordingDidStartObserverToken = token
    }

    /// Tell the backend this meeting has been dealt with (dismissed, or joined), so it stops prompting for it:
    /// a calendar event occurrence for good, a call in a meeting app until that call ends. `joined` is true when the person joined rather than dismissed.
    @MainActor
    func suppressDetectedMeetingPrompt(_ meeting: DetectedMeetingInfo, joined: Bool = false) async {
        do {
            _ = try await APIClient.shared.dismissMeetingDetectionPrompt(promptKey: meeting.promptKey, joined: joined)
        } catch {
            #if DEBUG
            DevLogger.shared.error("[MeetingDetectedMiniPanel] Failed to dismiss prompt \(meeting.promptKey): \(error.localizedDescription)", context: "MeetingDetectedMiniPanel")
            #endif
        }
    }
}
