import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { GlobalStandingRulesCard } from './GlobalStandingRulesCard'
import type { GlobalStandingRule, GlobalStandingRulesClient } from '../services/context/standingRulesClient'

function makeGlobalRule(overrides: Partial<GlobalStandingRule> = {}): GlobalStandingRule {
  return {
    id: 'g-1',
    scope: 'global',
    title: 'Plain English',
    body: 'Avoid unexplained acronyms.',
    enabled: true,
    origin: 'user',
    state: 'active',
    reason: '',
    promoted_from_rule_id: null,
    source_agent_task_id: null,
    last_actor: 'user',
    sort_order: 0,
    revision: 1,
    created_at: '2026-12-13T12:00:00Z',
    updated_at: '2026-12-13T12:00:00Z',
    ...overrides,
  }
}

describe('GlobalStandingRulesCard', () => {
  it('lists active and suggested global rules, adds a rule, toggles pause, accepts a suggestion, and deletes a rule', async () => {
    let rules: GlobalStandingRule[] = [
      makeGlobalRule({ id: 'g-1', title: 'Plain English', body: 'Avoid unexplained acronyms.' }),
      makeGlobalRule({
        id: 'g-sug',
        title: 'ISO dates',
        body: 'Always format dates as YYYY-MM-DD.',
        origin: 'agent_suggested',
        state: 'suggested',
        reason: 'Suggested from task chain',
      }),
    ]

    const client: GlobalStandingRulesClient = {
      list: vi.fn(async () => ({
        rules: [...rules],
        counts: {
          global_active: rules.filter((r) => r.state === 'active' && r.enabled).length,
          global_suggested: rules.filter((r) => r.state === 'suggested').length,
          suggested_total: rules.filter((r) => r.state === 'suggested').length,
        },
      })),
      create: vi.fn(async (draft) => {
        const created = makeGlobalRule({ id: 'g-2', title: draft.title ?? '', body: draft.body })
        rules = [...rules, created]
        return { created: true, rule: created }
      }),
      update: vi.fn(async (ruleId, patch) => {
        rules = rules.map((r) => (r.id === ruleId ? { ...r, ...patch, revision: r.revision + 1 } : r))
        return { rule: rules.find((r) => r.id === ruleId)!, changed: true }
      }),
      remove: vi.fn(async (ruleId) => {
        rules = rules.filter((r) => r.id !== ruleId)
        return { deleted: true, rule_id: ruleId }
      }),
      accept: vi.fn(async (ruleId) => {
        rules = rules.map((r) => (r.id === ruleId ? { ...r, state: 'active', enabled: true, revision: r.revision + 1 } : r))
        return { rule: rules.find((r) => r.id === ruleId)! }
      }),
      dismiss: vi.fn(async (ruleId) => {
        rules = rules.filter((r) => r.id !== ruleId)
        return { rule: makeGlobalRule({ id: ruleId, state: 'archived' }) }
      }),
    }

    render(<GlobalStandingRulesCard client={client} />)

    expect(await screen.findByText('Avoid unexplained acronyms.')).toBeTruthy()
    expect(screen.getByText('Suggested Promotions (1)')).toBeTruthy()

    // Accept suggested promotion
    fireEvent.click(screen.getByRole('button', { name: 'Accept rule' }))
    await waitFor(() => {
      expect(screen.queryByText('Suggested Promotions (1)')).toBeNull()
    })

    // Add new global rule
    fireEvent.change(screen.getByLabelText(/Short Label/i), { target: { value: 'Verify paths' } })
    fireEvent.change(screen.getByLabelText(/New Global Standing Rule/i), { target: { value: 'Verify file paths before citing them.' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add Global Rule' }))
    expect(await screen.findByText('Verify file paths before citing them.')).toBeTruthy()

    // Pause first rule
    fireEvent.click(screen.getByRole('checkbox', { name: 'Enable Plain English' }))
    expect(await screen.findByText('Paused')).toBeTruthy()

    // Delete first rule: requires inline confirmation, supports Cancel, deletes on confirm
    const deleteButtons = screen.getAllByRole('button', { name: 'Delete' })
    fireEvent.click(deleteButtons[0])
    expect(client.remove).not.toHaveBeenCalled()
    expect(screen.getByText('Delete this global rule?')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(client.remove).not.toHaveBeenCalled()
    expect(screen.queryByText('Delete this global rule?')).toBeNull()
    expect(screen.getByText('Avoid unexplained acronyms.')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: 'Delete' })[0])
    const confirmDialog = screen.getByRole('alertdialog', { name: 'Delete Plain English?' })
    fireEvent.click(confirmDialog.querySelector('button.inline-delete-confirm__btn--danger')!)
    await waitFor(() => {
      expect(screen.queryByText('Avoid unexplained acronyms.')).toBeNull()
    })
    expect(client.remove).toHaveBeenCalledWith('g-1')
  })

  it('renders nothing when no apiBaseUrl client is available', () => {
    const { container } = render(<GlobalStandingRulesCard client={null} />)
    expect(container.firstChild).toBeNull()
  })
})
