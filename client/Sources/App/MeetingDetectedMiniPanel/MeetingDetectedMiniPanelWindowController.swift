import AppKit
import Foundation

/// Lightweight description of a meeting the backend mechanical loop detected,
/// decoded from the `meeting_detected` WS payload.
struct DetectedMeetingInfo: Equatable {
    /// Names one meeting for the life of the app session: a calendar event occurrence, or one call in a meeting app.
    /// The backend uses it to keep a dismissed meeting dismissed, and the panel uses it to tell its stacked cards apart.
    let promptKey: String
    let appName: String
    let bundleID: String
    let pid: Int32?
    let mode: String          // "prompt" | "auto_start"
    private(set) var calendarTitle: String?
    private(set) var calendarName: String?
    private(set) var calendarAttendees: [String]
    private(set) var calendarJoinURL: URL?
    private(set) var calendarHasCallInfo: Bool
    private(set) var calendarEventID: String?
    /// Cleaned window/tab title captured by the probe (already run through
    /// `MeetingWindowTitleCleaner` on the client-side probe, so this is used
    /// as-is). Gives audio-only detections with no calendar match a more
    /// specific `displayTitle` than the bare app name, e.g. "Google Meet"
    /// instead of "Microsoft Edge" for an ad-hoc browser call.
    private(set) var windowTitle: String?

    /// Best title for the meeting: the calendar event if enrichment provided
    /// one, otherwise the cleaned window/tab title if the probe captured
    /// one, otherwise the app name.
    var displayTitle: String {
        if let title = calendarTitle, !title.isEmpty { return title }
        if let title = windowTitle, !title.isEmpty { return title }
        return appName
    }

    var canJoinMeeting: Bool { calendarJoinURL != nil }

    init?(json: [String: Any]) {
        guard let meeting = json["meeting"] as? [String: Any] else { return nil }
        guard let appName = meeting["app_name"] as? String else { return nil }
        self.appName = appName
        self.bundleID = meeting["bundle_id"] as? String ?? ""
        if let pid = meeting["pid"] as? Int { self.pid = Int32(pid) } else { self.pid = nil }
        self.mode = meeting["mode"] as? String ?? "prompt"
        let title = meeting["calendar_title"] as? String
        self.calendarTitle = (title?.isEmpty == false) ? title : nil
        let calendarName = meeting["calendar_name"] as? String
        self.calendarName = (calendarName?.isEmpty == false) ? calendarName : nil
        self.calendarAttendees = meeting["calendar_attendees"] as? [String] ?? []
        if let joinURLString = meeting["calendar_join_url"] as? String {
            self.calendarJoinURL = URL(string: joinURLString)
        } else {
            self.calendarJoinURL = nil
        }
        self.calendarHasCallInfo = meeting["calendar_has_call_info"] as? Bool ?? false
        let eventID = meeting["calendar_event_id"] as? String
        self.calendarEventID = (eventID?.isEmpty == false) ? eventID : nil
        let windowTitleValue = meeting["window_title"] as? String
        self.windowTitle = (windowTitleValue?.isEmpty == false) ? windowTitleValue : nil
        let promptKeyValue = meeting["prompt_key"] as? String
        if let promptKeyValue, !promptKeyValue.isEmpty {
            self.promptKey = promptKeyValue
        } else if let eventKey = self.calendarEventID {
            self.promptKey = eventKey
        } else {
            self.promptKey = "audio:\(self.bundleID)"
        }
    }

    /// This detection with any detail it lacks filled in from an earlier detection of the same meeting.
    /// A calendar prompt and an audio prompt for one meeting share a prompt key and so share one card, and the audio one can arrive without the calendar detail the calendar one carried.
    func filledIn(from earlier: DetectedMeetingInfo) -> DetectedMeetingInfo {
        var result = self
        if result.calendarTitle == nil { result.calendarTitle = earlier.calendarTitle }
        if result.calendarName == nil { result.calendarName = earlier.calendarName }
        if result.calendarAttendees.isEmpty { result.calendarAttendees = earlier.calendarAttendees }
        if result.calendarJoinURL == nil { result.calendarJoinURL = earlier.calendarJoinURL }
        if !result.calendarHasCallInfo { result.calendarHasCallInfo = earlier.calendarHasCallInfo }
        if result.calendarEventID == nil { result.calendarEventID = earlier.calendarEventID }
        if result.windowTitle == nil { result.windowTitle = earlier.windowTitle }
        return result
    }
}

