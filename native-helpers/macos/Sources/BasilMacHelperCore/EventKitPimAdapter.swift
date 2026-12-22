import Contacts
import EventKit
import Foundation

/// Real macOS EventKit & Contacts PIM adapters for meeting context and participant lookup.
public final class MacPimAdapter: @unchecked Sendable {
    public init() {}

    public func probeActiveMeetings(windowMinutesBefore: Int, windowMinutesAfter: Int) -> [String: Any] {
        let status = EKEventStore.authorizationStatus(for: .event)
        guard status == .fullAccess else {
            return ["supported": true, "authorized": false, "events": []]
        }
        let store = EKEventStore()
        let now = Date()
        let start = now.addingTimeInterval(TimeInterval(-max(1, windowMinutesBefore) * 60))
        let end = now.addingTimeInterval(TimeInterval(max(1, windowMinutesAfter) * 60))
        let predicate = store.predicateForEvents(withStart: start, end: end, calendars: nil)
        let events = store.events(matching: predicate).map { event -> [String: Any] in
            [
                "title": event.title ?? "",
                "startDate": ISO8601DateFormatter().string(from: event.startDate),
                "endDate": ISO8601DateFormatter().string(from: event.endDate),
                "location": event.location ?? "",
                "attendees": (event.attendees ?? []).compactMap { $0.name ?? $0.url.absoluteString },
            ]
        }
        return ["supported": true, "authorized": true, "events": events]
    }

    public func lookupContacts(emails: [String]) -> [String: Any] {
        guard CNContactStore.authorizationStatus(for: .contacts) == .authorized else {
            return ["supported": true, "authorized": false, "contacts": []]
        }
        let store = CNContactStore()
        let keys: [CNKeyDescriptor] = [
            CNContactGivenNameKey as CNKeyDescriptor,
            CNContactFamilyNameKey as CNKeyDescriptor,
            CNContactEmailAddressesKey as CNKeyDescriptor,
            CNContactOrganizationNameKey as CNKeyDescriptor,
        ]
        var found: [[String: Any]] = []
        for email in emails {
            let pred = CNContact.predicateForContacts(matchingEmailAddress: email)
            if let matches = try? store.unifiedContacts(matching: pred, keysToFetch: keys) {
                for contact in matches {
                    found.append([
                        "email": email,
                        "name": "\(contact.givenName) \(contact.familyName)".trimmingCharacters(in: .whitespaces),
                        "organization": contact.organizationName,
                    ])
                }
            }
        }
        return ["supported": true, "authorized": true, "contacts": found]
    }
}
