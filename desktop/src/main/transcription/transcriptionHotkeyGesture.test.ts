import { describe, expect, it } from 'vitest';
import { TranscriptionHotkeyGesture } from './transcriptionHotkeyGesture';

describe('TranscriptionHotkeyGesture', () => {
  it('maps a press to the action for each recording state', () => {
    const gesture = new TranscriptionHotkeyGesture();
    expect(gesture.acceptPress('idle').kind).toBe('start');
    expect(gesture.acceptPress('failed').kind).toBe('start');
    expect(gesture.acceptPress('starting')).toEqual({ kind: 'cancelStartup' });
    expect(gesture.acceptPress('recording')).toEqual({ kind: 'stopRecording' });
    expect(gesture.acceptPress('processing')).toEqual({ kind: 'none' });
  });

  it('stops on a long release only for the press that started recording', () => {
    const gesture = new TranscriptionHotkeyGesture();
    gesture.acceptPress('idle');
    expect(gesture.release(800, 500, true, 'recording')).toEqual({ kind: 'stopRecording' });
    expect(gesture.release(800, 500, true, 'recording')).toEqual({ kind: 'none' });
  });

  it('ignores a short release, or any release when push-to-talk is off', () => {
    const gesture = new TranscriptionHotkeyGesture();
    gesture.acceptPress('idle');
    expect(gesture.release(100, 500, true, 'recording')).toEqual({ kind: 'none' });
    gesture.acceptPress('idle');
    expect(gesture.release(900, 500, false, 'recording')).toEqual({ kind: 'none' });
  });

  it('defers the stop when the key comes up before the microphone has started', () => {
    const gesture = new TranscriptionHotkeyGesture();
    const press = gesture.acceptPress('idle');
    if (press.kind !== 'start') throw new Error('expected start');
    const release = gesture.release(700, 500, true, 'starting');
    expect(release).toEqual({ kind: 'deferStop', gestureId: press.gestureId });
    expect(gesture.consumeDeferredStop(press.gestureId + 1)).toBe(false);
    expect(gesture.consumeDeferredStop(press.gestureId)).toBe(true);
    expect(gesture.consumeDeferredStop(press.gestureId)).toBe(false);
  });

  it('forgets the gesture on reset', () => {
    const gesture = new TranscriptionHotkeyGesture();
    gesture.acceptPress('idle');
    gesture.reset();
    expect(gesture.release(900, 500, true, 'recording')).toEqual({ kind: 'none' });
  });
});
