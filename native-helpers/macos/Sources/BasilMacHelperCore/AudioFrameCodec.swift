import Foundation

public struct BinaryAudioFrame: Equatable, Sendable {
    public static let magic: UInt32 = 0x414C5342 // "BSLA" little-endian
    public static let headerBytes = 24

    public let streamId: UInt32
    public let track: UInt8
    public let channels: UInt8
    public let sampleRateHz: UInt32
    public let captureTimestampUs: UInt64
    public let samples: [Float]

    public init(
        streamId: UInt32,
        track: UInt8,
        channels: UInt8,
        sampleRateHz: UInt32,
        captureTimestampUs: UInt64,
        samples: [Float]
    ) {
        self.streamId = streamId
        self.track = track
        self.channels = channels
        self.sampleRateHz = sampleRateHz
        self.captureTimestampUs = captureTimestampUs
        self.samples = samples
    }

    public func encode() -> Data {
        let payloadBytes = UInt32(samples.count * MemoryLayout<Float>.size)
        var data = Data(capacity: Self.headerBytes + Int(payloadBytes))
        appendLE(&data, Self.magic)
        appendLE(&data, streamId)
        data.append(track)
        data.append(channels)
        appendLE(&data, UInt16(sampleRateHz / 100))
        appendLE(&data, captureTimestampUs)
        appendLE(&data, payloadBytes)
        for sample in samples {
            appendLE(&data, sample.bitPattern)
        }
        return data
    }

    public static func decode(_ data: Data) throws -> BinaryAudioFrame {
        guard data.count >= Self.headerBytes else {
            throw NSError(domain: "BasilAudioFrame", code: 1, userInfo: [NSLocalizedDescriptionKey: "Frame too short"])
        }
        let magic = readLE(UInt32.self, from: data, offset: 0)
        guard magic == Self.magic else {
            throw NSError(domain: "BasilAudioFrame", code: 2, userInfo: [NSLocalizedDescriptionKey: "Bad magic"])
        }
        let streamId = readLE(UInt32.self, from: data, offset: 4)
        let track = data[data.startIndex + 8]
        let channels = data[data.startIndex + 9]
        let sampleRateHz = UInt32(readLE(UInt16.self, from: data, offset: 10)) * 100
        let captureTimestampUs = readLE(UInt64.self, from: data, offset: 12)
        let payloadBytes = Int(readLE(UInt32.self, from: data, offset: 20))
        guard payloadBytes % 4 == 0, data.count >= Self.headerBytes + payloadBytes else {
            throw NSError(domain: "BasilAudioFrame", code: 3, userInfo: [NSLocalizedDescriptionKey: "Truncated payload"])
        }
        var samples: [Float] = []
        samples.reserveCapacity(payloadBytes / 4)
        var cursor = Self.headerBytes
        while cursor < Self.headerBytes + payloadBytes {
            let bits = readLE(UInt32.self, from: data, offset: cursor)
            samples.append(Float(bitPattern: bits))
            cursor += 4
        }
        return BinaryAudioFrame(
            streamId: streamId,
            track: track,
            channels: channels,
            sampleRateHz: sampleRateHz,
            captureTimestampUs: captureTimestampUs,
            samples: samples
        )
    }

    private func appendLE<T: FixedWidthInteger>(_ data: inout Data, _ value: T) {
        var le = value.littleEndian
        withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
    }

    private static func readLE<T: FixedWidthInteger>(_ type: T.Type, from data: Data, offset: Int) -> T {
        var value: T = 0
        let range = (data.startIndex + offset)..<(data.startIndex + offset + MemoryLayout<T>.size)
        _ = withUnsafeMutableBytes(of: &value) { dest in
            data.copyBytes(to: dest, from: range)
        }
        return T(littleEndian: value)
    }
}
