import AVFoundation
import Foundation

/// One `AVAudioPlayer` for a recorded file, as `TranscriptionHistoryViewModel` uses; starting a new file stops the old one.
public final class FilePlaybackPlayer: NSObject, AVAudioPlayerDelegate, @unchecked Sendable {
    public typealias Emitter = @Sendable (_ method: String, _ params: [String: Any]) -> Void

    private let lock = NSLock()
    private var player: AVAudioPlayer?
    private var playbackId: String?
    private let emit: Emitter

    public init(emit: @escaping Emitter) {
        self.emit = emit
    }

    /// Keeps a seek target inside the audio: NaN, infinity, and negatives become the start, and anything past the end becomes the end.
    public static func clampedSeekTarget(_ seconds: TimeInterval, duration: TimeInterval) -> TimeInterval {
        guard seconds.isFinite, duration.isFinite, duration > 0 else { return 0 }
        return min(max(seconds, 0), duration)
    }

    public func start(playbackId: String, path: String) throws -> TimeInterval {
        stop()
        let newPlayer = try AVAudioPlayer(contentsOf: URL(fileURLWithPath: path))
        newPlayer.delegate = self
        newPlayer.prepareToPlay()
        guard newPlayer.play() else {
            throw NSError(domain: "FilePlaybackPlayer", code: 1, userInfo: [NSLocalizedDescriptionKey: "Failed to play audio."])
        }
        lock.lock()
        player = newPlayer
        self.playbackId = playbackId
        lock.unlock()
        return newPlayer.duration
    }

    public func stop() {
        lock.lock()
        let current = player
        player = nil
        playbackId = nil
        lock.unlock()
        current?.stop()
    }

    public func seek(toSeconds seconds: TimeInterval) {
        lock.lock()
        defer { lock.unlock() }
        guard let player else { return }
        player.currentTime = Self.clampedSeekTarget(seconds, duration: player.duration)
    }

    public func status() -> [String: Any] {
        lock.lock()
        defer { lock.unlock() }
        guard let player, let playbackId else { return ["playing": false] }
        return [
            "playing": player.isPlaying,
            "playbackId": playbackId,
            "positionSeconds": Self.clampedSeekTarget(player.currentTime, duration: player.duration),
            "durationSeconds": player.duration,
        ]
    }

    public func audioPlayerDidFinishPlaying(_ finished: AVAudioPlayer, successfully flag: Bool) {
        lock.lock()
        guard finished === player, let id = playbackId else {
            lock.unlock()
            return
        }
        player = nil
        playbackId = nil
        lock.unlock()
        emit("playback.finished", ["playbackId": id])
    }
}
