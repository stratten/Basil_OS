import { useCallback, useState } from 'react';

const STORAGE_KEY = 'basil.pensieve.askBeforeDelegating';

function readStored(): boolean {
  try {
    // Off only when the user turned it off; any other state, including no value, keeps the safer default.
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

/** Whether the assistant must offer an agent instead of starting one. On by default and remembered across sessions. */
export function useAskBeforeDelegating(): [boolean, (next: boolean) => void] {
  const [value, setValue] = useState<boolean>(readStored);
  const update = useCallback((next: boolean) => {
    setValue(next);
    try {
      localStorage.setItem(STORAGE_KEY, next ? '1' : '0');
    } catch {
      // Storage can be unavailable in private contexts; the choice then lasts for this session only.
    }
  }, []);
  return [value, update];
}
