import { request } from './api';

export type StandingRuleScope = 'chain' | 'global';
export type StandingRuleOrigin = 'user' | 'agent_auto' | 'agent_suggested';
export type StandingRuleState = 'active' | 'suggested' | 'undone' | 'archived';

export interface StandingRule {
  id: string;
  scope: StandingRuleScope;
  session_id: string | null;
  title: string;
  body: string;
  enabled: boolean;
  origin: StandingRuleOrigin;
  state: StandingRuleState;
  reason: string;
  promoted_from_rule_id: string | null;
  source_agent_task_id: string | null;
  last_actor: 'user' | 'agent';
  sort_order: number;
  revision: number;
  created_at: string;
  updated_at: string;
}

export interface StandingRuleCounts {
  chain_active: number;
  chain_paused: number;
  chain_suggested: number;
  global_active: number;
  global_suggested: number;
  suggested_total: number;
}

export interface StandingRuleLimits {
  max_rule_title_chars: number;
  max_rule_body_chars: number;
  max_rules_per_chain: number;
  max_global_rules: number;
}

export interface StandingRulesSnapshot {
  root_task_id: string;
  session_id: string | null;
  chain_rules: StandingRule[];
  global_rules: StandingRule[];
  counts: StandingRuleCounts;
  limits?: StandingRuleLimits;
}

export interface StandingRuleDraft {
  title?: string;
  body: string;
  enabled?: boolean;
}

export interface StandingRulePatch {
  expected_revision?: number;
  title?: string;
  body?: string;
  enabled?: boolean;
  state?: StandingRuleState;
  sort_order?: number;
}

const enc = (value: string) => encodeURIComponent(value);

export function getChainStandingRules(agentTaskId: string): Promise<StandingRulesSnapshot> {
  return request<StandingRulesSnapshot>('GET', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules`);
}

export function createChainStandingRule(agentTaskId: string, draft: StandingRuleDraft): Promise<{ created: boolean; rule: StandingRule }> {
  return request('POST', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules`, draft);
}

export function updateChainStandingRule(agentTaskId: string, ruleId: string, patch: StandingRulePatch): Promise<{ rule: StandingRule; changed: boolean }> {
  return request('PATCH', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}`, patch);
}

export function deleteChainStandingRule(agentTaskId: string, ruleId: string): Promise<{ deleted: boolean; rule_id: string }> {
  return request('DELETE', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}`);
}

export function undoChainStandingRule(agentTaskId: string, ruleId: string): Promise<{ rule: StandingRule }> {
  return request('POST', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}/undo`, {});
}

export function acceptChainStandingRule(
  agentTaskId: string,
  ruleId: string,
  edits?: { title?: string; body?: string; expected_revision?: number },
): Promise<{ rule: StandingRule }> {
  return request('POST', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}/accept`, edits ?? {});
}

export function dismissChainStandingRule(agentTaskId: string, ruleId: string): Promise<{ rule: StandingRule }> {
  return request('POST', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}/dismiss`, {});
}

export function promoteChainStandingRule(
  agentTaskId: string,
  ruleId: string,
  overrides?: { title?: string; body?: string },
): Promise<{ created: boolean; rule: StandingRule }> {
  return request('POST', `/api/v1/agent-tasks/${enc(agentTaskId)}/rules/${enc(ruleId)}/promote`, overrides ?? {});
}

export function acceptGlobalStandingRule(
  ruleId: string,
  edits?: { title?: string; body?: string; expected_revision?: number },
): Promise<{ rule: StandingRule }> {
  return request('POST', `/api/v1/agent-rules/global/${enc(ruleId)}/accept`, edits ?? {});
}

export function dismissGlobalStandingRule(ruleId: string): Promise<{ rule: StandingRule }> {
  return request('POST', `/api/v1/agent-rules/global/${enc(ruleId)}/dismiss`, {});
}
