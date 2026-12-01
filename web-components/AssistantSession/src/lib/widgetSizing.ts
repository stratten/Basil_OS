import { scaleWindowExtent } from '@shared/theme/textScaleExtent';
import type { AssistantSessionState } from '../state/assistantSessionReducer';
import type { WidgetPhase } from './widgetPhase';

export interface WidgetSize {
  width: number;
  height: number;
}

function baseWidgetSize(state: AssistantSessionState, phase: WidgetPhase): WidgetSize {
  if (phase === 'typedInput') return { width: 550, height: 420 };
  if (phase !== 'result') return { width: 260, height: 120 };
  if (state.isResultChromeCollapsed) return { width: 260, height: 87 };
  if (!state.shouldPersistUI) return { width: 450, height: 220 };

  return {
    width: 520,
    height: 250,
  };
}

// The base sizes are the 100% text size; above that both extents grow with the text so enlarged text keeps the room it has at 100%.
export function deriveWidgetSize(state: AssistantSessionState, phase: WidgetPhase, textScale?: number): WidgetSize {
  const base = baseWidgetSize(state, phase);
  return {
    width: scaleWindowExtent(base.width, textScale),
    height: scaleWindowExtent(base.height, textScale),
  };
}
