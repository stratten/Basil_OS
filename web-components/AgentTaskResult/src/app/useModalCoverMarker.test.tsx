// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MODAL_COVER_ATTRIBUTE, useModalCoverMarker } from './useModalCoverMarker';

interface HostProps {
  checklistOpen?: boolean;
  approvalPhase?: string;
  docked?: boolean;
  dialog?: boolean;
}

function Host({ checklistOpen = false, approvalPhase, docked = false, dialog = false }: HostProps) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useModalCoverMarker(host);
  return (
    <div className="content-area" ref={setHost}>
      <div className="result-content-shell"><div className="overlay-backdrop" /></div>
      <div className="checklist-window-region" hidden={!checklistOpen}>{checklistOpen && <div className="overlay-backdrop" />}</div>
      {approvalPhase && (
        <div className="approval-presence-region" data-presence-phase={approvalPhase}>
          <div className={docked ? 'overlay-backdrop overlay-backdrop--docked' : 'overlay-backdrop'} />
        </div>
      )}
      {dialog && <div className="basil-modal-backdrop" />}
    </div>
  );
}

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function show(props: HostProps): Promise<boolean> {
  await act(async () => {
    root.render(<Host {...props} />);
  });
  await act(async () => {
    await Promise.resolve();
  });
  return (container.querySelector('.content-area') as HTMLElement).hasAttribute(MODAL_COVER_ATTRIBUTE);
}

describe('useModalCoverMarker', () => {
  it('marks the host only while the checklist covers it, not for a backdrop inside the thread', async () => {
    expect(await show({})).toBe(false);
    expect(await show({ checklistOpen: true })).toBe(true);
    expect(await show({})).toBe(false);
  });

  it('follows an approval as it enters and exits, and ignores the docked strip', async () => {
    expect(await show({ approvalPhase: 'entered' })).toBe(true);
    expect(await show({ approvalPhase: 'exiting' })).toBe(false);
    expect(await show({ approvalPhase: 'entered', docked: true })).toBe(false);
  });

  it('follows a dialog portaled straight into the host and clears the mark on unmount', async () => {
    expect(await show({ dialog: true })).toBe(true);
    expect(await show({})).toBe(false);
    expect(await show({ dialog: true })).toBe(true);
    const host = container.querySelector('.content-area') as HTMLElement;
    act(() => root.unmount());
    root = createRoot(container);
    expect(host.hasAttribute(MODAL_COVER_ATTRIBUTE)).toBe(false);
  });
});
