import net from 'node:net';
import {
  AUDIO_FRAME_HEADER_BYTES,
  BinaryAudioFrame,
  decodeAudioFrame,
} from './audioFrameCodec';

/**
 * Pure incremental binary frame accumulator for the 24-byte "BSLA" + Float32 PCM protocol.
 * Handles arbitrary TCP/Unix-socket/Named-Pipe chunk boundaries without dropping samples.
 */
export class AudioFrameStreamParser {
  private buffer: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): BinaryAudioFrame[] {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    const frames: BinaryAudioFrame[] = [];

    while (this.buffer.length >= AUDIO_FRAME_HEADER_BYTES) {
      const payloadBytes = this.buffer.readUInt32LE(20);
      const totalBytes = AUDIO_FRAME_HEADER_BYTES + payloadBytes;
      if (this.buffer.length < totalBytes) {
        break;
      }
      const frameSlice = this.buffer.subarray(0, totalBytes);
      frames.push(decodeAudioFrame(frameSlice));
      this.buffer = this.buffer.subarray(totalBytes);
    }

    return frames;
  }

  reset(): void {
    this.buffer = Buffer.alloc(0);
  }
}

/**
 * Connects to a native helper's Unix domain socket (macOS/Linux) or Named Pipe (Windows)
 * and streams decoded BSLA PCM audio frames to the consumer callback.
 */
export class AudioPipeBridge {
  private socket: net.Socket | null = null;
  private readonly parser = new AudioFrameStreamParser();

  connect(
    endpointPath: string,
    onFrame: (frame: BinaryAudioFrame) => void,
    onError?: (err: Error) => void,
  ): void {
    this.disconnect();
    this.parser.reset();
    const sock = net.createConnection({ path: endpointPath });
    this.socket = sock;
    sock.on('data', (chunk: Buffer) => {
      try {
        for (const frame of this.parser.push(chunk)) {
          onFrame(frame);
        }
      } catch (err) {
        onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });
    sock.on('error', (err) => onError?.(err));
    sock.on('close', () => {
      if (this.socket === sock) {
        this.socket = null;
        onError?.(new Error('The audio stream closed.'));
      }
    });
  }

  disconnect(): void {
    if (this.socket) {
      this.socket.destroy();
      this.socket = null;
    }
    this.parser.reset();
  }
}
