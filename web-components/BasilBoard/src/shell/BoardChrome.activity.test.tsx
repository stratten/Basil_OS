import { fireEvent, render, screen } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardActivity } from '../activity/types';
import type { BasilBoardTab } from '../contracts';
import BoardChrome from './BoardChrome';

const bubbleProps = vi.hoisted(() => ({ last: undefined as Record<string, unknown> | undefined }));

vi.mock('@shared/bubble/AnimatedBubble', () => ({
  default: (props: Record<string, unknown>) => {
    bubbleProps.last = props;
    return <div data-testid="animated-bubble" />;
  },
}));

const bridgeMocks = vi.hoisted(() => ({
  detachBasilBoardTab: vi.fn(),
  openNativeBasilBoardTabWindow: vi.fn(),
  reportBoardChromeGeometry: vi.fn(),
  requestWindowClose: vi.fn(),
  requestWindowCollapse: vi.fn(),
  requestWindowExpand: vi.fn(),
  requestWindowMinimize: vi.fn(),
  requestWindowPinned: vi.fn(),
}));

vi.mock('../services/bridge', () => bridgeMocks);

const shellCss = readFileSync('src/styles/shell.css', 'utf8');

const tab = (id: string, title: string, position: number): BasilBoardTab => ({
  id,
  title,
  icon_key: id,
  position,
  tab_kind: id === 'home' ? 'home' : 'capability',
  status: 'active',
  configuration: {},
});
const tabs = [tab('home', 'Home', 0), tab('chats', 'Chats', 1), tab('agent_tasks', 'Agents', 2), tab('meetings', 'Notetaker', 3), tab('todos', 'To-Dos', 4)];

function renderChrome(props: Partial<React.ComponentProps<typeof BoardChrome>> = {}) {
  return render(
    <BoardChrome tabs={tabs} activeTabId="home" onSelectTab={() => {}} {...props}>
      <div>Content</div>
    </BoardChrome>,
  );
}

const activity = (header: BoardActivity['header'], capabilities: BoardActivity['capabilities'] = {}): BoardActivity => ({ header, capabilities });

describe('BoardChrome header bubble', () => {
  beforeEach(() => {
    bubbleProps.last = undefined;
  });

  it('is ready green with nothing going on', () => {
    renderChrome();

    expect(bubbleProps.last).toMatchObject({ mode: 'ambient', baseColor: 'var(--ready-base)', accentDeepen: 0 });
  });

  it.each([
    ['recording', { mode: 'audioResponsive', baseColor: 'var(--recording-base)' }],
    ['attention', { mode: 'processing', baseColor: 'var(--warning-base)', accentColor: '#FFFFFF', accentDeepen: 0.55 }],
    ['processing', { mode: 'processing', baseColor: 'var(--processing-base)' }],
    ['paused', { mode: 'ambient', baseColor: 'var(--text-tertiary)' }],
  ] as const)('draws %s from the activity it is given', (kind, expected) => {
    renderChrome({ activity: activity(kind) });

    expect(bubbleProps.last).toMatchObject(expected);
  });
});

describe('BoardChrome rail activity', () => {
  it('draws an orb only on the items that are doing something, named for a screen reader', () => {
    const { container } = renderChrome({
      activity: activity('recording', { meetings: 'recording', agent_tasks: 'attention', todos: 'paused' }),
    });

    expect(screen.getByRole('status', { name: 'Notetaker: recording' }).className).toContain('basil-board-tab-activity--recording');
    expect(screen.getByRole('status', { name: 'Agents: needs your input' }).className).toContain('basil-board-tab-activity--attention');
    expect(screen.getByRole('status', { name: 'To-Dos: paused' }).className).toContain('basil-board-tab-activity--paused');
    expect(container.querySelectorAll('.basil-board-tab-activity')).toHaveLength(3);
    expect(screen.queryByRole('status', { name: /Chats:/ })).toBeNull();
  });

  it('keeps each tab button named for its title and keeps the orb beside it, not inside it', () => {
    renderChrome({ activity: activity('processing', { chats: 'processing' }) });

    const chats = screen.getByRole('button', { name: 'Chats' });
    const orb = screen.getByRole('status', { name: 'Chats: working' });
    expect(chats.contains(orb)).toBe(false);
    expect(chats.parentElement?.contains(orb)).toBe(true);
  });

  it('draws no orb for Home even if it is handed one', () => {
    const { container } = renderChrome({ activity: activity('recording', { home: 'recording' } as never) });

    expect(container.querySelector('.basil-board-tab-activity')).toBeNull();
  });
});

