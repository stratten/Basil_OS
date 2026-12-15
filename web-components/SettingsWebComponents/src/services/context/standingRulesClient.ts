declare global {
  interface Window {
    basilSettingsConfig?: { apiBaseUrl?: string }
  }
}

export interface GlobalStandingRule {
  id: string
  scope: 'global'
  title: string
  body: string
  enabled: boolean
  origin: 'user' | 'agent_auto' | 'agent_suggested'
  state: 'active' | 'suggested' | 'undone' | 'archived'
  reason: string
  promoted_from_rule_id: string | null
  source_agent_task_id: string | null
  last_actor: 'user' | 'agent'
  sort_order: number
  revision: number
  created_at: string
  updated_at: string
}

export interface GlobalStandingRulesListResponse {
  rules: GlobalStandingRule[]
  counts: {
    global_active: number
    global_suggested: number
    suggested_total: number
  }
  limits?: {
    max_rule_title_chars: number
    max_rule_body_chars: number
    max_global_rules: number
  }
}

export interface GlobalStandingRulesClient {
  list: () => Promise<GlobalStandingRulesListResponse>
  create: (draft: { title?: string; body: string; enabled?: boolean }) => Promise<{ created: boolean; rule: GlobalStandingRule }>
  update: (
    ruleId: string,
    patch: { title?: string; body?: string; enabled?: boolean; expected_revision?: number },
  ) => Promise<{ rule: GlobalStandingRule; changed: boolean }>
  remove: (ruleId: string) => Promise<{ deleted: boolean; rule_id: string }>
  accept: (
    ruleId: string,
    edits?: { title?: string; body?: string; expected_revision?: number },
  ) => Promise<{ rule: GlobalStandingRule }>
  dismiss: (ruleId: string) => Promise<{ rule: GlobalStandingRule }>
}

function normalizeBaseUrl(raw: string): string {
  return raw.replace(/\/+$/, '')
}

async function parseJsonResponse<T>(response: Response): Promise<T> {
  if (!response.ok) {
    let detail = `Request failed (${response.status})`
    try {
      const data = (await response.json()) as { detail?: string }
      if (typeof data?.detail === 'string' && data.detail.trim()) detail = data.detail.trim()
    } catch {
      // Ignore non-JSON error payloads.
    }
    throw new Error(detail)
  }
  return response.json() as Promise<T>
}

export function createGlobalStandingRulesClient(apiBaseUrl: string): GlobalStandingRulesClient {
  const base = `${normalizeBaseUrl(apiBaseUrl)}/api/v1/agent-rules/global`
  const enc = (value: string) => encodeURIComponent(value)

  return {
    async list() {
      const response = await fetch(base)
      return parseJsonResponse<GlobalStandingRulesListResponse>(response)
    },
    async create(draft) {
      const response = await fetch(base, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      })
      return parseJsonResponse(response)
    },
    async update(ruleId, patch) {
      const response = await fetch(`${base}/${enc(ruleId)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      })
      return parseJsonResponse(response)
    },
    async remove(ruleId) {
      const response = await fetch(`${base}/${enc(ruleId)}`, { method: 'DELETE' })
      return parseJsonResponse(response)
    },
    async accept(ruleId, edits) {
      const response = await fetch(`${base}/${enc(ruleId)}/accept`, {
        method: 'POST',
        headers: edits ? { 'Content-Type': 'application/json' } : undefined,
        body: edits ? JSON.stringify(edits) : undefined,
      })
      return parseJsonResponse(response)
    },
    async dismiss(ruleId) {
      const response = await fetch(`${base}/${enc(ruleId)}/dismiss`, { method: 'POST' })
      return parseJsonResponse(response)
    },
  }
}

export function settingsGlobalStandingRulesClient(): GlobalStandingRulesClient | null {
  const apiBaseUrl = window.basilSettingsConfig?.apiBaseUrl?.trim() ?? ''
  if (!apiBaseUrl) return null
  return createGlobalStandingRulesClient(apiBaseUrl)
}
