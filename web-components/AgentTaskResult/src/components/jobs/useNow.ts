import { useEffect, useState } from 'react';

/** The current time in milliseconds, refreshed every second while `active`, so the clock of a running background job keeps moving. It stays put while nothing is running. */
export function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return undefined;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}
