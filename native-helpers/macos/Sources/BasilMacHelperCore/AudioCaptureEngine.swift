@preconcurrency import AVFoundation
import Darwin
import Foundation

private final class OneShotAudioBufferProvider: @unchecked Sendable {
    private var buffer: AVAudioPCMBuffer?

    init(_ buffer: AVAudioPCMBuffer) {
        self.buffer = buffer
    }

    func next(_ outStatus: UnsafeMutablePointer<AVAudioConverterInputStatus>) -> AVAudioBuffer? {
        guard let nextBuffer = buffer else {
            outStatus.pointee = .noDataNow
            return nil
        }
        buffer = nil
        outStatus.pointee = .haveData
        return nextBuffer
    }
}

public enum AudioStreamState: String, Sendable {
    case running
    case paused
    case stopped
}

/// Real macOS audio capture + Unix domain socket BSLA binary frame streamer.
/// Supports AVAudioEngine microphone input streaming and preserves pause/resume retention.
public final class MacAudioCaptureEngine: @unchecked Sendable {
    private final class StreamSession {
        let streamId: UInt32
        let socketPath: String
        let sampleRateHz: UInt32
        let listenFd: Int32
        var clientFds: [Int32] = []
        var state: AudioStreamState = .running
        var avEngine: AVAudioEngine?
        var acceptSource: DispatchSourceRead?
        var systemRecorder: AnyObject?

        init(streamId: UInt32, socketPath: String, sampleRateHz: UInt32, listenFd: Int32) {
            self.streamId = streamId
            self.socketPath = socketPath
            self.sampleRateHz = sampleRateHz
            self.listenFd = listenFd
        }
    }

    private let lock = NSLock()
    private let ioQueue = DispatchQueue(label: "com.basil.machelper.audiostream", qos: .userInteractive)
    private var sessions: [UInt32: StreamSession] = [:]
    private var nextStreamId: UInt32 = 1

    public init() {}

    deinit {
        stopAll()
    }

    public func startStream(
        sampleRateHz: UInt32 = 16_000,
        captureMicrophone: Bool = true
    ) throws -> (streamId: UInt32, socketPath: String, microphoneActive: Bool) {
        lock.lock()
        let sid = nextStreamId
        nextStreamId += 1
        lock.unlock()

        let socketPath = "/tmp/basil_helper_audio_\(ProcessInfo.processInfo.processIdentifier)_\(sid).sock"
        let listenFd = try openUnixServerSocket(path: socketPath)

        let session = StreamSession(
            streamId: sid,
            socketPath: socketPath,
            sampleRateHz: sampleRateHz,
            listenFd: listenFd
        )

        let source = DispatchSource.makeReadSource(fileDescriptor: listenFd, queue: ioQueue)
        source.setEventHandler { [weak self, weak session] in
            guard let self, let session else { return }
            let clientFd = Darwin.accept(listenFd, nil, nil)
            if clientFd >= 0 {
                var noSigPipe: Int32 = 1
                setsockopt(clientFd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))
                self.lock.lock()
                if session.state != .stopped {
                    session.clientFds.append(clientFd)
                } else {
                    Darwin.close(clientFd)
                }
                self.lock.unlock()
            }
        }
        source.resume()
        session.acceptSource = source

        var micActive = false
        if captureMicrophone {
            micActive = startMicrophoneTap(for: session)
        }

        lock.lock()
        sessions[sid] = session
        lock.unlock()

