import { describe, expect, it, vi } from 'vitest';
import { currentThermalState, onThermalStateChange, setThermalState, thermalStateName } from './systemThermalState';

describe('systemThermalState', () => {
  it('names states as the meeting surfaces expect', () => {
    expect(thermalStateName('serious')).toBe('serious');
    expect(thermalStateName('unknown')).toBe('nominal');
    expect(thermalStateName(undefined)).toBe('nominal');
  });

  it('notifies only when the state really changes', () => {
    const listener = vi.fn();
    const unsubscribe = onThermalStateChange(listener);
    setThermalState('fair');
    setThermalState('fair');
    expect(currentThermalState()).toBe('fair');
    setThermalState('unknown');
    expect(currentThermalState()).toBe('nominal');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    setThermalState('critical');
    expect(listener).toHaveBeenCalledTimes(2);
    setThermalState('nominal');
  });
});
