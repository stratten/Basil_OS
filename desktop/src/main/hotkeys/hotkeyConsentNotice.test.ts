import { describe, expect, it } from 'vitest';
import { HotkeyConsentNotice, type ConsentNoticeSurface } from './hotkeyConsentNotice';

function surface(supported = true) {
  const shown: { title: string; body: string; closed: boolean }[] = [];
  const fake: ConsentNoticeSurface = {
    isSupported: () => supported,
    show: (title, body) => {
      const entry = { title, body, closed: false };
      shown.push(entry);
      return { close: () => void (entry.closed = true) };
    },
  };
  return { fake, shown };
}

describe('HotkeyConsentNotice', () => {
  it('shows a notice naming the shortcuts and takes it down when the desktop answers', () => {
    const { fake, shown } = surface();
    const notice = new HotkeyConsentNotice(fake);
    notice.handlePending(['agent_task', 'cancel_recording']);
    expect(shown).toHaveLength(1);
    expect(shown[0]?.body).toContain('Basil: agent task, Basil: cancel recording');
    expect(shown[0]?.closed).toBe(false);
    notice.handleResolved();
    expect(shown[0]?.closed).toBe(true);
  });

  it('replaces a showing notice instead of stacking a second one', () => {
    const { fake, shown } = surface();
    const notice = new HotkeyConsentNotice(fake);
    notice.handlePending(['agent_task']);
    notice.handlePending(['agent_task']);
    expect(shown).toHaveLength(2);
    expect(shown[0]?.closed).toBe(true);
    expect(shown[1]?.closed).toBe(false);
  });

  it('ignores a resolution when nothing is showing', () => {
    const { fake, shown } = surface();
    new HotkeyConsentNotice(fake).handleResolved();
    expect(shown).toHaveLength(0);
  });

  it('logs instead of failing when notifications are not available', () => {
    const { fake, shown } = surface(false);
    const logged: string[] = [];
    new HotkeyConsentNotice(fake, (message) => logged.push(message)).handlePending(['agent_task']);
    expect(shown).toHaveLength(0);
    expect(logged).toHaveLength(1);
  });

  it('still shows a notice when the list of shortcuts is empty', () => {
    const { fake, shown } = surface();
    new HotkeyConsentNotice(fake).handlePending([]);
    expect(shown[0]?.body).not.toContain('()');
  });
});
