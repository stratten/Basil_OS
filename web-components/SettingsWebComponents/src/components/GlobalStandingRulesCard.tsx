import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { InlineDeleteConfirm } from '@shared/dialogs/InlineDeleteConfirm'
import { Switch } from '@shared/inputs/Switch'
import {
  settingsGlobalStandingRulesClient,
  type GlobalStandingRule,
  type GlobalStandingRulesClient,
} from '../services/context/standingRulesClient'

interface GlobalStandingRulesCardProps {
  client?: GlobalStandingRulesClient | null
}

export function GlobalStandingRulesCard({ client: injectedClient }: GlobalStandingRulesCardProps = {}) {
  const resolvedClient = useMemo(
    () => (injectedClient !== undefined ? injectedClient : settingsGlobalStandingRulesClient()),
    [injectedClient],
  )
  const [rules, setRules] = useState<GlobalStandingRule[]>([])
  const [maxTitleChars, setMaxTitleChars] = useState(120)
  const [maxBodyChars, setMaxBodyChars] = useState(2000)
  const [loading, setLoading] = useState(Boolean(resolvedClient))
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [newTitle, setNewTitle] = useState('')
  const [newBody, setNewBody] = useState('')
  const [editingRuleId, setEditingRuleId] = useState<string | null>(null)
  const [editTitle, setEditTitle] = useState('')
  const [editBody, setEditBody] = useState('')
  const [confirmingDeleteRuleId, setConfirmingDeleteRuleId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    if (!resolvedClient) {
      setLoading(false)
      return
    }
    setLoadError(null)
    try {
      const response = await resolvedClient.list()
      setRules(response.rules ?? [])
      if (response.limits?.max_rule_title_chars) setMaxTitleChars(response.limits.max_rule_title_chars)
      if (response.limits?.max_rule_body_chars) setMaxBodyChars(response.limits.max_rule_body_chars)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Unable to load global standing rules.')
    } finally {
      setLoading(false)
    }
  }, [resolvedClient])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const suggestedRules = useMemo(() => rules.filter((rule) => rule.state === 'suggested'), [rules])
  const activeRules = useMemo(() => rules.filter((rule) => rule.state === 'active'), [rules])

  if (!resolvedClient) return null

  function startEdit(rule: GlobalStandingRule) {
    setActionError(null)
    setConfirmingDeleteRuleId(null)
    setEditingRuleId(rule.id)
    setEditTitle(rule.title)
    setEditBody(rule.body)
  }

  function cancelEdit() {
    setEditingRuleId(null)
    setEditTitle('')
    setEditBody('')
  }

  async function runAction(id: string, work: () => Promise<unknown>) {
    if (busyId) return
    setActionError(null)
    setBusyId(id)
    try {
      await work()
      await refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to update global standing rule.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleConfirmDelete(rule: GlobalStandingRule) {
    if (!resolvedClient) return
    try {
      await runAction(rule.id, () => resolvedClient.remove(rule.id))
    } finally {
      setConfirmingDeleteRuleId((current) => (current === rule.id ? null : current))
    }
  }

  async function handleAdd(event: FormEvent) {
    event.preventDefault()
    const trimmedBody = newBody.trim()
    if (!trimmedBody || !resolvedClient || busyId) return
    setActionError(null)
    setBusyId('add')
    try {
      await resolvedClient.create({ title: newTitle.trim(), body: trimmedBody, enabled: true })
      setNewTitle('')
      setNewBody('')
      await refresh()
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Unable to add global standing rule.')
    } finally {
      setBusyId(null)
    }
  }

  async function handleSaveEdit(rule: GlobalStandingRule) {
    const trimmedBody = editBody.trim()
    if (!trimmedBody || !resolvedClient || busyId) return
    await runAction(rule.id, async () => {
      if (rule.state === 'suggested') {
        await resolvedClient.accept(rule.id, {
          title: editTitle.trim(),
          body: trimmedBody,
          expected_revision: rule.revision,
        })
      } else {
        await resolvedClient.update(rule.id, {
          title: editTitle.trim(),
          body: trimmedBody,
          expected_revision: rule.revision,
        })
      }
      cancelEdit()
    })
  }

  return (
    <section className="profile-settings-section global-standing-rules-card" aria-labelledby="global-standing-rules-heading">
      <h2 id="global-standing-rules-heading">Global Standing Rules</h2>
      <p className="global-standing-rules-description">
        Standing instructions applied automatically at the start of every agent task. Task-chain rules and your current message always override global rules.
      </p>

      {loading ? (
        <p className="profile-settings-status" role="status">Loading global standing rules...</p>
      ) : loadError ? (
        <div className="global-standing-rules-error-row">
          <p className="profile-settings-inline-error" role="alert">{loadError}</p>
          <button type="button" className="secondary-button" onClick={() => void refresh()}>Retry</button>
        </div>
      ) : (
        <>
          {actionError && <p className="profile-settings-inline-error" role="alert">{actionError}</p>}

          {suggestedRules.length > 0 && (
            <div className="global-standing-rules-group" aria-label="Suggested global rules">
              <h3 className="global-standing-rules-subheading">Suggested Promotions ({suggestedRules.length})</h3>
              <ul className="global-standing-rules-list">
                {suggestedRules.map((rule) => (
                  <li key={rule.id} className="global-standing-rule-item global-standing-rule-item--suggested">
                    {editingRuleId === rule.id ? (
                      <div className="global-standing-rule-editor">
                        <input
                          type="text"
                          value={editTitle}
                          maxLength={maxTitleChars}
                          placeholder="Short label (optional)"
                          aria-label="Global rule title"
                          onChange={(event) => setEditTitle(event.target.value)}
                        />
                        <textarea
                          className="profile-settings-textarea"
                          value={editBody}
                          maxLength={maxBodyChars}
                          rows={3}
                          aria-label="Global rule instruction"
                          onChange={(event) => setEditBody(event.target.value)}
                        />
                        <div className="global-standing-rule-actions">
                          <button
                            type="button"
                            className="primary-button"
                            disabled={busyId !== null || !editBody.trim()}
                            onClick={() => void handleSaveEdit(rule)}
                          >
                            Save &amp; activate
                          </button>
                          <button type="button" className="secondary-button" onClick={cancelEdit}>Cancel</button>
                        </div>
                      </div>
                    ) : (
                      <>
                        <div className="global-standing-rule-header">
                          <span className="global-standing-rule-badge global-standing-rule-badge--suggested">Suggested</span>
                          {rule.title && <strong className="global-standing-rule-title">{rule.title}</strong>}
                        </div>
                        <p className="global-standing-rule-body">{rule.body}</p>
                        {rule.reason && <p className="global-standing-rule-reason">{rule.reason}</p>}
                        <div className="global-standing-rule-actions">
                          <button
                            type="button"
                            className="primary-button"
                            disabled={busyId !== null}
                            onClick={() => void runAction(rule.id, () => resolvedClient.accept(rule.id))}
                          >
                            Accept rule
                          </button>
                          <button type="button" className="secondary-button" disabled={busyId !== null} onClick={() => startEdit(rule)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busyId !== null}
                            onClick={() => void runAction(rule.id, () => resolvedClient.dismiss(rule.id))}
                          >
                            Dismiss
                          </button>
                        </div>
                      </>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {activeRules.length === 0 ? (
            <p className="profile-settings-status">No global standing rules yet.</p>
          ) : (
            <ul className="global-standing-rules-list" aria-label="Active global standing rules">
              {activeRules.map((rule) => (
                <li key={rule.id} className={`global-standing-rule-item${rule.enabled ? '' : ' global-standing-rule-item--paused'}`}>
                  {editingRuleId === rule.id ? (
                    <div className="global-standing-rule-editor">
                      <input
                        type="text"
                        value={editTitle}
                        maxLength={maxTitleChars}
                        placeholder="Short label (optional)"
                        aria-label="Global rule title"
                        onChange={(event) => setEditTitle(event.target.value)}
                      />
                      <textarea
                        className="profile-settings-textarea"
                        value={editBody}
                        maxLength={maxBodyChars}
                        rows={3}
                        aria-label="Global rule instruction"
                        onChange={(event) => setEditBody(event.target.value)}
                      />
                      <div className="global-standing-rule-actions">
                        <button
                          type="button"
                          className="primary-button"
                          disabled={busyId !== null || !editBody.trim()}
                          onClick={() => void handleSaveEdit(rule)}
                        >
                          Save
                        </button>
                        <button type="button" className="secondary-button" onClick={cancelEdit}>Cancel</button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="global-standing-rule-header">
                        <div className="global-standing-rule-meta">
                          {rule.title && <strong className="global-standing-rule-title">{rule.title}</strong>}
                          {!rule.enabled && <span className="global-standing-rule-paused">Paused</span>}
                        </div>
                        <Switch
                          id={`global-rule-toggle-${rule.id}`}
                          label=""
                          ariaLabel={rule.title ? `Enable ${rule.title}` : 'Enable global rule'}
                          checked={rule.enabled}
                          disabled={busyId !== null}
                          onChange={(checked) =>
                            void runAction(rule.id, () =>
                              resolvedClient.update(rule.id, { enabled: checked, expected_revision: rule.revision }),
                            )
                          }
                        />
                      </div>
                      <p className="global-standing-rule-body">{rule.body}</p>
                      {confirmingDeleteRuleId === rule.id ? (
                        <InlineDeleteConfirm
                          className="global-standing-rule-actions"
                          label="Delete this global rule?"
                          ariaLabel={rule.title ? `Delete ${rule.title}?` : 'Delete this global rule?'}
                          busy={busyId === rule.id}
                          onCancel={() => {
                            if (busyId !== rule.id) setConfirmingDeleteRuleId(null)
                          }}
                          onConfirm={() => void handleConfirmDelete(rule)}
                        />
                      ) : (
                        <div className="global-standing-rule-actions">
                          <button type="button" className="secondary-button" disabled={busyId !== null} onClick={() => startEdit(rule)}>
                            Edit
                          </button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={busyId !== null}
                            onClick={() => {
                              setActionError(null)
                              setConfirmingDeleteRuleId(rule.id)
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}

          <form className="global-standing-rules-add-form" onSubmit={(event) => void handleAdd(event)}>
            <label className="profile-settings-field">
              <span>Short Label (optional)</span>
              <input
                type="text"
                value={newTitle}
                maxLength={maxTitleChars}
                disabled={busyId !== null}
                placeholder="e.g. Executive summary format"
                onChange={(event) => setNewTitle(event.target.value)}
              />
            </label>
            <label className="profile-settings-field">
              <span>New Global Standing Rule</span>
              <textarea
                className="profile-settings-textarea"
                value={newBody}
                maxLength={maxBodyChars}
                rows={3}
                disabled={busyId !== null}
                placeholder="e.g. Always cite dates in YYYY-MM-DD format and verify paths before quoting them."
                onChange={(event) => setNewBody(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && busyId === null && newBody.trim()) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <span className="profile-settings-field-hint">
                {newBody.length.toLocaleString('en-US')} / {maxBodyChars.toLocaleString('en-US')} characters
              </span>
            </label>
            <div>
              <button type="submit" className="primary-button" disabled={busyId !== null || !newBody.trim()}>
                {busyId === 'add' ? 'Adding...' : 'Add Global Rule'}
              </button>
            </div>
          </form>
        </>
      )}
    </section>
  )
}
