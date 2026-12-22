import AppKit
import CoreGraphics
import Foundation

/// Observes the lock, screensaver, and display sleep notifications `CaptureEligibilityMonitor` uses and forwards each as a `system.sessionEvent` notification. The helper's main thread is blocked reading stdin, so observers are registered on a dedicated thread with its own run loop.
public final class MacSessionStateMonitor: @unchecked Sendable {
    public typealias EventEmitter = @Sendable (_ kind: String) -> Void

    private let emit: EventEmitter
    private var thread: Thread?
    private var observers: [(NotificationCenter, NSObjectProtocol)] = []

    public init(emit: @escaping EventEmitter) {
        self.emit = emit
    }

    public func start() {
        guard thread == nil else { return }
        let thread = Thread { [weak self] in
            self?.registerObservers()
            while !Thread.current.isCancelled {
                RunLoop.current.run(mode: .default, before: .distantFuture)
            }
        }
        thread.name = "BasilMacHelper.SessionState"
        self.thread = thread
        thread.start()
    }

    private func registerObservers() {
        let distributed = DistributedNotificationCenter.default()
        let workspace = NSWorkspace.shared.notificationCenter
        let pairs: [(NotificationCenter, Notification.Name, String)] = [
            (distributed, Notification.Name("com.apple.screenIsLocked"), "screenLocked"),
            (distributed, Notification.Name("com.apple.screenIsUnlocked"), "screenUnlocked"),
            (distributed, Notification.Name("com.apple.screensaver.didlaunch"), "screensaverStarted"),
            (distributed, Notification.Name("com.apple.screensaver.didstop"), "screensaverStopped"),
            (workspace, NSWorkspace.screensDidSleepNotification, "displaySleep"),
            (workspace, NSWorkspace.screensDidWakeNotification, "displayWake"),
        ]
        let emit = self.emit
        observers = pairs.map { center, name, kind in
            (center, center.addObserver(forName: name, object: nil, queue: nil) { _ in emit(kind) })
        }
    }

    /// Live state at the moment of the call, independent of which notifications were delivered.
    public static func currentState() -> [String: Any] {
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        let locked = (session?["CGSSessionScreenIsLocked"] as? Bool) ?? ((session?["CGSSessionScreenIsLocked"] as? NSNumber)?.boolValue ?? false)
        let screensaver = NSWorkspace.shared.runningApplications.contains { $0.bundleIdentifier == "com.apple.ScreenSaver.Engine" }
        let displayAsleep = CGDisplayIsAsleep(CGMainDisplayID()) != 0
        return [
            "screenLocked": locked,
            "screensaverActive": screensaver,
            "displayAsleep": displayAsleep,
            "idleSeconds": CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .null),
        ]
    }
}