describe('BoardChrome rail detach button', () => {
  beforeEach(() => {
    bridgeMocks.detachBasilBoardTab.mockReset();
    bridgeMocks.openNativeBasilBoardTabWindow.mockReset();
  });

  const behaviors = { home: 'none', chats: 'useNativeWindow', agent_tasks: 'useNativeWindow', meetings: 'useNativeWindow', todos: 'useBoardWindow' } as const;

  it('offers one only on tabs that can open in their own window', () => {
    renderChrome({ tabDetachBehaviors: behaviors });

    expect(screen.queryByRole('button', { name: 'Open Home in a separate window' })).toBeNull();
    for (const title of ['Chats', 'Agents', 'Notetaker', 'To-Dos']) {
      expect(screen.getByRole('button', { name: `Open ${title} in a separate window` })).toBeTruthy();
    }
  });

  it('opens a native-window tab through the native opener and a Board-window tab through the Board window, and leaves the active tab alone', () => {
    const onSelectTab = vi.fn();
    renderChrome({ tabDetachBehaviors: behaviors, onSelectTab });

    fireEvent.click(screen.getByRole('button', { name: 'Open Notetaker in a separate window' }));
    fireEvent.click(screen.getByRole('button', { name: 'Open To-Dos in a separate window' }));

    expect(bridgeMocks.openNativeBasilBoardTabWindow).toHaveBeenCalledWith('meetings');
    expect(bridgeMocks.detachBasilBoardTab).toHaveBeenCalledWith('todos');
    expect(onSelectTab).not.toHaveBeenCalled();
  });

  it('is gone for a tab whose content is already open in its own window', () => {
    renderChrome({ tabDetachBehaviors: behaviors, tabsOpenElsewhere: new Set(['agent_tasks', 'todos']) });

    expect(screen.queryByRole('button', { name: 'Open Agents in a separate window' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Open To-Dos in a separate window' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Open Chats in a separate window' })).toBeTruthy();
  });

  it('still opens the active tab from the header button', () => {
    renderChrome({ activeTabId: 'chats', activeTabDetachBehavior: 'useNativeWindow', tabDetachBehaviors: behaviors });

    fireEvent.click(screen.getAllByRole('button', { name: 'Open Chats in a separate window' })[0]);

    expect(bridgeMocks.openNativeBasilBoardTabWindow).toHaveBeenCalledWith('chats');
  });

  it('is hidden until the slot is hovered or holds focus, and never pushes the rail wider', () => {
    const hidden = /\.basil-board-tab-detach \{[^}]*opacity: 0;[^}]*pointer-events: none;/;
    expect(shellCss).toMatch(hidden);
    expect(shellCss).toMatch(/\.basil-board-tab-slot:hover \.basil-board-tab-detach,\s*\.basil-board-tab-slot:focus-within \.basil-board-tab-detach \{[^}]*opacity: 1;/);
    expect(shellCss).toMatch(/\.basil-board-tab-detach \{[^}]*position: absolute;/);
    expect(shellCss).toMatch(/\.basil-board-tab-activity \{[^}]*position: absolute;/);
    expect(shellCss).toMatch(/\.basil-board-tabs \{[^}]*flex: 0 0 52px;/);
  });

  it('keeps the rail orb steady: the orb and its ring are the whole signal, with no pulse', () => {
    expect(shellCss).not.toMatch(/\.basil-board-tab-activity[^{]*\{[^}]*animation:/);
    expect(shellCss).not.toMatch(/@keyframes basil-board-tab-activity/);
  });
});
