// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExecutionApprovalRequest } from '../../types';
import type { ApprovalPresentation } from '../../app/display/approvalPresentationPreference';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock('../../services/api', () => ({
  submitApprovalDecision: vi.fn(),
  submitBrowserSensitiveFillApproval: vi.fn(),
  submitProviderPermissionDecision: vi.fn(),
  submitSettingsChangeApproval: vi.fn(),
  submitCommandInput: vi.fn(),
}));

vi.mock('../../store/agentStore', () => ({
  agentStore: {
    hideApproval: vi.fn(),
    removeApproval: vi.fn(),
    updateStatus: vi.fn(),
    updateProgressStep: vi.fn(),
    setError: vi.fn(),
    getActiveFollowUpId: vi.fn(),
  },
}));

let ApprovalSetOverlay: typeof import('./ApprovalSetOverlay').default;

beforeAll(async () => {
  ApprovalSetOverlay = (await import('./ApprovalSetOverlay')).default;
});

const shellApproval: ExecutionApprovalRequest = {
  approval_id: 'approval-shell',
  agent_task_id: 'task-1',
  command: 'ls -la',
  reason: 'Command not in whitelist',
  risk_level: 'low',
  execution_type: 'shell',
};
const secondApproval: ExecutionApprovalRequest = { ...shellApproval, approval_id: 'approval-shell-2', command: 'mdfind Calls_Meetings' };
const inputApproval: ExecutionApprovalRequest = {
  ...shellApproval,
  approval_id: 'approval-input',
  execution_type: 'command_input',
  command: 'ssh host',
  command_input: { request_id: 'req-1', agent_task_id: 'task-1', prompt: 'Password?', secret: true },
} as ExecutionApprovalRequest;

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

function render(
  approvals: ExecutionApprovalRequest[],
  presentation: ApprovalPresentation | undefined,
  onChangePresentation?: (value: ApprovalPresentation) => void,
  onStopTask?: () => void,
) {
  act(() => {
    root.render(
      <ApprovalSetOverlay
        agentTaskId="task-1"
        approvals={approvals}
        rememberChoice={false}
        onStopTask={onStopTask}
        presentation={presentation}
        onChangePresentation={onChangePresentation}
      />,
    );
  });
}

function labels(): Array<string | null> {
  return Array.from(container.querySelectorAll('.decision-btn')).map(candidate => candidate.textContent);
}

function click(label: string) {
  const match = Array.from(container.querySelectorAll('button')).find(candidate => candidate.textContent === label);
  if (!match) throw new Error(`No button labeled ${label}`);
  act(() => match.click());
}

describe('a single approval embedded in the task', () => {
  it('is a card in the page: no backdrop, no claim on the window size, and no work-review button, because the work is in the page', () => {
    render([shellApproval], 'inline', vi.fn(), vi.fn());

    expect(container.querySelector('.overlay-backdrop')).toBeNull();
    expect(container.querySelector('[data-agent-desk-interactive-overlay]')).toBeNull();
    expect(container.querySelector('[data-preferred-content-width]')).toBeNull();
    expect(container.querySelector('.approval-inline .overlay-card.approval-card.approval-card--inline')).not.toBeNull();
    expect(labels()).toEqual(['Show as a popup', 'Stop task', 'Deny', 'Approve']);
  });

  it('asks to be shown as a popup', () => {
    const onChange = vi.fn();
    render([shellApproval], 'inline', onChange);

    click('Show as a popup');

    expect(onChange).toHaveBeenCalledWith('popup');
  });

  it('draws the move button first and leading when nothing else leads', () => {
    render([shellApproval], 'inline', vi.fn());

    expect(labels()).toEqual(['Show as a popup', 'Deny', 'Approve']);
    expect(container.querySelector('.decision-btn--lead')?.textContent).toBe('Show as a popup');
  });
});

describe('a single approval in the popup', () => {
  it('stays the popup it always was, with the work-review button, and offers to move into the task', () => {
    const onChange = vi.fn();
    render([shellApproval], 'popup', onChange, vi.fn());

    expect(container.querySelector('.overlay-backdrop')).not.toBeNull();
    expect(container.querySelector('[data-agent-desk-interactive-overlay="true"]')).not.toBeNull();
    expect(container.querySelector('[data-preferred-content-width="640"]')).not.toBeNull();
    expect(labels()).toEqual(['Show in the task', 'See work so far', 'Stop task', 'Deny', 'Approve']);

    click('Show in the task');
    expect(onChange).toHaveBeenCalledWith('inline');
  });

  it('is a popup when no presentation is given, and draws no move button without a handler', () => {
    render([shellApproval], undefined, undefined, vi.fn());

    expect(container.querySelector('.overlay-backdrop')).not.toBeNull();
    expect(labels()).toEqual(['See work so far', 'Stop task', 'Deny', 'Approve']);
  });
});