/// Floating WKWebView mini panel that surfaces a detected meeting and offers to
/// start transcription. Modeled directly on ``ScheduledRunMiniPanelWindowController``:
/// AppKit owns the transparent non-activating host window, while the web layer
/// owns the rendered chrome so the prompt can later move to other shells.
@MainActor
final class MeetingDetectedMiniPanelWindowController: NSObject, NSWindowDelegate, AppearanceRefreshable {
    private var panel: NSPanel?
    /// Whether the page has resized the panel since it was last shown. The first resize after a show jumps when the blueprint reveal is on, so the reveal measures a panel that is not mid-animation.
    private var hasResizedSinceShown = false
    private var webViewHost: MeetingDetectedMiniPanelWebView?
    /// The prompts on screen, oldest first. Overlapping meetings each get a card; a prompt that arrives again for a meeting already shown updates that card in place.
    private var meetings: [DetectedMeetingInfo] = []

    /// Invoked when the user clicks "Join call" on a card. The AppDelegate wires
    /// this through to the armed live-transcription start.
    var onStart: ((DetectedMeetingInfo) -> Void)?
    var onDismissMeeting: ((DetectedMeetingInfo) -> Void)?

    // Initial size before the React layer's content-driven `requestResize`
    // call arrives (which measures actual rendered content, since the
    // attendee chip row can wrap to a variable number of lines). Kept in
    // sync with MeetingDetectedMiniPanel/src/App.tsx's PANEL_WIDTH; height
    // is a reasonable starting guess for the common one-detail-row case and
    // gets corrected immediately once real content is measured.
    private let contentSize = NSSize(width: 340, height: 132)
    private let chromeInset = WebKitWindowChromeAppearance.frameInset

    private var panelSize: NSSize {
        NSSize(
            width: contentSize.width + chromeInset * 2,
            height: contentSize.height + chromeInset * 2
        )
    }

    var isVisible: Bool { panel?.isVisible ?? false }

    // MARK: - Public API

