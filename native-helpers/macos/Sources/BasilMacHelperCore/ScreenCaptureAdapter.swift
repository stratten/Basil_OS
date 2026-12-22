import AppKit
import CoreGraphics
import Foundation
import ImageIO
import ScreenCaptureKit
import UniformTypeIdentifiers

private final class CaptureBox<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) {
        self.value = value
    }
}

/// Real macOS screen and frontmost-window capture adapter using ScreenCaptureKit with 64-bit dHash perceptual hashing.
public final class ScreenCaptureAdapter: @unchecked Sendable {
    public init() {}

    public func captureFrontmostWindow() -> [String: Any] {
        guard CGPreflightScreenCaptureAccess() else {
            return ["supported": true, "authorized": false, "error": "screen_recording_permission_denied"]
        }
        guard let frontApp = NSWorkspace.shared.frontmostApplication else {
            return ["supported": true, "authorized": true, "error": "no_frontmost_application"]
        }
        let targetPid = frontApp.processIdentifier
        let appName = frontApp.localizedName ?? ""
        let bundleId = frontApp.bundleIdentifier ?? ""

        return runSyncCapture {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let targetWindow = content.windows.first(where: { window in
                window.owningApplication?.processID == targetPid && window.windowLayer == 0 && window.isOnScreen
            }) else {
                return [
                    "supported": true,
                    "authorized": true,
                    "appName": appName,
                    "bundleId": bundleId,
                    "error": "no_visible_window",
                ]
            }

            let filter = SCContentFilter(desktopIndependentWindow: targetWindow)
            let config = SCStreamConfiguration()
            config.width = max(1, Int(targetWindow.frame.width))
            config.height = max(1, Int(targetWindow.frame.height))
            config.showsCursor = false

            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            return self.encodeCaptureResult(
                image: image,
                extra: [
                    "appName": appName,
                    "bundleId": bundleId,
                    "windowTitle": targetWindow.title ?? "",
                    "windowId": Int(targetWindow.windowID),
                ]
            )
        }
    }

    /// On-screen windows from `CGWindowListCopyWindowInfo`, as `BrowserWindowCaptureService.onScreenCandidates` lists them. Bounds use the top-left global origin.
    public func listOnScreenWindows() -> [String: Any] {
        guard let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
            return ["windows": []]
        }
        let windows: [[String: Any]] = info.compactMap { entry in
            guard let number = entry[kCGWindowNumber as String] as? UInt32,
                  let owner = entry[kCGWindowOwnerName as String] as? String,
                  let pid = entry[kCGWindowOwnerPID as String] as? Int32,
                  let layer = entry[kCGWindowLayer as String] as? Int,
                  let boundsDictionary = entry[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: boundsDictionary) else {
                return nil
            }
            return [
                "windowId": Int(number),
                "ownerName": owner,
                "ownerPid": Int(pid),
                "bundleId": NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? NSNull(),
                "title": entry[kCGWindowName as String] as? String ?? "",
                "bounds": ["x": bounds.origin.x, "y": bounds.origin.y, "width": bounds.size.width, "height": bounds.size.height],
                "layer": layer,
            ]
        }
        return ["windows": windows]
    }

    public func captureMainDisplay() -> [String: Any] {
        guard CGPreflightScreenCaptureAccess() else {
            return ["supported": true, "authorized": false, "error": "screen_recording_permission_denied"]
        }
        let mainDisplayId = CGMainDisplayID()
        return runSyncCapture {
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
            guard let display = content.displays.first(where: { $0.displayID == mainDisplayId }) ?? content.displays.first else {
                return ["supported": true, "authorized": true, "error": "display_unavailable"]
            }

            let filter = SCContentFilter(display: display, excludingWindows: [])
            let config = SCStreamConfiguration()
            config.width = max(1, display.width)
            config.height = max(1, display.height)
            config.showsCursor = false

            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: config)
            return self.encodeCaptureResult(image: image, extra: ["displayId": Int(display.displayID)])
        }
    }

    private func runSyncCapture(_ operation: @escaping @Sendable () async throws -> [String: Any]) -> [String: Any] {
        let box = CaptureBox<[String: Any]>(["supported": true, "authorized": true, "error": "capture_timeout"])
        let semaphore = DispatchSemaphore(value: 0)
        Task.detached {
            do {
                box.value = try await operation()
            } catch {
                box.value = [
                    "supported": true,
                    "authorized": true,
                    "error": "capture_failed",
                    "detail": error.localizedDescription,
                ]
            }
            semaphore.signal()
        }
        _ = semaphore.wait(timeout: .now() + 5.0)
        return box.value
    }

    private func encodeCaptureResult(image: CGImage, extra: [String: Any]) -> [String: Any] {
        var result: [String: Any] = [
            "supported": true,
            "authorized": true,
            "width": image.width,
            "height": image.height,
            "dhash": computeDHashHex(image),
        ]
        for (k, v) in extra {
            result[k] = v
        }
        if let pngData = pngBytes(for: image) {
            result["mimeType"] = "image/png"
            result["imageBase64"] = pngData.base64EncodedString()
        }
        return result
    }

    private func pngBytes(for image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
            return nil
        }
        CGImageDestinationAddImage(dest, image, nil)
        guard CGImageDestinationFinalize(dest) else {
            return nil
        }
        return data as Data
    }

    /// 64-bit difference hash (9x8 grayscale downsample) matching PerceptualHashService semantics.
    public func computeDHashHex(_ image: CGImage) -> String {
        let width = 9
        let height = 8
        var pixels = [UInt8](repeating: 0, count: width * height)
        let colorSpace = CGColorSpaceCreateDeviceGray()
        guard let ctx = CGContext(
            data: &pixels,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else {
            return "0000000000000000"
        }
        ctx.interpolationQuality = .low
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

        var hash: UInt64 = 0
        var bit: UInt64 = 0
        for row in 0..<height {
            for col in 0..<(width - 1) {
                let left = pixels[row * width + col]
                let right = pixels[row * width + col + 1]
                if left > right {
                    hash |= (1 << bit)
                }
                bit += 1
            }
        }
        return String(format: "%016llx", hash)
    }
}