describe('a stack of approvals embedded in the task', () => {
  it('is one card that grows with its content, with no frame, scroller or backdrop of its own', () => {
    render([shellApproval, secondApproval], 'inline', vi.fn(), vi.fn());

    expect(container.querySelector('.overlay-backdrop')).toBeNull();
    expect(container.querySelector('.approval-set-frame')).toBeNull();
    expect(container.querySelector('.approval-set-scroller')).toBeNull();
    expect(container.querySelector('[data-agent-desk-interactive-overlay]')).toBeNull();
    expect(container.querySelector('.overlay-card.approval-inline-set')).not.toBeNull();
    expect(container.querySelectorAll('.approval-inline-set__list .approval-set-card')).toHaveLength(2);
    expect(container.querySelector('.overlay-title')?.textContent).toBe('2 Command Approvals Required');
  });

  it('puts the shared row under the last approval, with the move button and Stop task', () => {
    const onChange = vi.fn();
    render([shellApproval, secondApproval], 'inline', onChange, vi.fn());

    const footer = container.querySelector('.approval-set-footer');
    expect(Array.from(footer?.querySelectorAll('.decision-btn') ?? []).map(candidate => candidate.textContent)).toEqual(['Show as a popup', 'Stop task']);
    click('Show as a popup');
    expect(onChange).toHaveBeenCalledWith('popup');
  });

  it('leads with the move button when the task cannot be stopped from here', () => {
    render([shellApproval, secondApproval], 'inline', vi.fn());

    const footer = container.querySelector('.approval-set-footer');
    expect(Array.from(footer?.querySelectorAll('.decision-btn') ?? []).map(candidate => candidate.textContent)).toEqual(['Show as a popup']);
    expect(footer?.querySelector('.decision-btn--lead')?.textContent).toBe('Show as a popup');
  });

  it('keeps a command-input request in the stack as a card, with the same title as before', () => {
    render([shellApproval, inputApproval], 'inline', vi.fn());

    expect(container.querySelector('.overlay-title')?.textContent).toBe('2 Requests Need Your Response');
    expect(container.querySelectorAll('.approval-inline-set__list .approval-set-card')).toHaveLength(2);
  });
});

describe('a stack of approvals in the popup', () => {
  it('keeps its frame, scroller and backdrop, and offers to move into the task from the shared row', () => {
    const onChange = vi.fn();
    render([shellApproval, secondApproval], 'popup', onChange, vi.fn());

    expect(container.querySelector('.overlay-backdrop .approval-set-frame .approval-set-scroller')).not.toBeNull();
    expect(container.querySelector('.approval-inline-set')).toBeNull();
    const footer = container.querySelector('.approval-set-footer');
    expect(Array.from(footer?.querySelectorAll('.decision-btn') ?? []).map(candidate => candidate.textContent)).toEqual(['Show in the task', 'See work so far', 'Stop task']);
    click('Show in the task');
    expect(onChange).toHaveBeenCalledWith('inline');
  });
});

describe('a command-input request on its own', () => {
  it('embedded in the task is a card in the page with a button back to the popup', () => {
    const onChange = vi.fn();
    render([inputApproval], 'inline', onChange);

    expect(container.querySelector('.overlay-backdrop')).toBeNull();
    expect(container.querySelector('[data-agent-desk-interactive-overlay]')).toBeNull();
    expect(container.querySelector('form.approval-card--inline')).not.toBeNull();
    click('Show as a popup');
    expect(onChange).toHaveBeenCalledWith('popup');
  });

  it('in the popup keeps its backdrop and its own width cap, and offers to move into the task', () => {
    const onChange = vi.fn();
    render([inputApproval], 'popup', onChange);

    expect(container.querySelector('.overlay-backdrop')).not.toBeNull();
    expect(container.querySelector('form[data-agent-desk-interactive-overlay="true"]')).not.toBeNull();
    click('Show in the task');
    expect(onChange).toHaveBeenCalledWith('inline');
  });
});