    /// Add a card for a freshly detected meeting, below any already showing, or
    /// update the card for the same meeting in place.
    func present(meeting: DetectedMeetingInfo) {
        if let index = meetings.firstIndex(where: { $0.promptKey == meeting.promptKey }) {
            meetings[index] = meeting.filledIn(from: meetings[index])
        } else {
            meetings.append(meeting)
        }

        if panel == nil { createPanel() }
        guard let panel = panel else { return }
        webViewHost?.sendMeetings(meetings)

        if !panel.isVisible {
            positionBottomRight(panel)
            panel.alphaValue = 0
            panel.orderFront(nil)
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.18
                panel.animator().alphaValue = 1
            }
        }
    }

    func hide(immediate: Bool = false) {
        meetings.removeAll()
        guard let panel = panel else { return }
        if immediate {
            panel.alphaValue = 0
            panel.orderOut(nil)
            hasResizedSinceShown = false
            return
        }
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.18
            panel.animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            panel.orderOut(nil)
            Task { @MainActor in self?.hasResizedSinceShown = false }
        })
    }

    /// Hide the panel because a recording actively started elsewhere (any
    /// meeting, not necessarily one of these prompts). Unlike a manual
    /// dismiss, this does not suppress the meetings: starting a different
    /// recording says nothing about whether the user still wants to be prompted
    /// for them later.
    func hideForActiveRecording() {
        guard isVisible else {
            meetings.removeAll()
            return
        }
        hide()
    }

    /// Drop the card for a prompt the backend expired because its calendar event
    /// ended with no user action taken. The backend has already suppressed the
    /// prompt key server-side, so unlike a manual dismiss this does not call
    /// `onDismissMeeting` -- it only updates what is on screen, and only if a
    /// card for that prompt is showing.
    func hideForExpiredPrompt(promptKey: String) {
        guard meetings.contains(where: { $0.promptKey == promptKey }) else { return }
        removeCard(promptKey: promptKey)
    }

    /// Whether a card for this prompt is on screen.
    func isShowing(promptKey: String) -> Bool {
        meetings.contains { $0.promptKey == promptKey }
    }

    /// Take one card off the stack, and close the panel when it was the last.
    @discardableResult
    private func removeCard(promptKey: String) -> DetectedMeetingInfo? {
        guard let index = meetings.firstIndex(where: { $0.promptKey == promptKey }) else { return nil }
        let removed = meetings.remove(at: index)
        if meetings.isEmpty {
            hide(immediate: true)
        } else {
            webViewHost?.sendMeetings(meetings)
        }
        return removed
    }

    // MARK: - Private

    private func createPanel() {
        let panel = NSPanel(
            contentRect: NSRect(origin: .zero, size: panelSize),
            styleMask: [.nonactivatingPanel, .borderless],
            backing: .buffered,
            defer: false
        )
        panel.configureMiniPanel(title: "Meeting/Call Detected", transparency: .clearWithoutShadow, tier: .alert)
        panel.delegate = self

        let host = MeetingDetectedMiniPanelWebView()
        self.webViewHost = host

        host.onStartMeeting = { [weak self] promptKey in
            guard let self, let meeting = self.removeCard(promptKey: promptKey) else { return }
            // Take the card off before launch side effects so the prompt cannot linger
            // over the browser/live-transcription activation path.
            self.onStart?(meeting)
        }
        host.onDismissMeeting = { [weak self] promptKey in
            guard let self, let meeting = self.removeCard(promptKey: promptKey) else { return }
            self.onDismissMeeting?(meeting)
        }
        host.onRequestResize = { [weak self] width, height in
            self?.resize(to: NSSize(width: width, height: height))
        }

        panel.contentView = host.webView
        WebKitWindowChromeAppearance.apply(to: panel)
        host.installDragArea()

        positionBottomRight(panel)
        self.panel = panel
        AppearanceRefreshCoordinator.shared.register(self)
        host.loadContent()
    }

    func refreshAppearance() {
        webViewHost?.sendThemeChanged()
    }

    deinit {
        MainActor.assumeIsolated {
            AppearanceRefreshCoordinator.shared.unregister(self)
        }
    }

    private func positionBottomRight(_ panel: NSPanel) {
        let mouseLocation = NSEvent.mouseLocation
        let targetScreen = NSScreen.screens.first { NSMouseInRect(mouseLocation, $0.frame, false) } ?? NSScreen.main
        guard let screen = targetScreen else {
            panel.center()
            return
        }
        let visibleFrame = screen.visibleFrame
        let panelSize = panel.frame.size
        let padding: CGFloat = 16
        let originX = visibleFrame.maxX - panelSize.width - padding
        let originY = visibleFrame.origin.y + padding
        panel.setFrameOrigin(NSPoint(x: originX, y: originY))
    }

    private func resize(to newSize: NSSize) {
        guard let panel = panel else { return }
        let currentFrame = panel.frame
        let screenHeightLimit = (panel.screen ?? NSScreen.main).map { $0.visibleFrame.height - 32 } ?? .greatestFiniteMagnitude
        let paddedSize = NSSize(
            width: newSize.width + chromeInset * 2,
            height: min(newSize.height + chromeInset * 2, screenHeightLimit)
        )
        let newOriginY = currentFrame.origin.y
        let newOriginX = currentFrame.origin.x + (currentFrame.width - paddedSize.width)
        let newFrame = NSRect(origin: NSPoint(x: newOriginX, y: newOriginY), size: paddedSize)
        if panel.isVisible {
            let animate = BlueprintRevealPolicy.shouldAnimateResize(hasResizedBefore: hasResizedSinceShown)
            hasResizedSinceShown = true
            panel.setFrame(newFrame, display: true, animate: animate)
        } else {
            panel.setFrame(newFrame, display: false)
        }
    }

    // MARK: - NSWindowDelegate

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        hide()
        return false
    }
}
