import Foundation

/// Thread-safe holder for the live WebSocket task so the audio thread can send frames without touching main-actor state. Frames are dropped before `ready`, after close, and when more than 50 frames (4 seconds) are already waiting to be sent.
final class VoiceSocketBox: @unchecked Sendable {
    private static let maximumInFlightFrames = 50
    private let lock = NSLock()
    private var task: URLSessionWebSocketTask?
    private var audioEnabled = false
    private var inFlight = 0

    func attach(_ task: URLSessionWebSocketTask?) {
        lock.lock()
        self.task = task
        if task == nil { audioEnabled = false }
        lock.unlock()
    }

    func setAudioEnabled(_ enabled: Bool) {
        lock.lock()
        audioEnabled = enabled
        lock.unlock()
    }

    func sendAudio(_ frame: Data) {
        lock.lock()
        guard audioEnabled, inFlight < Self.maximumInFlightFrames, let task else {
            lock.unlock()
            return
        }
        inFlight += 1
        lock.unlock()
        task.send(.data(frame)) { [weak self] _ in
            self?.lock.lock()
            self?.inFlight -= 1
            self?.lock.unlock()
        }
    }
}

/// One WebSocket connection to `/voice-mode/ws`. The coordinator owns the lifecycle and creates a new instance per connection attempt.
@MainActor
final class VoiceModeSession: NSObject, URLSessionWebSocketDelegate {
    enum Kind: String {
        case session
        case enrollment
    }

    let kind: Kind
    let socketBox = VoiceSocketBox()
    var onEvent: ((VoiceServerEvent) -> Void)?
    var onAudio: ((UInt32, Data) -> Void)?
    /// WebSocket close code (0 when the connection failed before a close frame) and a short detail.
    var onClose: ((Int, String) -> Void)?

    private var urlSession: URLSession?
    private var task: URLSessionWebSocketTask?
    private var receiveLoop: Task<Void, Never>?
    private(set) var closeReported = false

    init(kind: Kind) {
        self.kind = kind
        super.init()
    }

    func connect(route: VoiceOutputRoute) throws {
        guard var components = URLComponents(string: APIClient.shared.baseURL) else {
            throw URLError(.badURL)
        }
        components.scheme = "ws"
        components.path = "/voice-mode/ws"
        components.queryItems = [
            URLQueryItem(name: "client", value: "native"),
            URLQueryItem(name: "mode", value: kind.rawValue)
        ]
        guard let url = components.url else {
            throw URLError(.badURL)
        }
        let configuration = URLSessionConfiguration.default
        configuration.timeoutIntervalForRequest = 0
        configuration.timeoutIntervalForResource = 0
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        let webSocket = session.webSocketTask(with: BackendAuthorization.authorizedRequest(for: url))
        urlSession = session
        task = webSocket
        socketBox.attach(webSocket)
        webSocket.resume()
        send(.hello(route: route))
        receiveLoop = Task { [weak self] in
            await self?.receiveMessages(from: webSocket)
        }
    }

    func send(_ message: VoiceClientMessage) {
        task?.send(.string(message.encoded())) { _ in }
    }

    func setAudioEnabled(_ enabled: Bool) {
        socketBox.setAudioEnabled(enabled)
    }

    /// Asks the server to end the session, then waits up to 1.5 seconds for the close to arrive before canceling the socket.
    func finish() async {
        guard task != nil, !closeReported else {
            close()
            return
        }
        socketBox.setAudioEnabled(false)
        send(.stop)
        for _ in 0..<15 {
            if closeReported { break }
            try? await Task.sleep(nanoseconds: 100_000_000)
        }
        close()
    }

    /// Cancels the socket without reporting a close to the coordinator.
    func close() {
        closeReported = true
        socketBox.attach(nil)
        receiveLoop?.cancel()
        receiveLoop = nil
        task?.cancel(with: .normalClosure, reason: nil)
        task = nil
        urlSession?.invalidateAndCancel()
        urlSession = nil
    }

    private func receiveMessages(from webSocket: URLSessionWebSocketTask) async {
        while !Task.isCancelled {
            do {
                let message = try await webSocket.receive()
                switch message {
                case .string(let text):
                    if let event = VoiceServerEvent.decode(text) {
                        onEvent?(event)
                    }
                case .data(let data):
                    if let frame = VoiceAudioFraming.parseServerFrame(data) {
                        onAudio?(frame.speechID, frame.pcm)
                    }
                @unknown default:
                    break
                }
            } catch {
                reportClose(code: webSocket.closeCode.rawValue, detail: error.localizedDescription)
                return
            }
        }
    }

    private func reportClose(code: Int, detail: String) {
        guard !closeReported else { return }
        closeReported = true
        socketBox.attach(nil)
        onClose?(code, detail)
    }

    nonisolated func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        let code = closeCode.rawValue
        let detail = reason.flatMap { String(data: $0, encoding: .utf8) } ?? ""
        let identifier = webSocketTask.taskIdentifier
        Task { @MainActor in
            guard self.task?.taskIdentifier == identifier else { return }
            self.reportClose(code: code, detail: detail)
        }
    }
}
