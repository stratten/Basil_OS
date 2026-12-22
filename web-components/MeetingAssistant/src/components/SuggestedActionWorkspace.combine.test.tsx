import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeetingActionProposalDTO } from '../bridge/types';
import SuggestedActionWorkspace from './SuggestedActionWorkspace';

const combineProposals = vi.fn();
const splitProposal = vi.fn();
const promoteAllProposalsToTodos = vi.fn();

vi.mock('../bridge/meetingBridge', () => ({
  combineProposals: (...args: unknown[]) => combineProposals(...args),
  splitProposal: (...args: unknown[]) => splitProposal(...args),
  promoteAllProposalsToTodos: (...args: unknown[]) => promoteAllProposalsToTodos(...args),
  promoteProposalToTodo: vi.fn(),
  startProposalNow: vi.fn(),
  openProposalTodo: vi.fn(),
  openProposalAgentTask: vi.fn(),
  dismissProposal: vi.fn(),
  restoreProposal: vi.fn(),
  updateProposal: vi.fn(),
}));

function makeProposal(id: string, overrides: Partial<MeetingActionProposalDTO> = {}): MeetingActionProposalDTO {
  return {
    id,
    sourceActionItemIndex: 0,
    sourceTask: `Task ${id}`,
    sourceContext: '',
    sourceTimestamp: null,
    sourceSpeaker: null,
    suggestedAgentTask: `Do ${id}.`,
    capabilityType: 'todo',
    confidence: 0.9,
    whyBasilCanHelp: `Why ${id}.`,
    missingInformation: [],
    requiresUserConfirmation: false,
    workspaceSource: 'meeting-1',
    executionStatus: 'proposed',
    submittedAgentTaskId: null,
    todoId: null,
    todoStatus: null,
    lastError: null,
    isEditingDraft: false,
    draftPrompt: `Do ${id}.`,
    liveAgentStatus: null,
    ...overrides,
  };
}

