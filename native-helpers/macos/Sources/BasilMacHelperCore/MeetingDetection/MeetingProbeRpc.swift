import Foundation

/// RPC surface for the backend's meeting-detection probes. The dictionaries are the bodies `WebSocketService+MeetingDetection` posts to `/audio-activity/probe-response` and `/meeting-detection/calendar-probe-response`, minus `request_id` and `timestamp`, which the host adds.
enum MeetingProbeRpc {
    private final class ResultBox: @unchecked Sendable {
        var value: [String: Any] = [:]
    }

    /// The router answers synchronously, so the async probe runs on a detached task and the caller waits for it.
    private static func waitFor(_ work: @escaping @Sendable () async -> [String: Any]) -> [String: Any] {
        let box = ResultBox()
        let semaphore = DispatchSemaphore(value: 0)
        Task.detached {
            box.value = await work()
            semaphore.signal()
        }
        semaphore.wait()
        return box.value
    }

    static func audioActivity(excludedBundleIDs: [String], ownBundleIdentifier: String?) -> [String: Any] {
        waitFor {
            let probe = CoreAudioMeetingActivityProbe(
                calendarProvider: MeetingDetectionCalendarProviderFactory.makeIfAvailable(),
                ownBundleIdentifier: ownBundleIdentifier
            )
            let result = await probe.probe(excludedBundleIDs: excludedBundleIDs)
            var body: [String: Any] = [
                "success": true,
                "active_meeting_apps": result.activeMeetingApps.map { app in
                    [
                        "name": app.name,
                        "bundle_id": app.bundleID,
                        "pid": Int(app.pid),
                        "window_title": app.windowTitle ?? NSNull(),
                    ] as [String: Any]
                },
            ]
            body["current_calendar_event"] = result.currentCalendarEvent.map(dictionary(for:)) ?? NSNull()
            return body
        }
    }

    static func joinableCalendarEvents(windowStart: String?, windowEnd: String?) -> [String: Any] {
        let formatter = ISO8601DateFormatter()
        guard let windowStart, let windowEnd,
              let start = formatter.date(from: windowStart),
              let end = formatter.date(from: windowEnd) else {
            return ["success": false, "joinable_events": []]
        }
        return waitFor {
            let events = await MeetingDetectionCalendarProviderFactory.makeIfAvailable()?.joinableEvents(from: start, to: end) ?? []
            return ["success": true, "joinable_events": events.map(dictionary(for:))]
        }
    }

    private static func dictionary(for event: MeetingCalendarEvent) -> [String: Any] {
        var eventDict: [String: Any] = [
            "event_identifier": event.eventIdentifier,
            "title": event.title,
            "attendees": event.attendees,
            "has_call_info": event.hasCallInfo,
        ]
        if let calendarName = event.calendarName, !calendarName.isEmpty {
            eventDict["calendar_name"] = calendarName
        }
        if let start = event.startTimestamp { eventDict["start_timestamp"] = start }
        if let end = event.endTimestamp { eventDict["end_timestamp"] = end }
        if let joinURL = event.joinURL { eventDict["join_url"] = joinURL }
        return eventDict
    }
}
