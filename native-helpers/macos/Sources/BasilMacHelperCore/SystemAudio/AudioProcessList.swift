import AppKit
import AudioToolbox
import Darwin
import Foundation
import UniformTypeIdentifiers

/// One CoreAudio client process, ported from the client's `AudioProcess`.
struct HelperAudioProcess: Sendable {
    enum Kind: String, Sendable {
        case process
        case app

        var groupTitle: String {
            switch self {
            case .process: "Processes"
            case .app: "Apps"
            }
        }
    }

    var id: pid_t
    var kind: Kind
    var name: String
    var audioActive: Bool
    var bundleID: String?
    var bundleURL: URL?
}

/// Builds the grouped audio-process list the meeting notetaker offers for selected-process capture, ported from `AudioProcessController` and `AudioProcessGroup.groups(with:)`.
final class AudioProcessList: @unchecked Sendable {
    private let lock = NSLock()
    private var iconDataUrls: [String: String] = [:]

    func groupsPayload() throws -> [[String: Any]] {
        let processes = try Self.buildProcesses()
        return Self.groups(with: processes).map { group in
            [
                "id": group.id,
                "title": group.title,
                "processes": group.processes.map { process -> [String: Any] in
                    var entry: [String: Any] = [
                        "id": Int(process.id),
                        "name": process.name,
                        "kind": process.kind.rawValue,
                        "audioActive": process.audioActive,
                    ]
                    if let bundleID = process.bundleID { entry["bundleId"] = bundleID }
                    if let icon = iconDataUrl(for: process) { entry["iconDataUrl"] = icon }
                    return entry
                },
            ]
        }
    }

    static func buildProcesses() throws -> [HelperAudioProcess] {
        let ownPid = ProcessInfo.processInfo.processIdentifier
        let parentPid = getppid()
        let processes: [HelperAudioProcess] = try AudioObjectID.readProcessList().compactMap { objectID in
            guard let pid: pid_t = try? objectID.read(kAudioProcessPropertyPID, defaultValue: -1), pid > 0 else { return nil }
            guard pid != ownPid, pid != parentPid else { return nil }
            if let app = NSRunningApplication(processIdentifier: pid) {
                return process(app: app, objectID: objectID)
            }
            return process(objectID: objectID, pid: pid)
        }
        return processes.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }

    static func groups(with processes: [HelperAudioProcess]) -> [(id: String, title: String, processes: [HelperAudioProcess])] {
        let active = processes.filter(\.audioActive)
        var byKind: [HelperAudioProcess.Kind: [HelperAudioProcess]] = [:]
        for process in processes where !process.audioActive {
            byKind[process.kind, default: []].append(process)
        }
        var result: [(id: String, title: String, processes: [HelperAudioProcess])] = []
        if !active.isEmpty {
            result.append((
                id: "active-audio",
                title: "Currently Producing Audio",
                processes: active.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            ))
        }
        let kindGroups = byKind.map { (id: $0.key.rawValue, title: $0.key.groupTitle, processes: $0.value) }
        result.append(contentsOf: kindGroups.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending })
        return result
    }

    private static func process(app: NSRunningApplication, objectID: AudioObjectID) -> HelperAudioProcess {
        let name = app.localizedName
            ?? app.bundleURL?.deletingPathExtension().lastPathComponent
            ?? app.bundleIdentifier?.components(separatedBy: ".").last
            ?? "Unknown \(app.processIdentifier)"
        return HelperAudioProcess(
            id: app.processIdentifier,
            kind: .app,
            name: name,
            audioActive: objectID.readProcessIsRunning(),
            bundleID: app.bundleIdentifier,
            bundleURL: app.bundleURL
        )
    }

    private static func process(objectID: AudioObjectID, pid: pid_t) -> HelperAudioProcess {
        let bundleID = objectID.readProcessBundleID()
        let bundleURL: URL?
        let name: String
        if let info = processInfo(for: pid) {
            let parentBundleURL = parentBundleURL(of: URL(fileURLWithPath: info.path))
            let parentBundleID = bundleID.map { AudioAppNameResolver.parentBundleID(from: $0) }
                ?? parentBundleURL.flatMap { Bundle(url: $0)?.bundleIdentifier }
            if let parentBundleID, parentBundleURL != nil {
                name = AudioAppNameResolver.displayName(forBundleID: parentBundleID, bundleURL: parentBundleURL, pid: pid)
            } else {
                name = info.name
            }
            bundleURL = parentBundleURL
        } else if let id = bundleID?.components(separatedBy: ".").last, !id.isEmpty {
            name = id
            bundleURL = nil
        } else {
            name = "Unknown (\(pid))"
            bundleURL = nil
        }
        return HelperAudioProcess(
            id: pid,
            kind: bundleURL.map(conformsToApplication) == true ? .app : .process,
            name: name,
            audioActive: objectID.readProcessIsRunning(),
            bundleID: bundleID.flatMap { $0.isEmpty ? nil : $0 },
            bundleURL: bundleURL
        )
    }

    private func iconDataUrl(for process: HelperAudioProcess) -> String? {
        let cacheKey = process.bundleURL?.path ?? process.bundleID ?? "kind:\(process.kind.rawValue)"
        lock.lock()
        if let cached = iconDataUrls[cacheKey] {
            lock.unlock()
            return cached
        }
        lock.unlock()

        let icon: NSImage
        if let bundleURL = process.bundleURL {
            icon = NSWorkspace.shared.icon(forFile: bundleURL.path)
        } else {
            icon = NSWorkspace.shared.icon(for: process.kind == .app ? .applicationBundle : .unixExecutable)
        }
        let pixelSize = 24
        guard let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pixelSize,
            pixelsHigh: pixelSize,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ), let context = NSGraphicsContext(bitmapImageRep: bitmap) else { return nil }
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = context
        context.imageInterpolation = .high
        icon.draw(in: NSRect(x: 0, y: 0, width: pixelSize, height: pixelSize), from: .zero, operation: .copy, fraction: 1)
        context.flushGraphics()
        NSGraphicsContext.restoreGraphicsState()
        guard let png = bitmap.representation(using: .png, properties: [:]) else { return nil }
        let dataUrl = "data:image/png;base64,\(png.base64EncodedString())"
        lock.lock()
        iconDataUrls[cacheKey] = dataUrl
        lock.unlock()
        return dataUrl
    }

    private static func processInfo(for pid: pid_t) -> (name: String, path: String)? {
        var nameBuffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        var pathBuffer = [CChar](repeating: 0, count: Int(MAXPATHLEN))
        let nameLength = proc_name(pid, &nameBuffer, UInt32(MAXPATHLEN))
        let pathLength = proc_pidpath(pid, &pathBuffer, UInt32(MAXPATHLEN))
        guard nameLength > 0, pathLength > 0 else { return nil }
        func decode(_ buffer: [CChar]) -> String {
            let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
            return String(decoding: bytes, as: UTF8.self)
        }
        return (decode(nameBuffer), decode(pathBuffer))
    }

    private static func parentBundleURL(of executableURL: URL, maxDepth: Int = 8) -> URL? {
        var depth = 0
        var url = executableURL.deletingLastPathComponent()
        while depth < maxDepth, !conformsToBundle(url) {
            url = url.deletingLastPathComponent()
            depth += 1
        }
        return conformsToBundle(url) ? url : nil
    }

    private static func conformsToBundle(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.contentTypeKey]))?.contentType?.conforms(to: .bundle) == true
    }

    private static func conformsToApplication(_ url: URL) -> Bool {
        (try? url.resourceValues(forKeys: [.contentTypeKey]))?.contentType?.conforms(to: .application) == true
    }
}
