import AppKit
import Darwin
import Foundation

/// The app lists behind the Settings "Excluded apps" pickers, ported from `MeetingDetectionSettingsPayloadBuilder` and `ActivityCaptureSettingsPayloadBuilder`: running Dock-visible apps, a name search over running and installed apps, and name and icon lookup for saved bundle ids.
public final class AppCatalog: @unchecked Sendable {
    private let lock = NSLock()
    private var iconCache: [String: String] = [:]

    public init() {}

    /// `AudioAppNameResolver.parentBundleID`: drops trailing helper components so a helper process maps to its app.
    public static func parentBundleID(from bundleID: String) -> String {
        var parts = bundleID.split(separator: ".").map(String.init)
        while let last = parts.last, last.lowercased().contains("helper") {
            parts.removeLast()
        }
        let joined = parts.joined(separator: ".")
        return joined.isEmpty ? bundleID : joined
    }

    public func availableApps() -> [[String: Any]] {
        var seen = Set<String>()
        var entries: [[String: Any]] = []
        for app in Self.regularRunningApplications() {
            guard let raw = app.bundleIdentifier else { continue }
            let bundleId = Self.parentBundleID(from: raw)
            guard seen.insert(bundleId).inserted else { continue }
            let name = app.localizedName ?? Self.displayName(forBundleID: bundleId, bundleURL: nil)
            entries.append(entry(bundleId: bundleId, name: name, icon: app.icon))
        }
        return Self.sortedByName(entries)
    }

    /// At most 20 matches, searched only for a non-empty query.
    public func searchApps(query: String) -> [[String: Any]] {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return [] }
        let lower = trimmed.lowercased()
        var seen = Set<String>()
        var entries: [[String: Any]] = []
        for app in Self.regularRunningApplications() {
            guard let raw = app.bundleIdentifier else { continue }
            let bundleId = Self.parentBundleID(from: raw)
            let name = app.localizedName ?? Self.displayName(forBundleID: bundleId, bundleURL: nil)
            guard name.lowercased().contains(lower) || bundleId.lowercased().contains(lower) else { continue }
            guard seen.insert(bundleId).inserted else { continue }
            entries.append(entry(bundleId: bundleId, name: name, icon: app.icon))
        }
        for installed in Self.installedApplications() {
            let bundleId = Self.parentBundleID(from: installed.bundleId)
            guard installed.name.lowercased().contains(lower) || bundleId.lowercased().contains(lower) else { continue }
            guard seen.insert(bundleId).inserted else { continue }
            entries.append(entry(bundleId: bundleId, name: installed.name, icon: NSWorkspace.shared.icon(forFile: installed.url.path)))
        }
        return Array(Self.sortedByName(entries).prefix(20))
    }

    /// Name and icon for every saved bundle id, whether or not that app is running.
    public func resolveApps(bundleIds: [String]) -> [[String: Any]] {
        bundleIds.map { raw in
            let bundleId = Self.parentBundleID(from: raw)
            let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
            let icon = url.map { NSWorkspace.shared.icon(forFile: $0.path) }
            return entry(bundleId: bundleId, name: Self.displayName(forBundleID: bundleId, bundleURL: url), icon: icon)
        }
    }

    private func entry(bundleId: String, name: String, icon: NSImage?) -> [String: Any] {
        ["bundleId": bundleId, "name": name, "iconDataUrl": iconDataUrl(bundleId: bundleId, icon: icon) ?? NSNull()]
    }

    /// `NSWorkspace.runningApplications` only refreshes while the main run loop runs, and this helper's main thread blocks reading requests, so each call builds the list from the live process table.
    static func regularRunningApplications() -> [NSRunningApplication] {
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return [] }
        var pids = [pid_t](repeating: 0, count: Int(count) + 64)
        let filled = pids.withUnsafeMutableBufferPointer { buffer in
            proc_listallpids(buffer.baseAddress, Int32(buffer.count * MemoryLayout<pid_t>.size))
        }
        guard filled > 0 else { return [] }
        return pids.prefix(Int(filled)).compactMap { pid in
            guard pid > 0, let app = NSRunningApplication(processIdentifier: pid), app.activationPolicy == .regular else { return nil }
            return app
        }
    }

    static func installedApplications() -> [(bundleId: String, name: String, url: URL)] {
        let directories = ["/Applications", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"].map { URL(fileURLWithPath: $0) }
        var results: [(bundleId: String, name: String, url: URL)] = []
        for directory in directories {
            guard let items = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil) else { continue }
            for item in items where item.pathExtension.lowercased() == "app" {
                guard let bundle = Bundle(url: item), let bundleId = bundle.bundleIdentifier else { continue }
                let name = (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
                    ?? (bundle.object(forInfoDictionaryKey: "CFBundleName") as? String)
                    ?? item.deletingPathExtension().lastPathComponent
                results.append((bundleId: bundleId, name: name, url: item))
            }
        }
        return results
    }

    /// `AudioAppNameResolver.displayName(forBundleID:bundleURL:pid:)` for an app that may not be running.
    static func displayName(forBundleID bundleID: String, bundleURL: URL?) -> String {
        if bundleID == "com.apple.avconferenced" { return "Apple Audio" }
        let url = bundleURL.flatMap { $0.pathExtension.caseInsensitiveCompare("app") == .orderedSame ? $0 : nil }
            ?? NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleID)
        if let url {
            if let bundle = Bundle(url: url) {
                if let name = bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String, !name.isEmpty { return name }
                if let name = bundle.object(forInfoDictionaryKey: "CFBundleName") as? String, !name.isEmpty { return name }
            }
            let fileName = FileManager.default.displayName(atPath: url.path)
            if !fileName.isEmpty { return fileName.hasSuffix(".app") ? String(fileName.dropLast(4)) : fileName }
        }
        return bundleID.components(separatedBy: ".").last.map { $0.capitalized } ?? "Unknown App"
    }

    static func sortedByName(_ entries: [[String: Any]]) -> [[String: Any]] {
        entries.sorted { ($0["name"] as? String ?? "").localizedStandardCompare($1["name"] as? String ?? "") == .orderedAscending }
    }

    /// A 24-point PNG data URL, cached per bundle id.
    private func iconDataUrl(bundleId: String, icon: NSImage?) -> String? {
        lock.lock()
        if let cached = iconCache[bundleId] {
            lock.unlock()
            return cached
        }
        lock.unlock()
        guard let icon,
              let bitmap = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: 24, pixelsHigh: 24, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0) else {
            return nil
        }
        bitmap.size = NSSize(width: 24, height: 24)
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        NSGraphicsContext.current?.imageInterpolation = .high
        icon.draw(in: NSRect(x: 0, y: 0, width: 24, height: 24), from: .zero, operation: .copy, fraction: 1)
        NSGraphicsContext.restoreGraphicsState()
        guard let png = bitmap.representation(using: .png, properties: [:]) else { return nil }
        let dataUrl = "data:image/png;base64,\(png.base64EncodedString())"
        lock.lock()
        iconCache[bundleId] = dataUrl
        lock.unlock()
        return dataUrl
    }
}
