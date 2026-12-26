// @vitest-environment jsdom

import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as api from '../../services/api';
import * as rulesApi from '../../services/standingRulesApi';
import type { StandingRule, StandingRulesSnapshot } from '../../services/standingRulesApi';
import { resetStandingRulesStoreForTests } from '../../store/standingRulesStore';
import { closeStandingRulesPopover } from '../../store/standingRulesViewStore';
import { SurfaceActivityContext } from '../../services/useFilesPickedHandler';
import StandingRulesPill from './StandingRulesPill';
import StandingRulesOverviewSection from './StandingRulesOverviewSection';
import StandingRuleTurnCallout from './StandingRuleTurnCallout';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function makeRule(overrides: Partial<StandingRule>): StandingRule {
  return {
    id: 'rule-1',
    scope: 'chain',
    session_id: 'sess-1',
    title: 'Citations',
    body: 'Always include ISO dates.',
    enabled: true,
    origin: 'user',
    state: 'active',
    reason: '',
    promoted_from_rule_id: null,
    source_agent_task_id: 'turn-1',
    last_actor: 'user',
    sort_order: 0,
    revision: 1,
    created_at: '2026-12-13T12:00:00Z',
    updated_at: '2026-12-13T12:00:00Z',
    ...overrides,
  };
}

function makeSnapshot(chainRules: StandingRule[], globalRules: StandingRule[] = []): StandingRulesSnapshot {
  const chain_active = chainRules.filter((r) => r.state === 'active' && r.enabled).length;
  const chain_paused = chainRules.filter((r) => r.state === 'active' && !r.enabled).length;
  const chain_suggested = chainRules.filter((r) => r.state === 'suggested').length;
  const global_active = globalRules.filter((r) => r.state === 'active' && r.enabled).length;
  const global_suggested = globalRules.filter((r) => r.state === 'suggested').length;
  return {
    root_task_id: 'root-1',
    session_id: 'sess-1',
    chain_rules: chainRules,
    global_rules: globalRules,
    counts: {
      chain_active,
      chain_paused,
      chain_suggested,
      global_active,
      global_suggested,
      suggested_total: chain_suggested + global_suggested,
    },
  };
}

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function mount(element: ReactElement): Promise<void> {
  await act(async () => {
    root.render(element);
  });
  await flush();
}

function setInputValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function findButton(rootEl: ParentNode, text: string): HTMLButtonElement {
  const btn = Array.from(rootEl.querySelectorAll<HTMLButtonElement>('button')).find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!btn) throw new Error(`Button "${text}" not found`);
  return btn;
}

