import { describe, expect, it } from 'vitest';
import { guideHotkeysPayload } from './powerUserGuideHost';

describe('guideHotkeysPayload', () => {
  it('maps the four saved bindings to the guide ids with their display strings', () => {
    expect(
      guideHotkeysPayload({
        transcribe_audio: { key: 'space', enabled: true, modifiers: ['option'] },
        assistant_session: { key: 'd', enabled: false, modifiers: ['command', 'shift'] },
        agent_task: { key: 'space', enabled: true, modifiers: [], is_double_press: true, double_press_key: 'command' },
        unrelated: { key: 'x', enabled: true, modifiers: [] },
      }),
    ).toEqual({
      transcription: { display: '⌥␣', enabled: true, isDoublePress: false },
      assistantSession: { display: '⌘⇧D', enabled: false, isDoublePress: false },
      agentTask: { display: '⌘⌘', enabled: true, isDoublePress: true, doublePressKey: 'command' },
    });
  });

  it('skips bindings Swift could not decode and reports a missing response', () => {
    expect(guideHotkeysPayload({ conversation_toggle: { key: 'c', modifiers: ['option'] } })).toEqual({});
    expect(guideHotkeysPayload(undefined)).toBeNull();
  });
});