describe('combining To-Do suggestions', () => {
  beforeEach(() => {
    combineProposals.mockClear();
    splitProposal.mockClear();
    promoteAllProposalsToTodos.mockClear();
  });

  it('offers no tick boxes when fewer than two suggestions can be combined', () => {
    render(<SuggestedActionWorkspace proposals={[makeProposal('a')]} />);
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('combines the ticked suggestions under the typed title', async () => {
    const user = userEvent.setup();
    render(<SuggestedActionWorkspace proposals={[makeProposal('a'), makeProposal('b'), makeProposal('c')]} />);

    await user.click(screen.getByRole('checkbox', { name: /Task a/ }));
    expect(screen.getByRole('button', { name: 'Combine' })).toBeDisabled();
    expect(screen.getByText('Select at least 2.')).toBeTruthy();

    await user.click(screen.getByRole('checkbox', { name: /Task c/ }));
    await user.type(screen.getByRole('textbox', { name: 'Title for the combined suggestion' }), 'Acme follow-ups');
    await user.click(screen.getByRole('button', { name: 'Combine' }));

    expect(combineProposals).toHaveBeenCalledWith(['a', 'c'], 'Acme follow-ups');
    expect(screen.queryByRole('form', { name: 'Combine selected suggestions' })).toBeNull();
  });

  it('sends no title when none is typed', async () => {
    const user = userEvent.setup();
    render(<SuggestedActionWorkspace proposals={[makeProposal('a'), makeProposal('b')]} />);
    await user.click(screen.getByRole('checkbox', { name: /Task a/ }));
    await user.click(screen.getByRole('checkbox', { name: /Task b/ }));
    await user.click(screen.getByRole('button', { name: 'Combine' }));
    expect(combineProposals).toHaveBeenCalledWith(['a', 'b'], undefined);
  });

  it('clears the selection', async () => {
    const user = userEvent.setup();
    render(<SuggestedActionWorkspace proposals={[makeProposal('a'), makeProposal('b')]} />);
    await user.click(screen.getByRole('checkbox', { name: /Task a/ }));
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(screen.queryByText('1 selected')).toBeNull();
    expect((screen.getByRole('checkbox', { name: /Task a/ }) as HTMLInputElement).checked).toBe(false);
  });

  it('does not allow more than twelve at a time', async () => {
    const user = userEvent.setup();
    const proposals = Array.from({ length: 13 }, (_, index) => makeProposal(`p${index}`));
    render(<SuggestedActionWorkspace proposals={proposals} />);
    for (const checkbox of screen.getAllByRole('checkbox')) await user.click(checkbox);
    expect(screen.getByRole('button', { name: 'Combine' })).toBeDisabled();
    expect(screen.getByText('Combine up to 12 at a time.')).toBeTruthy();
  });

  it('does not offer a tick box on a suggestion that is already in To-Dos or is itself a combination', () => {
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('a'),
          makeProposal('b'),
          makeProposal('c', { todoId: 'todo-1', executionStatus: 'failed' }),
          makeProposal('d', { combinedFromIds: ['x', 'y'] }),
        ]}
      />,
    );
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
  });

  it('suggests combining suggestions the model grouped, and accepts with the label as the title', async () => {
    const user = userEvent.setup();
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('a', { relatedGroupLabel: 'Acme renewal' }),
          makeProposal('b', { relatedGroupLabel: 'acme renewal' }),
          makeProposal('c', { relatedGroupLabel: 'Other' }),
          makeProposal('d'),
        ]}
      />,
    );
    const suggestion = screen.getByRole('group', { name: 'Suggested combination: Acme renewal' });
    expect(within(suggestion).getByText('2 suggestions look related')).toBeTruthy();
    await user.click(within(suggestion).getByRole('button', { name: 'Combine these 2' }));
    expect(combineProposals).toHaveBeenCalledWith(['a', 'b'], 'Acme renewal');
  });

  it('hides a suggestion the user keeps separate and shows no suggestion for a lone label', async () => {
    const user = userEvent.setup();
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('a', { relatedGroupLabel: 'Acme' }),
          makeProposal('b', { relatedGroupLabel: 'Acme' }),
          makeProposal('c', { relatedGroupLabel: 'Alone' }),
        ]}
      />,
    );
    expect(screen.queryByRole('group', { name: 'Suggested combination: Alone' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Keep separate' }));
    expect(screen.queryByRole('group', { name: 'Suggested combination: Acme' })).toBeNull();
    expect(combineProposals).not.toHaveBeenCalled();
  });

  it('shows a combination with its originals folded away, and splits it', async () => {
    const user = userEvent.setup();
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('combined-1', { sourceTask: 'Acme follow-ups', capabilityType: 'combined', combinedFromIds: ['a', 'b'] }),
          makeProposal('a', { combinedIntoId: 'combined-1' }),
          makeProposal('b', { combinedIntoId: 'combined-1' }),
        ]}
      />,
    );
    expect(screen.getAllByText('Acme follow-ups').length).toBeGreaterThan(0);
    expect(screen.getByText('Includes 2 suggestions')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add all 3 to To-Dos' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Add all 1 to To-Dos' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Split' }));
    expect(splitProposal).toHaveBeenCalledWith('combined-1');
  });

  it('does not offer Split once the combination has a To-Do', () => {
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('combined-1', { capabilityType: 'combined', combinedFromIds: ['a', 'b'], todoId: 'todo-1', executionStatus: 'failed' }),
          makeProposal('a', { combinedIntoId: 'combined-1' }),
          makeProposal('b', { combinedIntoId: 'combined-1' }),
        ]}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Split' })).toBeNull();
  });

  it('keeps an original that was combined out of the empty state when its combination is the only card', () => {
    render(
      <SuggestedActionWorkspace
        proposals={[
          makeProposal('combined-1', { capabilityType: 'combined', combinedFromIds: ['a', 'b'] }),
          makeProposal('a', { combinedIntoId: 'combined-1' }),
          makeProposal('b', { combinedIntoId: 'combined-1' }),
        ]}
      />,
    );
    expect(screen.queryByText('No suggested actions for this analysis.')).toBeNull();
  });
});
