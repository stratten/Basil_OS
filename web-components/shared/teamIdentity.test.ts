import { describe, expect, it } from 'vitest';
import { BASIL_TEAM } from './teamIdentity';

describe('BASIL_TEAM identity catalog', () => {
  it('pairs every friendly name with its descriptor as a parenthetical', () => {
    for (const member of Object.values(BASIL_TEAM)) {
      expect(member.pairedName).toBe(`${member.displayName} (${member.descriptor})`);
    }
  });

  it('names Dill and Paprika the way the desktop host and the setup assistant catalog do', () => {
    expect(BASIL_TEAM.assistantSession.displayName).toBe('Dill');
    expect(BASIL_TEAM.assistantSession.descriptor).toBe('Quick Assist');
    expect(BASIL_TEAM.agentTask.displayName).toBe('Paprika');
    expect(BASIL_TEAM.agentTask.descriptor).toBe('Agent');
  });

  it('never exposes internal capability identifiers', () => {
    for (const member of Object.values(BASIL_TEAM)) {
      expect(member.pairedName).not.toMatch(/AssistantSession|AgentTask/);
    }
  });
});
