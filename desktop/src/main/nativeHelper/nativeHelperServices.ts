import { AudioPipeBridge } from './audioPipeBridge';
import type { LoginKeychainReadResult } from '../auth/credentialVault';
import type { NativeHelperClient } from './nativeHelperClient';

/** A Keychain read can sit behind a macOS permission prompt for as long as the person takes to answer it. */
const KEYCHAIN_PROMPT_TIMEOUT_MS = 10 * 60 * 1000;

/** Native helper calls that wait for the helper to finish starting before they are sent. */
export function createNativeHelperServices(helper: NativeHelperClient, helperStarted: () => Promise<unknown>) {
  const request = async (method: string, params: Record<string, unknown>, timeoutMs?: number): Promise<unknown> => {
    await helperStarted();
    return helper.request(method, params, timeoutMs);
  };

  const audioStream = {
    startStream: async (sampleRateHz: number, captureMicrophone: boolean) =>
      (await request('audio.startStream', { sampleRateHz, captureMicrophone })) as { streamId: number; socketPath: string; microphoneActive: boolean },
    stopStream: async (streamId: number) => {
      await request('audio.stopStream', { streamId });
    },
    connectPipe: (socketPath: string, onFrame: (frame: { track: number; samples: Float32Array }) => void, onError: (error: Error) => void) => {
      const pipe = new AudioPipeBridge();
      pipe.connect(socketPath, onFrame, onError);
      return pipe;
    },
  };

  const systemAudio = {
    ...audioStream,
    listProcesses: async () => {
      const result = (await request('audio.listProcesses', {})) as { groups?: unknown };
      return Array.isArray(result?.groups) ? (result.groups as Record<string, unknown>[]) : [];
    },
    startSystemAudio: async (params: Record<string, unknown>) => (await request('audio.startSystemAudio', params)) as { sourceName: string; backupFile: string },
    stopSystemAudio: async (streamId: number) => {
      await request('audio.stopSystemAudio', { streamId });
    },
  };

  const loginKeychain = {
    read: async (key: string) => (await request('loginKeychain.read', { key }, KEYCHAIN_PROMPT_TIMEOUT_MS)) as LoginKeychainReadResult,
    write: async (key: string, value: string) => {
      await request('loginKeychain.write', { key, value }, KEYCHAIN_PROMPT_TIMEOUT_MS);
    },
    delete: async (key: string) => {
      await request('loginKeychain.delete', { key });
    },
  };

  return { request, audioStream, systemAudio, loginKeychain };
}