        return (sid, socketPath, micActive)
    }

    public func pauseStream(streamId: UInt32) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let session = sessions[streamId], session.state != .stopped else { return false }
        session.state = .paused
        return true
    }

    public func resumeStream(streamId: UInt32) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        guard let session = sessions[streamId], session.state != .stopped else { return false }
        session.state = .running
        return true
    }

    public func stopStream(streamId: UInt32) -> Bool {
        lock.lock()
        guard let session = sessions.removeValue(forKey: streamId) else {
            lock.unlock()
            return false
        }
        session.state = .stopped
        let clients = session.clientFds
        session.clientFds.removeAll()
        let avEngine = session.avEngine
        session.avEngine = nil
        let acceptSource = session.acceptSource
        session.acceptSource = nil
        let systemRecorder = session.systemRecorder
        session.systemRecorder = nil
        lock.unlock()

        if #available(macOS 14.2, *), let recorder = systemRecorder as? SystemAudioRecorder {
            recorder.stop()
        }
        if let avEngine {
            avEngine.inputNode.removeTap(onBus: 0)
            avEngine.stop()
        }
        acceptSource?.cancel()
        for fd in clients {
            Darwin.close(fd)
        }
        Darwin.close(session.listenFd)
        Darwin.unlink(session.socketPath)
        return true
    }

    public func stopAll() {
        lock.lock()
        let ids = Array(sessions.keys)
        lock.unlock()
        for id in ids {
            _ = stopStream(streamId: id)
        }
    }

    /// Called when a selected-process tap stops yielding readable buffers, with the stream it belonged to.
    public var onSystemAudioFailure: (@Sendable (UInt32, String) -> Void)?

    /// Starts a system-audio tap that writes a WAV backup into `backupDirectory` and streams 16 kHz mono samples on track 1 of `streamId`.
    public func startSystemAudio(
        streamId: UInt32,
        globalOutput: Bool,
        pid: Int32?,
        processName: String?,
        backupDirectory: String
    ) throws -> (sourceName: String, backupFile: String) {
        guard #available(macOS 14.2, *) else {
            throw globalOutput ? "Global system output capture requires macOS 14.2 or later" : "Process audio tapping requires macOS 14.2 or later"
        }
        lock.lock()
        guard let session = sessions[streamId], session.state != .stopped else {
            lock.unlock()
            throw "The audio stream is not running."
        }
        let previous = session.systemRecorder as? SystemAudioRecorder
        session.systemRecorder = nil
        lock.unlock()
        previous?.stop()

        let target: SystemAudioTapTarget
        if globalOutput {
            target = .globalOutput
        } else {
            guard let pid else { throw "Tap stream description not available" }
            target = .process(pid: pid, name: processName?.isEmpty == false ? processName! : "Unknown (\(pid))")
        }
        let directory = URL(fileURLWithPath: backupDirectory, isDirectory: true)
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let tap = SystemAudioTap(target: target)
        do {
            try tap.activate()
        } catch {
            tap.invalidate()
            throw error
        }
        let fileURL = SystemAudioRecorder.backupFileURL(in: directory, baseName: target.backupBaseName)
        let recorder = SystemAudioRecorder(fileURL: fileURL, tap: tap)
        let sampleRateHz = session.sampleRateHz
        recorder.onSamples = { [weak self] samples in
            self?.writeSamples(streamId: streamId, track: 1, channels: 1, sampleRateHz: sampleRateHz, samples: samples)
        }
        recorder.onFailure = { [weak self] message in
            self?.onSystemAudioFailure?(streamId, message)
        }
        do {
            try recorder.start()
        } catch {
            tap.invalidate()
            throw error
        }
        lock.lock()
        if session.state == .stopped {
            lock.unlock()
            recorder.stop()
            throw "The audio stream is not running."
        }
        session.systemRecorder = recorder
        lock.unlock()
        return (target.sourceName, fileURL.path)
    }

    /// Stops the stream's system-audio tap and closes its backup file; the stream and its socket stay open.
    @discardableResult
    public func stopSystemAudio(streamId: UInt32) -> Bool {
        lock.lock()
        let recorder = sessions[streamId]?.systemRecorder
        sessions[streamId]?.systemRecorder = nil
        lock.unlock()
        guard #available(macOS 14.2, *), let recorder = recorder as? SystemAudioRecorder else { return false }
        recorder.stop()
        return true
    }

    public func streamState(streamId: UInt32) -> AudioStreamState? {
        lock.lock()
        defer { lock.unlock() }
        return sessions[streamId]?.state
    }

    /// Broadcast a BSLA audio frame to all connected Unix socket clients if the stream is running.
    @discardableResult
    public func writeSamples(
        streamId: UInt32,
        track: UInt8,
        channels: UInt8,
        sampleRateHz: UInt32,
        samples: [Float]
    ) -> Bool {
        lock.lock()
        guard let session = sessions[streamId], session.state == .running else {
            lock.unlock()
            return false
        }
        let clients = session.clientFds
        lock.unlock()

        guard !clients.isEmpty, !samples.isEmpty else { return true }
        let timestampUs = UInt64(Date().timeIntervalSince1970 * 1_000_000)
        let encoded = BinaryAudioFrame(
            streamId: streamId,
            track: track,
            channels: channels,
            sampleRateHz: sampleRateHz,
            captureTimestampUs: timestampUs,
            samples: samples
        ).encode()

        var deadClients: [Int32] = []
        encoded.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            for fd in clients {
                var offset = 0
                var failed = false
                while offset < encoded.count {
                    let written = Darwin.send(fd, base.advanced(by: offset), encoded.count - offset, 0)
                    if written <= 0 {
                        failed = true
                        break
                    }
                    offset += written
                }
                if failed {
                    deadClients.append(fd)
                }
            }
        }

        if !deadClients.isEmpty {
            lock.lock()
            if let session = sessions[streamId] {
                session.clientFds.removeAll { deadClients.contains($0) }
            }
            lock.unlock()
            for fd in deadClients {
                Darwin.close(fd)
            }
        }
        return true
    }

    private func startMicrophoneTap(for session: StreamSession) -> Bool {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let hwFormat = inputNode.outputFormat(forBus: 0)
        guard hwFormat.sampleRate > 0, hwFormat.channelCount > 0 else {
            return false
        }
        guard let targetFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: Double(session.sampleRateHz),
            channels: 1,
            interleaved: false
        ),
        let converter = AVAudioConverter(from: hwFormat, to: targetFormat) else {
            return false
        }

        let streamId = session.streamId
        let sampleRateHz = session.sampleRateHz
        inputNode.installTap(onBus: 0, bufferSize: 1024, format: hwFormat) { [weak self] buffer, _ in
            guard let self else { return }
            let ratio = Double(sampleRateHz) / hwFormat.sampleRate
            let outCapacity = AVAudioFrameCount(max(1, Int(ceil(Double(buffer.frameLength) * ratio)) + 16))
            guard let outBuffer = AVAudioPCMBuffer(pcmFormat: targetFormat, frameCapacity: outCapacity) else {
                return
            }
            var error: NSError?
            let provider = OneShotAudioBufferProvider(buffer)
            converter.convert(to: outBuffer, error: &error) { _, outStatus in
                provider.next(outStatus)
            }
            guard error == nil, let channelData = outBuffer.floatChannelData?[0] else { return }
            let frameCount = Int(outBuffer.frameLength)
            guard frameCount > 0 else { return }
            let samples = Array(UnsafeBufferPointer(start: channelData, count: frameCount))
            self.writeSamples(
                streamId: streamId,
                track: 0,
                channels: 1,
                sampleRateHz: sampleRateHz,
                samples: samples
            )
        }

        do {
            engine.prepare()
            try engine.start()
            session.avEngine = engine
            return true
        } catch {
            inputNode.removeTap(onBus: 0)
            return false
        }
    }

    private func openUnixServerSocket(path: String) throws -> Int32 {
        Darwin.unlink(path)
        let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "MacAudioCaptureEngine", code: Int(errno), userInfo: [
                NSLocalizedDescriptionKey: "socket() failed: errno=\(errno)"
            ])
        }

        var addr = sockaddr_un()
        addr.sun_family = sa_family_t(AF_UNIX)
        let maxPathLen = MemoryLayout.size(ofValue: addr.sun_path)
        let cPath = path.utf8CString
        guard cPath.count <= maxPathLen else {
            Darwin.close(fd)
            throw NSError(domain: "MacAudioCaptureEngine", code: 2, userInfo: [
                NSLocalizedDescriptionKey: "Socket path too long: \(path)"
            ])
        }
        withUnsafeMutableBytes(of: &addr.sun_path) { dest in
            cPath.withUnsafeBytes { src in
                dest.copyMemory(from: src)
            }
        }

        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
            }
        }
        guard bindResult == 0 else {
            let err = errno
            Darwin.close(fd)
            throw NSError(domain: "MacAudioCaptureEngine", code: Int(err), userInfo: [
                NSLocalizedDescriptionKey: "bind() failed for \(path): errno=\(err)"
            ])
        }
        _ = Darwin.chmod(path, 0o600)

        guard Darwin.listen(fd, 4) == 0 else {
            let err = errno
            Darwin.close(fd)
            Darwin.unlink(path)
            throw NSError(domain: "MacAudioCaptureEngine", code: Int(err), userInfo: [
                NSLocalizedDescriptionKey: "listen() failed: errno=\(err)"
            ])
        }
        return fd
    }
}