describe('Standing Rules AgentTaskResult surfaces', () => {
  beforeEach(() => {
    vi.spyOn(api, 'isApiReady').mockReturnValue(true);
    resetStandingRulesStoreForTests();
    closeStandingRulesPopover();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    closeStandingRulesPopover();
    vi.restoreAllMocks();
  });

  it('opens StandingRulesPopoverModal from StandingRulesPill, adds a rule, toggles pause, and shows inherited global rules', async () => {
    let chain = [makeRule({ id: 'r-chain-1', title: 'Concise', body: 'Use short bullets.' })];
    const global = [makeRule({ id: 'r-global-1', scope: 'global', session_id: null, title: 'Dates', body: 'Use YYYY-MM-DD.' })];

    vi.spyOn(rulesApi, 'getChainStandingRules').mockImplementation(async () => makeSnapshot(chain, global));
    vi.spyOn(rulesApi, 'createChainStandingRule').mockImplementation(async (_taskId, draft) => {
      const created = makeRule({ id: 'r-chain-2', title: draft.title ?? '', body: draft.body });
      chain = [...chain, created];
      return { created: true, rule: created };
    });
    vi.spyOn(rulesApi, 'updateChainStandingRule').mockImplementation(async (_taskId, ruleId, patch) => {
      chain = chain.map((r) => (r.id === ruleId ? { ...r, ...patch, revision: r.revision + 1 } : r));
      return { rule: chain.find((r) => r.id === ruleId)!, changed: true };
    });

    await mount(<StandingRulesPill rootTaskId="root-1" />);

    const pill = container.querySelector<HTMLButtonElement>('.standing-rules-pill')!;
    expect(pill).not.toBeNull();
    expect(pill.textContent).toContain('Rules (1)');

    await act(async () => {
      pill.click();
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain('Use short bullets.');
    expect(dialog.textContent).toContain('Rules for this agent');
    expect(dialog.textContent).toContain('Add a rule for this agent');
    expect(dialog.textContent).not.toContain('Add chain rule');
    expect(dialog.textContent).not.toContain('This task chain');

    // Clicking inside the title and instruction fields must not dismiss the modal
    const titleInput = dialog.querySelector<HTMLInputElement>('input[aria-label="New rule title"]')!;
    const bodyInput = dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="New rule instruction"]')!;
    await act(async () => {
      titleInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      titleInput.click();
      bodyInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      bodyInput.click();
    });
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();

    // Add a new rule for this agent
    await act(async () => {
      setInputValue(titleInput, 'Sign-off');
      setInputValue(bodyInput, 'Sign replies as Alex.');
    });
    await act(async () => {
      findButton(dialog, 'Add rule').click();
    });
    await flush();
    expect(dialog.textContent).toContain('Sign replies as Alex.');

    // Pause first rule via switch
    const toggle = dialog.querySelector<HTMLInputElement>('input[aria-label="Enable Concise"]')!;
    await act(async () => {
      toggle.click();
    });
    await flush();
    expect(dialog.textContent).toContain('Paused');

    // Expand inherited global rules
    const globalToggle = dialog.querySelector<HTMLButtonElement>('.standing-rules-global-toggle')!;
    await act(async () => {
      globalToggle.click();
    });
    expect(dialog.textContent).toContain('Use YYYY-MM-DD.');
  });

  it('uses ExpandableClamp for long rule text and AnimatedContentHeight for edit mode transitions', async () => {
    const longBody = 'Always check every linked calendar invite before confirming availability. '.repeat(5);
    const chain = [makeRule({ id: 'r-long', title: 'Long rule', body: longBody })];
    vi.spyOn(rulesApi, 'getChainStandingRules').mockResolvedValue(makeSnapshot(chain, []));

    await mount(<StandingRulesPill rootTaskId="root-1" />);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.standing-rules-pill')!.click();
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const clampFrame = dialog.querySelector<HTMLElement>('.basil-expandable-clamp.standing-rule-card__body-clamp');
    const clampContent = dialog.querySelector<HTMLElement>('.basil-expandable-clamp__content');
    expect(clampFrame).not.toBeNull();
    expect(clampContent?.classList.contains('is-clamped')).toBe(true);

    const showFullBtn = findButton(dialog, 'Show full rule');
    expect(showFullBtn.getAttribute('aria-expanded')).toBe('false');
    await act(async () => {
      showFullBtn.click();
    });
    expect(findButton(dialog, 'Show less').getAttribute('aria-expanded')).toBe('true');
    expect(clampContent?.classList.contains('is-clamped')).toBe(false);

    // Edit form swaps inside AnimatedContentHeight (.basil-collapsible-region)
    await act(async () => {
      findButton(dialog, 'Edit').click();
    });
    const editTextarea = dialog.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rule instruction"]');
    expect(editTextarea).not.toBeNull();
    expect(editTextarea?.closest('.basil-collapsible-region')).not.toBeNull();
  });

  it('renders StandingRulesOverviewSection and opens the shared popover on click', async () => {
    const chain = [
      makeRule({ id: 'r-1', title: 'No jargon', body: 'Write in plain English.' }),
      makeRule({ id: 'r-2', title: 'Check links', body: 'Verify URLs.', origin: 'agent_suggested', state: 'suggested' }),
    ];
    vi.spyOn(rulesApi, 'getChainStandingRules').mockResolvedValue(makeSnapshot(chain, []));

    await mount(<StandingRulesOverviewSection rootTaskId="root-1" />);

    expect(container.textContent).toContain('Standing Rules');
    expect(container.textContent).toContain('No jargon');
    expect(container.textContent).toContain('1 suggested');

    await act(async () => {
      findButton(container, 'Manage rules').click();
    });
    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
  });

  it('docks the overview as a folded bar that opens from its title row', async () => {
    const chain = [makeRule({ id: 'r-1', title: 'No jargon', body: 'Write in plain English.' })];
    vi.spyOn(rulesApi, 'getChainStandingRules').mockResolvedValue(makeSnapshot(chain, []));

    await mount(<StandingRulesOverviewSection rootTaskId="root-1" />);

    const toggle = container.querySelector<HTMLButtonElement>('.overview-dock-section__toggle');
    expect(toggle).not.toBeNull();
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.textContent).toContain('Standing Rules');
    expect(container.querySelector('.overview-dock-section__body')?.closest('.basil-collapsible-region')?.getAttribute('aria-hidden')).toBe('true');

    await act(async () => {
      toggle?.click();
    });
    expect(toggle?.getAttribute('aria-expanded')).toBe('true');
    expect(container.querySelector('.overview-dock-section__body')?.closest('.basil-collapsible-region')?.getAttribute('aria-hidden')).toBeNull();
  });

  it('opens only one popover and stays open on inside clicks when exiting or duplicate pills share the same rootTaskId', async () => {
    const chain = [makeRule({ id: 'r-1', title: 'Concise', body: 'Keep it brief.' })];
    vi.spyOn(rulesApi, 'getChainStandingRules').mockResolvedValue(makeSnapshot(chain, []));

    await mount(
      <>
        <SurfaceActivityContext.Provider value={false}>
          <div data-testid="exiting-surface">
            <StandingRulesPill rootTaskId="root-1" />
          </div>
        </SurfaceActivityContext.Provider>
        <div data-testid="active-surface-a">
          <StandingRulesPill rootTaskId="root-1" />
        </div>
        <div data-testid="active-surface-b">
          <StandingRulesPill rootTaskId="root-1" />
        </div>
      </>,
    );

    const activePill = container.querySelector<HTMLButtonElement>('[data-testid="active-surface-a"] .standing-rules-pill')!;
    await act(async () => {
      activePill.click();
    });
    await flush();

    const dialogs = document.body.querySelectorAll<HTMLElement>('[role="dialog"]');
    expect(dialogs).toHaveLength(1);

    const titleInput = dialogs[0].querySelector<HTMLInputElement>('input[aria-label="New rule title"]')!;
    const bodyInput = dialogs[0].querySelector<HTMLTextAreaElement>('textarea[aria-label="New rule instruction"]')!;
    await act(async () => {
      titleInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      titleInput.click();
      bodyInput.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      bodyInput.click();
    });

    expect(document.body.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  });

  it('renders inline StandingRuleTurnCallout for auto-added rules (Undo -> Re-add) and suggested global promotions', async () => {
    let chain = [
      makeRule({
        id: 'r-auto',
        title: 'Bullet format',
        body: 'Always format status updates as bullets.',
        origin: 'agent_auto',
        state: 'active',
        reason: 'User said: from now on always use bullets.',
        source_agent_task_id: 'turn-42',
      }),
    ];
    let global = [
      makeRule({
        id: 'r-global-sug',
        scope: 'global',
        session_id: null,
        title: 'ISO dates',
        body: 'Always write dates as YYYY-MM-DD.',
        origin: 'agent_suggested',
        state: 'suggested',
        reason: 'Helpful across all tasks.',
        source_agent_task_id: 'turn-42',
      }),
    ];

    vi.spyOn(rulesApi, 'getChainStandingRules').mockImplementation(async () => makeSnapshot(chain, global));
    vi.spyOn(rulesApi, 'undoChainStandingRule').mockImplementation(async (_taskId, ruleId) => {
      chain = chain.map((r) => (r.id === ruleId ? { ...r, state: 'undone', enabled: false } : r));
      return { rule: chain[0] };
    });
    vi.spyOn(rulesApi, 'acceptChainStandingRule').mockImplementation(async (_taskId, ruleId) => {
      chain = chain.map((r) => (r.id === ruleId ? { ...r, state: 'active', enabled: true } : r));
      return { rule: chain[0] };
    });
    vi.spyOn(rulesApi, 'acceptGlobalStandingRule').mockImplementation(async (ruleId) => {
      global = global.map((r) => (r.id === ruleId ? { ...r, state: 'active', enabled: true } : r));
      return { rule: global[0] };
    });

    await mount(<StandingRuleTurnCallout rootTaskId="root-1" agentTaskId="turn-42" />);

    expect(container.textContent).toContain('Rule added');
    expect(container.textContent).toContain('Suggested global rule');

    await act(async () => {
      findButton(container, 'Undo').click();
    });
    await flush();
    expect(container.textContent).toContain('Rule undone');

    await act(async () => {
      findButton(container, 'Re-add').click();
    });
    await flush();
    expect(container.textContent).toContain('Rule added');

    await act(async () => {
      findButton(container, 'Promote to global').click();
    });
    await flush();
    expect(container.textContent).not.toContain('Suggested global rule');
  });

  it('requires inline confirmation before deleting a standing rule, supports cancel, deletes on confirm, and clears confirmation on error', async () => {
    let chain = [
      makeRule({ id: 'r-chain-1', title: 'Concise', body: 'Use short bullets.' }),
      makeRule({ id: 'r-chain-2', title: 'Citations', body: 'Always include ISO dates.' }),
    ];

    vi.spyOn(rulesApi, 'getChainStandingRules').mockImplementation(async () => makeSnapshot(chain, []));
    const deleteSpy = vi.spyOn(rulesApi, 'deleteChainStandingRule').mockImplementation(async (_taskId, ruleId) => {
      chain = chain.filter((r) => r.id !== ruleId);
      return { deleted: true, rule_id: ruleId };
    });

    await mount(<StandingRulesPill rootTaskId="root-1" />);
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.standing-rules-pill')!.click();
    });
    await flush();

    const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]')!;
    const firstCard = dialog.querySelectorAll<HTMLLIElement>('.standing-rule-card')[0];

    // Clicking Delete opens inline confirmation without deleting
    await act(async () => {
      findButton(firstCard, 'Delete').click();
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(firstCard.textContent).toContain('Delete this rule?');
    expect(firstCard.querySelector('[role="alertdialog"]')).not.toBeNull();

    // Clicking Cancel dismisses the confirmation and leaves the rule intact
    await act(async () => {
      findButton(firstCard, 'Cancel').click();
    });
    expect(deleteSpy).not.toHaveBeenCalled();
    expect(firstCard.textContent).not.toContain('Delete this rule?');

    // Confirming Delete calls deleteChainStandingRule and removes the rule
    await act(async () => {
      findButton(firstCard, 'Delete').click();
    });
    await act(async () => {
      findButton(firstCard.querySelector('[role="alertdialog"]')!, 'Delete').click();
    });
    await flush();
    expect(deleteSpy).toHaveBeenCalledWith('root-1', 'r-chain-1');
    expect(dialog.textContent).not.toContain('Use short bullets.');
    expect(dialog.textContent).toContain('Always include ISO dates.');

    // If deletion fails, the confirmation prompt clears instead of getting stuck
    deleteSpy.mockRejectedValueOnce(new Error('Delete failed'));
    const remainingCard = dialog.querySelectorAll<HTMLLIElement>('.standing-rule-card')[0];
    await act(async () => {
      findButton(remainingCard, 'Delete').click();
    });
    await act(async () => {
      findButton(remainingCard.querySelector('[role="alertdialog"]')!, 'Delete').click();
    });
    await flush();
    expect(remainingCard.querySelector('[role="alertdialog"]')).toBeNull();
    expect(dialog.textContent).toContain('Delete failed');
    expect(dialog.textContent).toContain('Always include ISO dates.');
  });
});
