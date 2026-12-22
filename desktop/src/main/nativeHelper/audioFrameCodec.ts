export const AUDIO_FRAME_MAGIC = 0x414c5342; // "BSLA" little-endian
export const AUDIO_FRAME_HEADER_BYTES = 24;

export type AudioTrackKind = 0 | 1 | 2 | 3;

export interface BinaryAudioFrame {
  streamId: number;
  track: AudioTrackKind;
  channels: number;
  sampleRateHz: number;
  captureTimestampUs: bigint;
  samples: Float32Array;
}

export function encodeAudioFrame(frame: BinaryAudioFrame): Buffer {
  const payloadBytes = frame.samples.byteLength;
  const buf = Buffer.allocUnsafe(AUDIO_FRAME_HEADER_BYTES + payloadBytes);
  buf.writeUInt32LE(AUDIO_FRAME_MAGIC, 0);
  buf.writeUInt32LE(frame.streamId >>> 0, 4);
  buf.writeUInt8(frame.track & 0xff, 8);
  buf.writeUInt8(frame.channels & 0xff, 9);
  buf.writeUInt16LE(Math.round(frame.sampleRateHz / 100) & 0xffff, 10);
  buf.writeBigUInt64LE(frame.captureTimestampUs, 12);
  buf.writeUInt32LE(payloadBytes >>> 0, 20);
  Buffer.from(
    frame.samples.buffer,
    frame.samples.byteOffset,
    frame.samples.byteLength,
  ).copy(buf, AUDIO_FRAME_HEADER_BYTES);
  return buf;
}

export function decodeAudioFrame(buf: Buffer): BinaryAudioFrame {
  if (buf.byteLength < AUDIO_FRAME_HEADER_BYTES) {
    throw new Error(`Audio frame too short (${buf.byteLength} bytes).`);
  }
  const magic = buf.readUInt32LE(0);
  if (magic !== AUDIO_FRAME_MAGIC) {
    throw new Error(`Invalid audio frame magic: 0x${magic.toString(16)}`);
  }
  const streamId = buf.readUInt32LE(4);
  const track = buf.readUInt8(8) as AudioTrackKind;
  const channels = buf.readUInt8(9);
  const sampleRateHz = buf.readUInt16LE(10) * 100;
  const captureTimestampUs = buf.readBigUInt64LE(12);
  const payloadBytes = buf.readUInt32LE(20);
  if (payloadBytes % 4 !== 0) {
    throw new Error(`Audio frame payload byte length (${payloadBytes}) is not a multiple of 4.`);
  }
  if (buf.byteLength < AUDIO_FRAME_HEADER_BYTES + payloadBytes) {
    throw new Error(`Audio frame truncated: expected ${AUDIO_FRAME_HEADER_BYTES + payloadBytes}, got ${buf.byteLength}.`);
  }
  const copy = new Uint8Array(payloadBytes);
  buf.copy(copy, 0, AUDIO_FRAME_HEADER_BYTES, AUDIO_FRAME_HEADER_BYTES + payloadBytes);
  const samples = new Float32Array(copy.buffer);
  return { streamId, track, channels, sampleRateHz, captureTimestampUs, samples };
}
